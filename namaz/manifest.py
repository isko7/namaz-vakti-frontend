"""Construction du manifeste d'un appareil : l'état voulu, que la Raspi compare au sien."""
import hashlib
import json
import os
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from . import db, hijri, standby

DISPLAY_TZ = ZoneInfo(os.environ.get("DISPLAY_TIMEZONE", "Europe/Paris"))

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
    "sala": "Salâ du vendredi et des Kandils",
}
# Les trois salâs. Même catégorie de MP3, un interrupteur (réglage) chacune, désactivées par défaut sur chaque Raspi.
# « before » : minutes avant l'ezan de « prayer », répétées en toutes lettres dans « when » (à changer ensemble).
SALAS = {
    "sala_thursday": {"prayer": "isha", "before": 30, "label": "Salâ du jeudi soir", "when": "Jeudi soir, 30 min avant le Yatsı"},
    "sala_friday": {"prayer": "dhuhr", "before": 60, "label": "Salâ du vendredi", "when": "Vendredi, 1 h avant l'Öğle"},
    "sala": {"prayer": "isha", "before": 30, "label": "Salâ des soirs de Kandil", "when": "Soirs de Kandil, 30 min avant le Yatsı"},
}
MANIFEST_SCHEMA = 1
SCHEDULABLE = ("fajr", "dhuhr", "asr", "maghrib", "isha")


def salas_on(settings):
    """Salâs activées sur une Raspi : {"sala_thursday": True, "sala_friday": False, "sala": False}."""
    return {kind: bool((settings or {}).get(kind)) for kind in SALAS}


def salas_for(days_times, settings):
    """Salâs à jouer sur ces jours consécutifs [(date, horaires)], avec leur heure, dans l'ordre. Kandils : dates hégiriennes
    de Diyanet. Un jeudi soir de Kandil (Regaip…) ne donne qu'une salâ."""
    on = salas_on(settings)
    events = hijri.events_for([hijri.day_info(d, times) for d, times in days_times])
    out = []
    for d, times in days_times:
        kandil = next((e["name"] for e in events.get(d, []) if e["type"] == "kandil"), None)
        kinds = []
        if on["sala"] and kandil:
            kinds.append(("sala", kandil))
        elif on["sala_thursday"] and d.weekday() == 3:
            kinds.append(("sala_thursday", "jeudi soir"))
        if on["sala_friday"] and d.weekday() == 4:
            kinds.append(("sala_friday", "vendredi"))
        for kind, name in kinds:
            prayer = SALAS[kind]["prayer"]
            if times.get(prayer):
                at = datetime.combine(d, time.fromisoformat(times[prayer])) - timedelta(minutes=SALAS[kind]["before"])
                out.append({"date": at.date().isoformat(), "time": f"{at:%H:%M}", "prayer": prayer, "name": name})
    return sorted(out, key=lambda s: (s["date"], s["time"]))


def next_sala(salas):
    """La prochaine salâ de cette liste, ou None. Elle le reste jusqu'au passage des Raspis par la base qui suit son heure (3 h au plus,
    voir standby.py) : entre deux passages le manifeste ne change pas. La salâ suivante vient toujours plus de 5 h après."""
    since = datetime.fromtimestamp(standby.window_start(), DISPLAY_TZ) - timedelta(minutes=5)   # 5 min : salâ lancée un peu en retard
    return next((s for s in salas if f"{s['date']} {s['time']}" >= f"{since:%Y-%m-%d %H:%M}"), None)


def scheduled_slots(device_id, since_days=1):
    """Choix faits pour un créneau (jour + prière) à partir d'hier : MP3 de l'ezan, de la salâ jouée avant, ou des deux.
    Un MP3 supprimé ne compte plus."""
    return db.query(
        """SELECT s.day, s.prayer, ezan.id AS audio_id, ezan.name, sala.id AS sala_id, sala.name AS sala_name FROM device_schedule s
           LEFT JOIN audio_files ezan ON ezan.id = s.audio_id AND NOT ezan.deleted
           LEFT JOIN audio_files sala ON sala.id = s.sala_id AND NOT sala.deleted
           WHERE s.device_id = %s AND s.day >= current_date - %s AND (ezan.id IS NOT NULL OR sala.id IS NOT NULL)
           ORDER BY s.day, s.prayer""",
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
    needed.update(fid for s in slots for fid in (s["audio_id"], s["sala_id"]) if fid)  # téléchargés à l'avance par la Raspi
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
    salas = salas_for(days_times, settings)
    # Salâ choisie pour un créneau : la Raspi tire la salâ au hasard dans cette liste, qui se réduit donc au MP3 choisi quand vient son tour.
    chosen = {(s["day"].isoformat(), s["prayer"]): s["sala_id"] for s in slots if s["sala_id"]}
    coming = next_sala(salas)
    if coming and (coming["date"], coming["prayer"]) in chosen:
        playlists["sala"] = [chosen[coming["date"], coming["prayer"]]]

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
        # Salâs à heure fixe (agent >= 2.0.8). Les agents plus anciens ne lisent que « specials » : salâ à l'heure du Yatsı,
        # l'ezan juste après ; celle du vendredi leur est inconnue.
        "salas": salas,
        "specials": [{"date": s["date"], "prayer": "isha", "category": "sala", "name": s["name"]}
                     for s in salas if s["prayer"] == "isha"],
        "files": [_file_entry(by_id[fid]) for fid in sorted(needed)],
        "playlists": playlists,
        "scheduled": [{"date": s["day"].isoformat(), "prayer": s["prayer"], "audio_id": s["audio_id"], "name": s["name"]}
                      for s in slots if s["audio_id"]],
        "commands": [
            {"id": str(c["id"]), "type": c["type"], "payload": c["payload"] or {}, "created_at": c["created_at"].isoformat()}
            for c in commands
        ],
        "agent": dict(agent) if agent else None,
        "poll_interval": poll_interval(),
    }
