"""API machine : synchronisation des Pis et cron Vercel. Pas de session ni de CSRF ici."""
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
    """Postgres refuse \\u0000 dans du JSON (ex. log du Pi vidé pendant l'écriture) : on l'enlève partout."""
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
    """Un seul appel par passage du Pi : il envoie son compte-rendu et le hash de son manifeste,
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

    report = {
        "status": body.get("status") or {},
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
    """Appelé une fois par jour par le cron Vercel (vercel.json). Protégé par CRON_SECRET."""
    secret = os.environ.get("CRON_SECRET", "")
    sent = request.headers.get("Authorization", "")
    if not secret or not hmac.compare_digest(sent, f"Bearer {secret}"):
        abort(401)
    report = diyanet.refresh_all()
    db.execute("UPDATE commands SET status = 'expired' WHERE status = 'pending' AND expires_at <= now()")
    db.execute("DELETE FROM audit_log WHERE at < now() - interval '365 days'")
    return jsonify(ok=True, cities=report)
