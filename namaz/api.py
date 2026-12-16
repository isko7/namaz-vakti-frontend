"""API machine : synchronisation des Raspis et cron Vercel. Pas de session ni de CSRF ici."""
import hashlib
import hmac
import json
import os
import uuid
from datetime import datetime, timezone

from flask import Blueprint, abort, jsonify, request

from . import db, diyanet, manifest

bp = Blueprint("api", __name__, url_prefix="/api")

MAX_REPORT_BYTES = 64 * 1024
MAX_LOG_LINES = 1000      # conservées par appareil
MAX_LOG_BATCH = 500       # reçues par passage
MAX_LINE_CHARS = 500


def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


def authenticated_device():
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        abort(401)
    device = db.query(
        "SELECT * FROM devices WHERE token_hash = %s AND NOT revoked",
        (hash_token(header[7:].strip()),),
        one=True,
    )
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


@bp.post("/device/sync")
def device_sync():
    """Un seul appel par passage de la Raspi : elle envoie son compte-rendu et le hash de son manifeste,
    le serveur répond « rien de neuf » ou le nouveau manifeste."""
    device = authenticated_device()
    body = _clean(request.get_json(silent=True) or {})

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

    status = body.get("status") or {}
    if not isinstance(status, dict):
        status = {}
    new_lines = status.pop("log_new", None)       # agent >= 2.0.1 : seulement les nouvelles lignes
    old_tail = status.pop("log_tail", None)        # agent 2.0.0 : les 30 dernières lignes
    if isinstance(new_lines, list) and new_lines:
        lines = [str(line)[:MAX_LINE_CHARS] for line in new_lines[-MAX_LOG_BATCH:]]
        db.execute(
            """UPDATE devices SET log_lines = (
                 SELECT COALESCE(jsonb_agg(x ORDER BY o), '[]') FROM (
                   SELECT x, o FROM jsonb_array_elements(log_lines || %s) WITH ORDINALITY AS t(x, o)
                   ORDER BY o DESC LIMIT %s) last)
               WHERE id = %s""",
            (db.jsonb(lines), MAX_LOG_LINES, device["id"]),
        )
    elif isinstance(old_tail, list) and old_tail:
        lines = [str(line)[:MAX_LINE_CHARS] for line in old_tail[-MAX_LOG_BATCH:]]
        db.execute("UPDATE devices SET log_lines = %s WHERE id = %s", (db.jsonb(lines), device["id"]))

    report = {
        "status": status,
        "agent_version": body.get("agent_version"),
        "manifest_hash": body.get("manifest_hash"),
        "received_at": datetime.now(timezone.utc).isoformat(),
        "ip": request.headers.get("X-Forwarded-For", request.remote_addr or "").split(",")[0].strip(),
    }
    if len(json.dumps(report, default=str)) > MAX_REPORT_BYTES:
        report["status"] = {"error": "compte-rendu trop volumineux, ignoré"}
    db.execute(
        "UPDATE devices SET last_seen_at = now(), last_report = %s WHERE id = %s",
        (db.jsonb(report), device["id"]),
    )

    current = manifest.build(device)
    current_hash = manifest.manifest_hash(current)
    db.commit()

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
