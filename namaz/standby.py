"""Laisser dormir la base Neon entre deux passages des Raspis.

L'offre gratuite de Neon donne 100 heures de calcul par mois ; la base s'endort après 5 minutes sans requête et, une fois le
quota atteint, reste coupée jusqu'au mois suivant. Or chaque Raspi se synchronise toutes les minutes : elle ne dormait jamais.

La plupart de ces passages n'apportent rien de neuf. On y répond avec la mémoire partagée de Vercel (« Runtime Cache »),
sans ouvrir la base :
- la « version » change après chaque écriture en base (voir db.close_db). Tant qu'elle est la même, ce qui a été noté reste vrai ;
- chaque Raspi a une fiche : la version et le manifeste de son dernier passage par la base, son dernier compte-rendu et ses
  lignes de journal pas encore rangées en base. Les pages du site la lisent aussi (freshen, watched, pages.py) ;
- toutes les 3 heures, à heure fixe pour que toutes les Raspis réveillent la base en même temps, le passage se fait par la base,
  qui reçoit compte-rendu et journal.

Au moindre doute (mémoire absente ou en panne, fiche perdue, autre version, commande en attente…), on passe par la base."""
import hashlib
import logging
import os
import secrets
import time
from datetime import datetime, timezone

from flask import g, session

os.environ.setdefault("VERCEL_TELEMETRY_DISABLED", "1")   # sinon vercel-cache garde une trace de chaque lecture jusqu'à l'arrêt
try:
    from vercel.cache.runtime_cache import resolve_cache
except ImportError:                                       # en local, sans vercel-cache : toujours la base
    resolve_cache = None
logging.getLogger("httpx2").setLevel(logging.WARNING)     # sinon une ligne par accès à la mémoire dans les journaux Vercel

CODE = (os.environ.get("VERCEL_DEPLOYMENT_ID") or os.environ.get("VERCEL_GIT_COMMIT_SHA") or "dev")[:40]
WINDOW = 3 * 3600          # s : passage par la base à heure fixe (UTC), minuit compris : la date change le manifeste
KEEP = 30 * 86400          # s : durée de vie d'une fiche (dernier contact et dernières lignes de journal d'une Raspi éteinte)
MAX_PENDING_LINES = 200    # lignes de journal gardées en mémoire ; au-delà, elles partent en base
MAX_WATCHED = 4            # appareils suivis en direct par une même session
TIMEOUT = 2.0              # s : au-delà, on se passe de la mémoire


# --------------------------------------------------------------------------- mémoire partagée

def _memory():
    """Accès à la mémoire pour cette requête (donné par Vercel) ; None en local ou après une panne."""
    if "memory" not in g:
        g.memory = None
        if resolve_cache is not None:
            try:
                memory = resolve_cache(sync=True, strict=True)   # strict : jamais la mémoire privée d'une seule instance
                memory._strict, memory._client.timeout = True, TIMEOUT   # une panne se voit, et vite (30 s d'attente sinon)
                g.memory = memory
            except Exception:  # noqa: BLE001 - pas de mémoire : la base répond, comme avant
                pass
    return g.memory


def _down(error):
    g.memory = None      # plus d'essai pendant cette requête : elle ne doit pas attendre une panne deux fois
    print(f"Mémoire partagée indisponible, la base prend le relais : {type(error).__name__} {error}"[:300], flush=True)


def _key(name):
    return hashlib.sha256(f"namaz-vakti:{name}".encode()).hexdigest()


def _get(key):
    memory = _memory()
    if memory is None:
        return None
    try:
        return memory.get(key)
    except Exception as e:  # noqa: BLE001
        return _down(e)


def _set(key, value, ttl=KEEP):
    memory = _memory()
    if memory is None:
        return False
    try:
        memory.set(key, value, {"ttl": ttl})
        return True
    except Exception as e:  # noqa: BLE001
        _down(e)
        return False


# --------------------------------------------------------------------------- version de la base

def _stamp():
    """Version de la base + code déployé. Lue une fois, AVANT la base : si un réglage change pendant la requête, ce qu'elle note
    est déjà périmé, jamais faux. None sans mémoire."""
    if "stamp" not in g:
        version = None if _owed else _get(_key("version"))
        version = version or (changed(tries=1) if _memory() is not None else None)
        g.stamp = f"{version}:{CODE}" if version else None
    return g.stamp


_owed = False   # la dernière nouvelle version n'a pas pu être écrite : à refaire dès que la mémoire répond


def changed(tries=2):
    """La base vient d'être modifiée : nouvelle version, toutes les fiches sont périmées. Retourne la version, ou None."""
    global _owed
    version = secrets.token_hex(8)
    for i in range(tries):
        if i:
            g.pop("memory", None)   # nouvel essai malgré une panne pendant cette requête
        if _set(_key("version"), version):
            _owed = False
            return version
    _owed = True
    return None


def ready():
    """La mémoire retient bien ce qu'on y écrit (page /api/health)."""
    stamp = _stamp()
    return bool(stamp) and stamp == f"{_get(_key('version'))}:{CODE}"


