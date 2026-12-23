"""Stockage des fichiers : Vercel Blob en production, dossier local en développement.

Vercel Blob : le navigateur envoie le fichier directement à Blob (la limite de 4,5 Mo
des fonctions Vercel ne s'applique donc pas). Flask ne fait que délivrer un jeton
client à durée limitée, restreint à un chemin et une taille, selon le protocole
`handleUpload` de @vercel/blob (même format de jeton que generateClientTokenFromReadWriteToken).
"""
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time

import requests

from .i18n import t

BLOB_API_URL = os.environ.get("VERCEL_BLOB_API_URL", "https://vercel.com/api/blob")
BLOB_API_VERSION = "13"
LOCAL_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), ".local-blob")

MAX_AUDIO_BYTES = 50 * 1024 * 1024
MAX_AGENT_BYTES = 2 * 1024 * 1024


class BlobConfigError(Exception):
    pass


def rw_token():
    # Tolère les espaces / guillemets ajoutés par erreur en copiant la valeur.
    return os.environ.get("BLOB_READ_WRITE_TOKEN", "").strip().strip("'\"").strip()


def check_token():
    """Le jeton doit avoir la forme vercel_blob_rw_<storeId>_<secret>. Message sans révéler le secret."""
    token = rw_token()
    if re.fullmatch(r"vercel_blob_rw_[A-Za-z0-9]+_[A-Za-z0-9]+", token):
        return token
    raise BlobConfigError(t(
        "BLOB_READ_WRITE_TOKEN n'a pas le format attendu « {format} » (la valeur actuelle commence par « {start}… », {n} caractères). Recopie-le depuis Vercel → Storage → ton store Blob → .env.local, puis redéploie.",
        format="vercel_blob_rw_<id>_<secret>", start=token[:15], n=len(token)))


def backend():
    """'vercel' si un jeton Blob est configuré ; sur Vercel sans jeton, 'unconfigured'
    (le disque y est en lecture seule) ; sinon 'local' (développement uniquement)."""
    if rw_token():
        return "vercel"
    return "unconfigured" if os.environ.get("VERCEL") else "local"


def safe_name(name):
    name = os.path.basename(name or "").strip()
    name = re.sub(r"[^A-Za-z0-9._-]+", "_", name)
    return name.strip("._")[:120]


def generate_client_token(pathname, maximum_size, allowed_content_types=None, valid_seconds=3600):
    token = check_token()
    store_id = token.split("_")[3]
    payload_obj = {
        "pathname": pathname,
        "maximumSizeInBytes": maximum_size,
        "addRandomSuffix": True,
        "validUntil": int(time.time() * 1000) + valid_seconds * 1000,
    }
    if allowed_content_types:
        payload_obj["allowedContentTypes"] = allowed_content_types
    payload = base64.b64encode(json.dumps(payload_obj, separators=(",", ":")).encode()).decode()
    signature = hmac.new(token.encode(), payload.encode(), hashlib.sha256).hexdigest()
    inner = base64.b64encode(f"{signature}.{payload}".encode()).decode()
    return f"vercel_blob_client_{store_id}_{inner}"


def delete(urls):
    """Supprime des blobs (best effort : une erreur n'empêche pas la suppression en base)."""
    urls = [u for u in urls if u]
    if not urls:
        return
    if backend() == "local":
        for url in urls:
            rel = url.split("/local-blob/", 1)[-1]
            path = os.path.normpath(os.path.join(LOCAL_DIR, rel))
            if path.startswith(LOCAL_DIR) and os.path.isfile(path):
                os.remove(path)
        return
    requests.post(
        f"{BLOB_API_URL}/delete",
        headers={
            "authorization": f"Bearer {rw_token()}",
            "x-api-version": BLOB_API_VERSION,
            "content-type": "application/json",
        },
        data=json.dumps({"urls": urls}),
        timeout=10,
    ).raise_for_status()


def save_local(pathname, fileobj):
    """Mode développement : enregistre le fichier sous web/.local-blob/ avec un suffixe aléatoire."""
    root, ext = os.path.splitext(pathname)
    pathname = f"{root}-{secrets.token_hex(8)}{ext}"
    path = os.path.normpath(os.path.join(LOCAL_DIR, pathname))
    if not path.startswith(LOCAL_DIR):
        raise ValueError("chemin invalide")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    sha = hashlib.sha256()
    size = 0
    with open(path, "wb") as out:
        for chunk in iter(lambda: fileobj.read(65536), b""):
            sha.update(chunk)
            size += len(chunk)
            out.write(chunk)
    return pathname, sha.hexdigest(), size
