"""Ouverture rapide de l'appli : le téléphone garde les dernières pages vues (accueil et appareils) et les affiche tout de suite, même
sans réseau (voir templates/sw.js). Il demande ensuite au site si la page est toujours la bonne, en donnant sa version.

- Rien n'a changé : la réponse ne contient que les blocs « en direct » (état des Raspis), tirés de la mémoire partagée. La base n'est
  pas ouverte, elle peut continuer de dormir (voir standby.py).
- Sinon, ou au moindre doute : la page complète est refaite, comme avant.

La version dépend de tout ce qui change une page : base, code déployé, compte et session, langue, adresse, jour, et ce que la Raspi
annonce (MP3 présents, rotation). Une page n'est gardée que si « Rester connecté » est coché."""
import hashlib
import json
import secrets
from datetime import timedelta

from flask import make_response, render_template, request, session

from . import i18n, standby

VERSION, UNTIL, LIVE = "X-Page-Version", "X-Page-Until", "X-Page-Live"
KEPT_DAYS = 6                        # sans horaires (liste des appareils), une page reste affichable aussi longtemps que les autres
JUST_PLAYED = timedelta(minutes=3)   # le temps que la Raspi annonce l'ezan qu'elle vient de jouer


def _name(now):
    """Ce qui distingue une page, en dehors des Raspis ; None sans mémoire partagée. Le jeton CSRF, propre à une session et présent
    dans la page, réserve la fiche à la session qui a eu le droit de voir cette page."""
    stamp = standby.stamp()
    return stamp and "|".join(map(str, (stamp, session.get("uid"), session.get("sv"), session.get("csrf"), i18n.current(), request.path, now.date())))


def _version(name, reports, turns, now):
    """turns (page d'un appareil) : par catégorie, nombre de MP3 joués à tour de rôle et créneaux du jour encore à venir quand la page
    a été faite. Chacun fait avancer la rotation d'un cran : tant que la Raspi suit, les ezans prévus par la page restent les bons.
    Ils comptent dans la version : une page refaite entre-temps, avec moins de créneaux à venir, n'est pas la même."""
    said, now = [], f"{now:%Y-%m-%d %H:%M}"
    for report in reports if turns else ():
        status = report.get("status") or {}
        rotation = status.get("rotation")
        said.append([sorted(status.get("files_present") or []), rotation and {
            cat: (int(rotation.get(cat) or 0) - sum(slot <= now for slot in slots)) % size if size else 0 for cat, (size, slots) in turns.items()}])
    return hashlib.sha256(f"{name}|{json.dumps([turns, said], sort_keys=True)}".encode()).hexdigest()[:16]


def render(template, devices, now, admin, until=None, turns=None, **ctx):
    """Page complète, que le téléphone peut garder. devices : appareils affichés « en direct », avec leur état (web.device_status) ;
    until : dernier jour dont la page connaît les horaires ; turns : voir _version."""
    version = None
    if session.get("remember"):
        name, wheres = _name(now), [standby.pointer(d, st["manifest_hash"]) for d, st in devices]
        if name:
            standby.keep_page(name, {"admin": admin, "turns": turns, "rows": [
                [{k: d[k] for k in ("id", "name", "revoked")}, where] for (d, _), where in zip(devices, wheres)]})
            if turns:
                standby.watch(devices[0][0]["id"], wheres[0], admin)
        # Sans mémoire partagée, version au hasard : le téléphone reçoit toujours la page complète et compare lui-même.
        version = _version(name, [st["report"] for _, st in devices], turns, now) if name else secrets.token_hex(8)
    resp = make_response(render_template(template, page_version=version, **ctx))
    if version:
        resp.headers[VERSION] = version
        resp.headers[UNTIL] = until or (now.date() + timedelta(days=KEPT_DAYS)).isoformat()
    return resp


def still_good(now, device_status):
    """Blocs « en direct » seuls si la page gardée par le téléphone est toujours la bonne ; None : il faut la page complète."""
    sent = request.headers.get(VERSION)
    if not sent or not session.get("uid") or not session.get("remember") or session.get("_flashes"):
        return None
    name = _name(now)
    note = standby.read_page(name) if name else None
    if not note:
        return None
    turns, admin = note["turns"], note["admin"]
    seen = [standby.glimpse(where) for _, where in note["rows"]]
    if None in seen or sent not in [_version(name, [state["last_report"] for state, _ in seen], turns, at) for at in (now, now - JUST_PLAYED)]:
        return None
    if turns:                        # les rafraîchissements suivants non plus n'ouvriront pas la base
        standby.watch(note["rows"][0][0]["id"], note["rows"][0][1], admin)
    rows = [({**device, **state}, device_status(state, manifest_hash, admin))
            for (device, _), (state, manifest_hash) in zip(note["rows"], seen)]
    resp = make_response(render_template("_live.html", rows=rows, detail=bool(turns)))
    resp.headers[VERSION], resp.headers[LIVE] = sent, "1"
    return resp