def window_start():
    """Dernière heure fixe de passage des Raspis par la base : ce qui dépend de l'heure dans un manifeste ne doit changer qu'à ce moment."""
    return int(time.time()) // WINDOW * WINDOW


def _next_window():
    return window_start() + WINDOW


def _seen(card):
    return datetime.fromisoformat(card["report"]["received_at"])


# --------------------------------------------------------------------------- synchro des Raspis

def read_card(token_hash):
    """Fiche d'une Raspi, ou None. À appeler avant toute lecture de la base (fixe la version vue par la requête)."""
    return _get(_key(f"raspi:{token_hash}")) if _stamp() else None


def nothing_new(card, manifest_hash):
    """Vrai si la Raspi a déjà le bon manifeste et que rien n'a été écrit en base depuis."""
    return bool(card and manifest_hash and card["hash"] == manifest_hash and card["stamp"] == _stamp() and time.time() < card["until"])


def note(token_hash, card, report, lines, poll):
    """Range le compte-rendu d'un passage sans nouveauté. Faux si la mémoire ne peut pas le garder : il faut alors la base.
    Sans ligne de journal, un passage sur deux suffit (Vercel offre 200 000 écritures par mois)."""
    pending = card["log"] + lines
    if len(pending) > MAX_PENDING_LINES:
        return False
    if not lines and (datetime.now(timezone.utc) - _seen(card)).total_seconds() < 1.5 * poll:
        return True
    return _set(_key(f"raspi:{token_hash}"), {**card, "report": report, "log": pending})


def unsaved(card, device):
    """Lignes de journal de la fiche pas encore en base. Le compte-rendu en base dit quelle fiche y est déjà, et jusqu'à quelle
    ligne : après une panne de la mémoire, rien n'est perdu ni recopié deux fois."""
    saved_id, count = (device["last_report"] or {}).get("journal") or (None, 0)
    return card["log"][count if card["id"] == saved_id else 0:] if card else []


def saved(card, device):
    """Repère à enregistrer en base avec ces lignes (voir unsaved)."""
    return [card["id"], len(card["log"])] if card else (device["last_report"] or {}).get("journal")


def remember(token_hash, report, manifest_hash):
    """Après un passage par la base (compte-rendu et journal y sont) : fiche à neuf.
    manifest_hash=None (commande en attente) : le prochain passage se fera aussi par la base."""
    if _stamp():
        _set(_key(f"raspi:{token_hash}"), {"id": secrets.token_hex(4), "stamp": _stamp(), "until": _next_window(),
                                           "hash": manifest_hash, "report": report, "log": []})


# --------------------------------------------------------------------------- pages du site

def stamp():
    """Version de la base et du code pour cette requête, None sans mémoire partagée."""
    return _stamp()


def keep_page(name, note):
    """Range la fiche d'une page (voir pages.py)."""
    _set(_key(f"page:{name}"), note, ttl=86400)


def read_page(name):
    return _get(_key(f"page:{name}"))


def keep_times(name, card):
    """Range les horaires publics (voir times.py)."""
    _set(_key(name), card)


def read_times(name):
    return _get(_key(name))


def pointer(device, manifest_hash):
    """De quoi retrouver plus tard l'état d'une Raspi sans la base (voir glimpse)."""
    return [_key(f"raspi:{device['token_hash']}"), manifest_hash, _next_window()]


def glimpse(where):
    """(dernier contact et compte-rendu, empreinte du manifeste attendu) d'une Raspi, ou None s'il faut la base. Le manifeste change
    avec la date : passé l'heure du passage par la base, seule la fiche d'une Raspi qui l'a fait donne le bon."""
    key, manifest_hash, until = where
    card, now = _get(key), time.time()
    if card and card["hash"] and card["stamp"] == _stamp() and now < card["until"]:
        manifest_hash, until = card["hash"], card["until"]
    return ({"last_seen_at": _seen(card), "last_report": card["report"]}, manifest_hash) if card and now < until else None


def freshen(device):
    """Complète une ligne de `devices` avec les passages de la Raspi pas encore rangés en base."""
    card = _get(_key(f"raspi:{device['token_hash']}"))
    device["log_lines"] = (device["log_lines"] or []) + unsaved(card, device)
    if card and (device["last_seen_at"] is None or _seen(card) > device["last_seen_at"]):
        device["last_seen_at"], device["last_report"] = _seen(card), card["report"]
    return device


def watch(device_id, where, admin):
    """La session vient de prouver qu'elle peut voir cet appareil : ses prochains rafraîchissements du bloc « État » se passent de
    la base tant que la version ne change pas (droits retirés, compte désactivé, réglage… : tout la change)."""
    if _stamp():
        others = [(k, v) for k, v in (session.get("live") or {}).items() if k != str(device_id)]
        session["live"] = dict(others[1 - MAX_WATCHED:] + [(str(device_id), [_stamp(), where, bool(admin)])])


def watched(device_id):
    """(état de la Raspi, empreinte de son manifeste, admin ?) pour le bloc « État » sans ouvrir la base, ou None."""
    ticket = (session.get("live") or {}).get(str(device_id))
    seen = glimpse(ticket[1]) if ticket and _stamp() and ticket[0] == _stamp() else None
    return (*seen, ticket[2]) if seen else None
