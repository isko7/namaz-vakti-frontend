"""Récupère le script de l'agent Raspi depuis le dépôt GitHub public (namaz-vakti)."""
import hashlib
import os
import re

import requests

from .i18n import t

REPO = os.environ.get("AGENT_REPO", "isko7/namaz-vakti")
BRANCH = os.environ.get("AGENT_BRANCH", "main")
PATH = os.environ.get("AGENT_PATH", "pi/namaz-vakti.py")
VERSION_RE = re.compile(r'^AGENT_VERSION\s*=\s*["\']([0-9A-Za-z._-]{1,30})["\']', re.M)


class GitHubError(Exception):
    pass


def _headers():
    h = {"Accept": "application/vnd.github+json", "User-Agent": "namaz-vakti-web"}
    if os.environ.get("GITHUB_TOKEN"):  # optionnel (dépôt privé ou limite de requêtes)
        h["Authorization"] = f"Bearer {os.environ['GITHUB_TOKEN']}"
    return h


def latest_agent():
    """Dernier commit de la branche + script de l'agent à ce commit.

    L'URL renvoyée est épinglée sur le commit : un push ultérieur sur la branche ne change
    pas ce que les Raspis téléchargent tant qu'on n'a pas republié."""
    try:
        r = requests.get(f"https://api.github.com/repos/{REPO}/commits/{BRANCH}", headers=_headers(), timeout=10)
        r.raise_for_status()
        commit = r.json()
        sha = commit["sha"]
        url = f"https://raw.githubusercontent.com/{REPO}/{sha}/{PATH}"
        f = requests.get(url, timeout=15)
        f.raise_for_status()
    except (requests.RequestException, KeyError, ValueError) as e:
        raise GitHubError(t("GitHub injoignable ou fichier introuvable : {err}", err=e)) from e
    code = f.content
    match = VERSION_RE.search(code.decode("utf-8", "replace"))
    if not match:
        raise GitHubError(t("AGENT_VERSION introuvable dans {path}", path=PATH))
    try:
        compile(code, PATH, "exec")
    except SyntaxError as e:
        raise GitHubError(t("le script de {branch} ne compile pas : {err}", branch=BRANCH, err=e)) from e
    return {
        "version": match.group(1),
        "url": url,
        "sha256": hashlib.sha256(code).hexdigest(),
        "commit": sha,
        "commit_message": (commit.get("commit", {}).get("message") or "").splitlines()[0][:120],
        "commit_date": commit.get("commit", {}).get("committer", {}).get("date"),
    }
