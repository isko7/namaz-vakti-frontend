"""Construction du manifeste d'un appareil : l'état voulu, que le Pi compare au sien."""
import hashlib
import json
import os

from . import db

CATEGORIES = ("sabah", "aksam", "ezan", "bird", "alert10", "alert45")
CATEGORY_LABELS = {
    "sabah": "Ezan du matin (imsak)",
    "aksam": "Ezan du soir (akşam)",
    "ezan": "Ezan (öğle, ikindi, yatsı)",
    "bird": "Lever du soleil (oiseaux)",
    "alert10": "Alerte 10 min avant",
    "alert45": "Alerte 45 min avant",
}
MANIFEST_SCHEMA = 1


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
    """settings.playlists[cat] = liste d'ids, ou absent/null = tous les fichiers de la catégorie."""
    chosen = (device["settings"] or {}).get("playlists") or {}
    by_id = {f["id"]: f for f in all_files}
    playlists = {}
    for cat in CATEGORIES:
        ids = chosen.get(cat)
        if ids is None:
            files = [f for f in all_files if f["category"] == cat]
        else:
            files = [by_id[i] for i in ids if i in by_id and by_id[i]["category"] == cat]
        playlists[cat] = [f["id"] for f in sorted(files, key=lambda f: f["name"])]
    return playlists


def pending_commands(device_id):
    return db.query(
        """SELECT id, type, payload, created_at FROM commands
           WHERE device_id = %s AND status = 'pending' AND expires_at > now()
           ORDER BY created_at""",
        (device_id,),
    )


def build(device):
    all_files = db.query("SELECT * FROM audio_files WHERE NOT deleted ORDER BY category, name")
    by_id = {f["id"]: f for f in all_files}
    playlists = resolve_playlists(device, all_files)

    commands = pending_commands(device["id"])
    needed = {fid for ids in playlists.values() for fid in ids}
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
        "files": [_file_entry(by_id[fid]) for fid in sorted(needed)],
        "playlists": playlists,
        "commands": [
            {"id": str(c["id"]), "type": c["type"], "payload": c["payload"] or {}, "created_at": c["created_at"].isoformat()}
            for c in commands
        ],
        "agent": dict(agent) if agent else None,
        "poll_interval": poll_interval(),
    }
