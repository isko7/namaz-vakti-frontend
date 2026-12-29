"""Accès Postgres : une connexion par requête (adapté au serverless Vercel + Neon pooler)."""
import hashlib
import json
import os
import re

import psycopg
from flask import g, has_request_context, request
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from . import standby


def database_url():
    url = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL")
    if not url:
        raise RuntimeError("DATABASE_URL (ou POSTGRES_URL) n'est pas défini")
    return url


def connect():
    return psycopg.connect(database_url(), row_factory=dict_row)


SCHEMA_FILE = os.path.join(os.path.dirname(os.path.dirname(__file__)), "schema.sql")
_schema_checked = False


def get_db():
    global _schema_checked
    if "db" not in g:
        g.db = connect()
        if has_request_context():   # journal Vercel : ce qui réveille la base (voir standby.py)
            print(f"Base ouverte : {request.method} {request.path}", flush=True)
        if not _schema_checked:
            # Une fois par instance (démarrage à froid) : si schema.sql a changé, il est appliqué
            # (il est idempotent). Les nouvelles colonnes s'ajoutent donc sans relancer init-db.
            init_schema(g.db)
            _schema_checked = True
    return g.db


def close_db(exc=None):
    db = g.pop("db", None)
    if db is None:
        return
    try:
        if exc is None:
            db.commit()
        else:
            db.rollback()
        if g.pop("wrote_times", False):   # horaires publics refaits tant que la base est ouverte (voir times.py)
            from . import times
            try:
                times.build(db)
            except Exception as e:  # noqa: BLE001 - la fiche sera refaite le lendemain au plus tard
                print(f"Horaires publics non rafraîchis : {type(e).__name__} {e}"[:300], flush=True)
    finally:
        db.close()
        if g.pop("wrote", False):   # après le commit : les Raspis repassent par la base pour voir ce qui a changé
            standby.changed()


WRITES = re.compile(r"\s*(INSERT|UPDATE|DELETE)\b", re.IGNORECASE)
TIMES_WRITES = re.compile(r"\s*(INSERT INTO|UPDATE|DELETE FROM)\s+(cities|prayer_times)\b", re.IGNORECASE)


def _run(cur, sql, params, silent=False):
    cur.execute(sql, params)
    if cur.rowcount and not silent and WRITES.match(sql):
        g.wrote = True
        if TIMES_WRITES.match(sql):
            g.wrote_times = True


def query(sql, params=(), one=False):
    with get_db().cursor() as cur:
        _run(cur, sql, params)
        if cur.description is None:
            return None
        rows = cur.fetchall()
    return (rows[0] if rows else None) if one else rows


def execute(sql, params=(), silent=False):
    """silent=True : écriture que ni les autres Raspis ni les pages ne doivent relire (suivi d'une synchro)."""
    with get_db().cursor() as cur:
        _run(cur, sql, params, silent)
        return cur.rowcount


def commit():
    get_db().commit()


def jsonb(value):
    return Jsonb(value)


def audit(action, device_id=None, details=None, user=None):
    user = user if user is not None else g.get("user")
    execute(
        "INSERT INTO audit_log (user_id, username, action, device_id, details) VALUES (%s, %s, %s, %s, %s)",
        (
            user["id"] if user else None,
            user["username"] if user else None,
            action,
            device_id,
            Jsonb(details) if details is not None else None,
        ),
    )


def _applied_schema(conn):
    """Empreinte du schema.sql déjà appliqué à cette base (None : jamais, ou avant que l'empreinte existe)."""
    if conn.execute("SELECT to_regclass('schema_version') AS tbl").fetchone()["tbl"] is None:
        return None
    row = conn.execute("SELECT sha256 FROM schema_version").fetchone()
    return row["sha256"] if row else None


def init_schema(conn, force=False):
    """Applique schema.sql s'il a changé depuis la dernière fois (force=True : dans tous les cas).

    Appliqué en un bloc à chaque démarrage à froid, il verrouillait toutes les tables ensemble et se bloquait parfois avec
    la synchro d'une Raspi (« deadlock detected », erreur 500). Il est maintenant appliqué une instruction à la fois, sur une
    connexion à part : jamais deux tables verrouillées en même temps, donc aucun blocage mutuel possible."""
    with open(SCHEMA_FILE, encoding="utf-8") as f:
        sql = f.read()
    version = hashlib.sha256(sql.encode()).hexdigest()
    if not force and _applied_schema(conn) == version:
        return
    conn.execute("SELECT pg_advisory_xact_lock(1448)")   # une seule instance à la fois, jusqu'au commit
    if force or _applied_schema(conn) != version:        # sinon : une autre instance vient de le faire
        with psycopg.connect(database_url(), autocommit=True) as ddl:
            for statement in re.sub(r"--.*", "", sql).split(";"):
                if statement.strip():
                    ddl.execute(statement)
        conn.execute("""INSERT INTO schema_version (id, sha256) VALUES (1, %s)
                        ON CONFLICT (id) DO UPDATE SET sha256 = EXCLUDED.sha256, applied_at = now()""", (version,))
    conn.commit()
    # Villes déjà localisées : leur nom officiel (accents) est dans le libellé du géocodage.
    from . import geo
    for c in conn.execute("SELECT id, name, geo_label FROM cities WHERE display_name IS NULL AND geo_label IS NOT NULL").fetchall():
        official = geo.official_name(c["name"], geo.name_from_label(c["geo_label"]))
        if official:
            conn.execute("UPDATE cities SET display_name = %s WHERE id = %s", (official, c["id"]))
    conn.commit()


def dumps(value):
    return json.dumps(value, ensure_ascii=False, default=str)
