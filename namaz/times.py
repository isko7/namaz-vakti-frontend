"""Horaires publics, pour les widgets et l'appli Android : ni compte, ni appareil, seulement des villes et leurs horaires.

- GET /api/times        villes disponibles : {"cities": [{"id": 1, "name": "Châteaudun"}]}
- GET /api/times/<id>   horaires d'une ville, d'hier au dernier jour connu (environ une semaine)
- GET /api/widget.js    script du widget iPhone (Scriptable), avec sa version : il se met à jour tout seul depuis cette adresse
- ?lang=fr|tr|en|es|de|ar pour les noms (prières, dates hégiriennes, jours saints), en français par défaut

Tout le monde peut appeler ces adresses : elles ne doivent pas réveiller la base (voir standby.py). Une seule fiche en mémoire partagée
contient toutes les villes ; elle est refaite dès qu'une ville ou un horaire change (db.close_db), pendant que la base est ouverte."""
import hashlib
import time
from datetime import date, datetime, timedelta
from pathlib import Path

from flask import Response, g, jsonify, request

from . import db, diyanet, hijri, i18n, standby, web
from .api import bp
from .i18n import t

CARD = "times:1"             # changer le numéro si le contenu de la fiche change
FRESH = 26 * 3600            # s : au-delà, relue en base (la récupération de la nuit refait la fiche tous les jours)
INSTANCE = 600               # s : sans mémoire partagée, chaque instance garde sa copie
NAMES = {"fajr": "İmsak", "sunrise": "Güneş", "dhuhr": "Öğle", "asr": "İkindi", "maghrib": "Akşam", "isha": "Yatsı"}
_copy = None
_script = (Path(__file__).resolve().parent.parent / "templates" / "widget.js").read_text(encoding="utf-8")
WIDGET = _script.replace("__VERSION__", hashlib.sha256(_script.encode()).hexdigest()[:10])


def build(conn):
    """Lit en base les horaires de toutes les villes et les range en mémoire partagée. Une ville sans horaires à venir est ignorée."""
    global _copy
    cities = {}
    for r in conn.execute(
            """SELECT c.id, c.name, c.display_name, p.day, p.times FROM cities c JOIN prayer_times p ON p.city_id = c.id
               WHERE p.day >= %s ORDER BY c.name, p.day""", (web.local_today() - timedelta(days=1),)):
        city = cities.setdefault(str(r["id"]), {"name": diyanet.city_label(r), "days": {}})
        city["days"][r["day"].isoformat()] = r["times"]
    _copy = {"made": time.time(), "cities": cities}
    standby.keep_times(CARD, _copy)
    return _copy


def _cities():
    card, now = standby.read_times(CARD), time.time()
    if card is None and _copy and now - _copy["made"] < INSTANCE:
        card = _copy
    if card is None or now - card["made"] > FRESH:
        card = build(db.get_db())
    return card["cities"]


def _answer(**data):
    resp = jsonify(**data)
    resp.headers["Cache-Control"] = "public, max-age=0, s-maxage=1800"   # gardée 30 min par Vercel, jamais par le téléphone
    return resp


@bp.get("/widget.js")
def ios_widget():
    resp = Response(WIDGET, mimetype="text/javascript")
    resp.headers["Cache-Control"] = "public, max-age=0, s-maxage=1800"
    return resp


@bp.get("/times")
def times_cities():
    return _answer(cities=[{"id": int(i), "name": c["name"]} for i, c in _cities().items()])


@bp.get("/times/<int:city_id>")
def times_city(city_id):
    city = _cities().get(str(city_id))
    if city is None:
        return jsonify(error="ville inconnue"), 404
    if request.args.get("lang") in i18n.LANGUAGES:
        g.lang = request.args["lang"]
    else:
        g.lang = i18n.DEFAULT
    first = (web.local_today() - timedelta(days=1)).isoformat()
    infos = [hijri.day_info(date.fromisoformat(d), times) for d, times in city["days"].items() if d >= first]
    events = hijri.events_for(infos)
    days = []
    for info in infos:
        day, times = info["date"], city["days"][info["date"].isoformat()]
        hours = {p: times[p] for p in NAMES}
        days.append({
            "date": day.isoformat(),
            "times": hours,
            # Instants exacts (secondes depuis 1970) : le compte à rebours reste juste si le téléphone est dans un autre fuseau horaire.
            "at": {p: int(datetime.fromisoformat(f"{day}T{hm}").replace(tzinfo=web.DISPLAY_TZ).timestamp()) for p, hm in hours.items()},
            "hijri": web.hijri_label(info),
            "hijri_short": f"{info['hijri'][2]} {t(hijri.MONTHS[info['hijri'][1] - 1])}" if info["hijri"] else None,
            "events": [{"type": e["type"], "name": i18n.event_name(e["name"])} for e in events.get(day, [])],
        })
    return _answer(city={"id": city_id, "name": city["name"]}, tz=str(web.DISPLAY_TZ), lang=i18n.current(),
                   names={p: t(name) for p, name in NAMES.items()}, days=days)
