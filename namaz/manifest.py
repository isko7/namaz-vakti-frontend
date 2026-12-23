"""Construction du manifeste d'un appareil : l'état voulu, que la Raspi compare au sien."""
import hashlib
import json
import os

from . import db, hijri

CATEGORIES = ("sabah", "aksam", "ezan", "dua", "alert10", "alert45", "bird", "sala")
# Catégories retirées : plus envoyées aux Raspis ni proposées à l'ajout. Leurs anciens fichiers restent
# listés sur la page MP3 pour pouvoir les supprimer (la contrainte SQL les accepte toujours).
RETIRED_CATEGORIES = {"iftar": "Son d'iftar (retiré : plus joué par les Raspis)"}
# Nom court affiché (orthographe turque).
CATEGORY_NAMES = {"sabah": "Sabah", "aksam": "Akşam", "ezan": "Ezan", "dua": "Ezan duası", "bird": "Bird", "alert10": "Alert10",
                  "alert45": "Alert45", "iftar": "İftar", "sala": "Salâ"}
CATEGORY_LABELS = {
    "sabah": "Ezan du matin (imsak)",
    "aksam": "Ezan du soir (akşam)",
    "ezan": "Ezan (öğle, ikindi, yatsı)",
    "dua": "Dua après chaque ezan",
    "bird": "Lever du soleil (oiseaux)",
    "alert10": "Alerte 10 min avant",
    "alert45": "Alerte 45 min avant",
    "sala": "Salâ de Kandil",
}
# Catégories jouées seulement certains jours, et désactivées par défaut sur chaque Raspi.
SPECIAL_DEFAULTS = {"sala": False}


def specials_for(days_times, settings):
    """Sons spéciaux à jouer juste avant un ezan, calculés avec les dates hégiriennes de Diyanet :
    salâ avant le Yatsı les soirs de Kandil."""
    settings = settings or {}
    infos = [hijri.day_info(d, t) for d, t in days_times]
    events = hijri.events_for(infos)
    out = []
    for d, _ in days_times:
        ev = events.get(d)
        if settings.get("sala", SPECIAL_DEFAULTS["sala"]) and hijri.is_kandil_eve(ev):
            name = next(e["name"] for e in ev if e["type"] == "kandil")
            out.append({"date": d.isoformat(), "prayer": "isha", "category": "sala", "name": name})
    return out
MANIFEST_SCHEMA = 1
SCHEDULABLE = ("fajr", "dhuhr", "asr", "maghrib", "isha")


def scheduled_slots(device_id, since_days=1):
    """Créneaux programmés (jour + prière → MP3) à partir d'hier, MP3 supprimés exclus."""
    return db.query(
        """SELECT s.day, s.prayer, s.audio_id, a.name, a.category FROM device_schedule s
           JOIN audio_files a ON a.id = s.audio_id AND NOT a.deleted
           WHERE s.device_id = %s AND s.day >= current_date - %s ORDER BY s.day, s.prayer""",
        (device_id, since_days),
    )


def poll_interval():
    return int(os.environ.get("POLL_INTERVAL", "60"))


def manifest_hash(manifest):
    canonical = json.dumps(manifest, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)
    return hashlib.sha256(canonical.encode()).hexdigest()


def _file_entry(f):
    return {
        "id": f["id"],
        "category": f["category"],
        "name": f["name"],
        "sha256": f["sha256"],
        "size": f["size"],
        "url": f["url"],
    }


def resolve_playlists(device, all_files):
    """Fichiers actifs par catégorie, triés par nom (ordre de rotation).

    settings.disabled[cat] = ids désactivés : tous les autres sont actifs, y compris les futurs MP3.
    settings.playlists[cat] = liste explicite d'ids (ancien format, encore compris) ; null = tous."""
    settings = device["settings"] or {}
    chosen = settings.get("playlists") or {}
    disabled = settings.get("disabled") or {}
    by_id = {f["id"]: f for f in all_files}
    playlists = {}
    for cat in CATEGORIES:
        ids = chosen.get(cat)
        if ids is None:
            off = set(disabled.get(cat) or [])
            files = [f for f in all_files if f["category"] == cat and f["id"] not in off]
        else:
            files = [by_id[i] for i in ids if i in by_id and by_id[i]["category"] == cat]
        playlists[cat] = [f["id"] for f in sorted(files, key=lambda f: f["name"])]
    return playlists


def set_enabled(device, all_files, category, audio_id, enabled):
    """Active / désactive un fichier pour un appareil ; retourne les nouveaux réglages."""
    settings = dict(device["settings"] or {})
    active = set(resolve_playlists(device, all_files)[category])
    if enabled:
        active.add(audio_id)
    else:
        active.discard(audio_id)
    cat_ids = {f["id"] for f in all_files if f["category"] == category}
    settings["playlists"] = {**(settings.get("playlists") or {}), category: None}
    settings["disabled"] = {**(settings.get("disabled") or {}), category: sorted(cat_ids - active)}
    return settings


def pending_commands(device_id):
    return db.query(
        """SELECT id, type, payload, created_at FROM commands
           WHERE device_id = %s AND status = 'pending' AND expires_at > now() AND type <> 'play_next'
           ORDER BY created_at""",
        (device_id,),
    )


def build(device):
    all_files = db.query("SELECT * FROM audio_files WHERE NOT deleted ORDER BY category, name")
    by_id = {f["id"]: f for f in all_files}
    playlists = resolve_playlists(device, all_files)

    commands = pending_commands(device["id"])
    slots = scheduled_slots(device["id"])
    needed = {fid for ids in playlists.values() for fid in ids}
    needed.update(s["audio_id"] for s in slots)  # téléchargés à l'avance par la Raspi
    for c in commands:
        fid = (c["payload"] or {}).get("audio_id")
        if fid in by_id:
            needed.add(fid)

    times = []
    city = None
    if device["city_id"]:
        city = db.query("SELECT name FROM cities WHERE id = %s", (device["city_id"],), one=True)
        rows = db.query(
            """SELECT day, times FROM prayer_times
               WHERE city_id = %s AND day >= current_date - 1 ORDER BY day LIMIT 10""",
            (device["city_id"],),
        )
        times = [{"date": r["day"].isoformat(), **r["times"]} for r in rows]
        days_times = [(r["day"], r["times"]) for r in rows]
    else:
        days_times = []

    agent = db.query("SELECT version, url, sha256 FROM agent_release WHERE id = 1", one=True)
    settings = device["settings"] or {}

    return {
        "schema": MANIFEST_SCHEMA,
        "device": {"id": device["id"], "name": device["name"]},
        "city": city["name"] if city else None,
        "prayer_times": times,
        "alerts": {
            "alert10": bool(settings.get("alert10", True)),
            "alert45": bool(settings.get("alert45", True)),
        },
        # Ezan duası : lue juste après chaque ezan (agent >= 2.0.7). Active par défaut, sans choix par créneau.
        "after_ezan": {"dua": bool(settings.get("dua", True))},
        "specials": specials_for(days_times, settings),
        "files": [_file_entry(by_id[fid]) for fid in sorted(needed)],
        "playlists": playlists,
        "scheduled": [{"date": s["day"].isoformat(), "prayer": s["prayer"], "audio_id": s["audio_id"], "name": s["name"]}
                      for s in slots],
        "commands": [
            {"id": str(c["id"]), "type": c["type"], "payload": c["payload"] or {}, "created_at": c["created_at"].isoformat()}
            for c in commands
        ],
        "agent": dict(agent) if agent else None,
        "poll_interval": poll_interval(),
    }
