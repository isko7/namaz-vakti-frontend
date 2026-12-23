"""Accès Postgres : une connexion par requête (adapté au serverless Vercel + Neon pooler)."""
import json
import os

import psycopg
from flask import g
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb


def database_url():
    url = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL")
    if not url:
        raise RuntimeError("DATABASE_URL (ou POSTGRES_URL) n'est pas défini")
    return url


def connect():
    return psycopg.connect(database_url(), row_factory=dict_row)


_schema_checked = False


def get_db():
    global _schema_checked
    if "db" not in g:
        g.db = connect()
        if not _schema_checked:
            # Une fois par instance (démarrage à froid) : schema.sql est idempotent,
            # les nouvelles colonnes s'ajoutent donc sans relancer init-db.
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
    finally:
        db.close()


def query(sql, params=(), one=False):
    with get_db().cursor() as cur:
        cur.execute(sql, params)
        if cur.description is None:
            return None
        rows = cur.fetchall()
    return (rows[0] if rows else None) if one else rows


def execute(sql, params=()):
    with get_db().cursor() as cur:
        cur.execute(sql, params)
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


def init_schema(conn):
    """Applique schema.sql. Une seule instance à la fois : au démarrage à froid, plusieurs requêtes arrivent souvent
    ensemble et deux exécutions en parallèle se bloqueraient l'une l'autre (« deadlock detected »)."""
    path = os.path.join(os.path.dirname(os.path.dirname(__file__)), "schema.sql")
    conn.execute("SELECT pg_advisory_xact_lock(1448)")
    with open(path, encoding="utf-8") as f:
        conn.execute(f.read())
    conn.commit()   # libère le verrou et les tables tout de suite, sans attendre la fin de la requête
    # Villes déjà localisées : leur nom officiel (accents) est dans le libellé du géocodage.
    from . import geo
    for c in conn.execute("SELECT id, name, geo_label FROM cities WHERE display_name IS NULL AND geo_label IS NOT NULL").fetchall():
        official = geo.official_name(c["name"], geo.name_from_label(c["geo_label"]))
        if official:
            conn.execute("UPDATE cities SET display_name = %s WHERE id = %s", (official, c["id"]))
    conn.commit()


def dumps(value):
    return json.dumps(value, ensure_ascii=False, default=str)
