"""API machine : synchronisation des Raspis et cron Vercel. Pas de session ni de CSRF ici."""
import hashlib
import hmac
import json
import os
import uuid
from datetime import datetime, timezone

from flask import Blueprint, abort, jsonify, request

from . import db, diyanet, manifest, standby

bp = Blueprint("api", __name__, url_prefix="/api")

MAX_REPORT_BYTES = 64 * 1024
MAX_LOG_LINES = 1000      # conservées par appareil
MAX_LOG_BATCH = 500       # reçues par passage
MAX_LINE_CHARS = 500


def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


def sent_token_hash():
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        abort(401)
    return hash_token(header[7:].strip())


def authenticated_device(token_hash):
    device = db.query("SELECT * FROM devices WHERE token_hash = %s AND NOT revoked", (token_hash,), one=True)
    if device is None:
        abort(401)
    return device


def _clean(value):
    """Postgres refuse \\u0000 dans du JSON (ex. log de la Raspi vidé pendant l'écriture) : on l'enlève partout."""
    if isinstance(value, str):
        return value.replace("\x00", "")
    if isinstance(value, list):
        return [_clean(v) for v in value]
    if isinstance(value, dict):
        return {_clean(str(k)): _clean(v) for k, v in value.items()}
    return value


def _valid_uuid(value):
    try:
        return str(uuid.UUID(str(value)))
    except ValueError:
        return None


def read_report(body):
    """(compte-rendu à garder, nouvelles lignes de journal, 30 dernières lignes d'un agent 2.0.0)."""
    status = body.get("status") or {}
    if not isinstance(status, dict):
        status = {}
    new_lines = status.pop("log_new", None)       # agent >= 2.0.1 : seulement les nouvelles lignes
    old_tail = status.pop("log_tail", None)        # agent 2.0.0 : les 30 dernières lignes
    new_lines, old_tail = ([str(line)[:MAX_LINE_CHARS] for line in value[-MAX_LOG_BATCH:]] if isinstance(value, list) else []
                           for value in (new_lines, old_tail))
    report = {
        "status": status,
        "agent_version": body.get("agent_version"),
        "manifest_hash": body.get("manifest_hash"),
        "received_at": datetime.now(timezone.utc).isoformat(),
        "ip": request.headers.get("X-Forwarded-For", request.remote_addr or "").split(",")[0].strip(),
    }
    if len(json.dumps(report, default=str)) > MAX_REPORT_BYTES:
        report["status"] = {"error": "compte-rendu trop volumineux, ignoré"}
    return report, new_lines, old_tail


@bp.get("/health")
def health():
    """Le site répond (sans ouvrir la base). standby : la base peut dormir entre deux passages des Raspis."""
    return jsonify(ok=True, standby=standby.ready())


@bp.post("/device/sync")
def device_sync():
    """Un seul appel par passage de la Raspi : elle envoie son compte-rendu et le hash de son manifeste,
    le serveur répond « rien de neuf » ou le nouveau manifeste.

    Tant que rien n'a changé, la réponse vient de la mémoire partagée et la base continue de dormir (voir standby.py)."""
    token_hash = sent_token_hash()
    card = standby.read_card(token_hash)
    body = _clean(request.get_json(silent=True) or {})
    report, new_lines, old_tail = read_report(body)
    if not body.get("acks") and not old_tail and standby.nothing_new(card, body.get("manifest_hash")) \
            and standby.note(token_hash, card, report, new_lines, manifest.poll_interval()):
        return jsonify(changed=False, manifest_hash=card["hash"], poll_interval=manifest.poll_interval())

    device = authenticated_device(token_hash)
    for ack in body.get("acks") or []:
        cid = _valid_uuid(ack.get("id"))
        if not cid:
            continue
        status = "done" if ack.get("status") == "done" else "failed"
        db.execute(
            """UPDATE commands SET status = %s, acked_at = now(), result = %s
               WHERE id = %s AND device_id = %s AND status = 'pending'""",
            (status, str(ack.get("result") or "")[:500], cid, device["id"]),
        )
    db.execute(
        "UPDATE commands SET status = 'expired' WHERE device_id = %s AND status = 'pending' AND expires_at <= now()",
        (device["id"],),
    )

    # Suivi de cette Raspi : « silent », rien de ce que lisent les autres ne change.
    lines = standby.unsaved(card, device) + new_lines
    if lines:
        db.execute(
            """UPDATE devices SET log_lines = (
                 SELECT COALESCE(jsonb_agg(x ORDER BY o), '[]') FROM (
                   SELECT x, o FROM jsonb_array_elements(log_lines || %s) WITH ORDINALITY AS t(x, o)
                   ORDER BY o DESC LIMIT %s) last)
               WHERE id = %s""",
            (db.jsonb(lines), MAX_LOG_LINES, device["id"]), silent=True,
        )
    elif old_tail:
        db.execute("UPDATE devices SET log_lines = %s WHERE id = %s", (db.jsonb(old_tail), device["id"]), silent=True)
    db.execute(
        "UPDATE devices SET last_seen_at = now(), last_report = %s WHERE id = %s",
        (db.jsonb({**report, "journal": standby.saved(card, device)}), device["id"]), silent=True,
    )

    current = manifest.build(device)
    current_hash = manifest.manifest_hash(current)
    db.commit()
    standby.remember(token_hash, report, None if current["commands"] else current_hash)

    if body.get("manifest_hash") == current_hash:
        return jsonify(changed=False, manifest_hash=current_hash, poll_interval=current["poll_interval"])
    return jsonify(changed=True, manifest_hash=current_hash, manifest=current)


@bp.get("/cron/prayer-times")
def cron_prayer_times():
    """Appelé une fois par jour par le schedule Vercel « prayer-times » (vercel.json, cible `path`).

    La route est publique : elle n'accepte que l'en-tête `Authorization: Bearer $CRON_SECRET`
    envoyé par Vercel. Idempotente (upsert des horaires) : une exécution en double est sans effet."""
    secret = os.environ.get("CRON_SECRET", "")
    sent = request.headers.get("Authorization", "")
    if not secret or not hmac.compare_digest(sent, f"Bearer {secret}"):
        abort(401)
    report = diyanet.refresh_all()
    db.execute("UPDATE commands SET status = 'expired' WHERE status = 'pending' AND expires_at <= now()")
    db.execute("DELETE FROM audit_log WHERE at < now() - interval '365 days'")
    db.execute("DELETE FROM device_schedule WHERE day < current_date - 7")
    return jsonify(ok=True, cities=report)
