"""Comptes, sessions, rôles, CSRF et droits sur les appareils."""
import hmac
import secrets
from datetime import datetime, timedelta, timezone
from functools import wraps

from flask import abort, flash, g, redirect, request, session, url_for
from flask.sessions import SecureCookieSessionInterface
from itsdangerous import BadSignature
from werkzeug.security import check_password_hash, generate_password_hash

from . import db, standby
from .i18n import t

MAX_FAILED_LOGINS = 5
LOCK_DURATION = timedelta(minutes=15)
MIN_PASSWORD_LENGTH = 10

# Hash factice : on vérifie quand même un mot de passe si l'utilisateur n'existe pas,
# pour ne pas révéler par le temps de réponse quels identifiants existent.
_DUMMY_HASH = generate_password_hash("dummy-password-for-timing")


def hash_password(password):
    return generate_password_hash(password)


def password_problem(password):
    if len(password) < MIN_PASSWORD_LENGTH:
        return t("Le mot de passe doit faire au moins {n} caractères.", n=MIN_PASSWORD_LENGTH)
    return None


def generate_temp_password():
    return secrets.token_urlsafe(9)


def attempt_login(username, password):
    """Retourne (user, message_erreur)."""
    now = datetime.now(timezone.utc)
    user = db.query("SELECT * FROM users WHERE username = %s", (username,), one=True)
    if user is None:
        check_password_hash(_DUMMY_HASH, password)
        return None, t("Identifiant ou mot de passe incorrect.")
    if user["locked_until"] and user["locked_until"] > now:
        return None, t("Trop de tentatives. Réessaie dans quelques minutes.")
    if not check_password_hash(user["password_hash"], password):
        failed = user["failed_logins"] + 1
        locked_until = now + LOCK_DURATION if failed >= MAX_FAILED_LOGINS else None
        db.execute(
            "UPDATE users SET failed_logins = %s, locked_until = %s WHERE id = %s",
            (0 if locked_until else failed, locked_until, user["id"]),
        )
        db.commit()
        return None, t("Identifiant ou mot de passe incorrect.")
    if not user["active"]:
        return None, t("Ce compte est désactivé.")
    db.execute(
        "UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = %s",
        (user["id"],),
    )
    return user, None


REMEMBER_LIFETIME = timedelta(days=30)


class RememberSessionInterface(SecureCookieSessionInterface):
    """Cookie de session signé, comme Flask, avec deux durées comptées depuis la dernière visite :
    30 jours si « Rester connecté » est coché (appli installée sur le téléphone), sinon
    PERMANENT_SESSION_LIFETIME (12 h). Changer de mot de passe déconnecte toujours partout (« sv »)."""

    def lifetime(self, app, data):
        return REMEMBER_LIFETIME if data.get("remember") else app.permanent_session_lifetime

    def open_session(self, app, request):
        s = self.get_signing_serializer(app)
        if s is None:
            return None
        val = request.cookies.get(self.get_cookie_name(app))
        if not val:
            return self.session_class()
        try:
            data, signed_at = s.loads(val, max_age=int(REMEMBER_LIFETIME.total_seconds()), return_timestamp=True)
        except BadSignature:
            return self.session_class()
        if datetime.now(timezone.utc) - signed_at > self.lifetime(app, data):
            return self.session_class()
        return self.session_class(data)

    def get_expiration_time(self, app, session):
        if session.permanent:
            return datetime.now(timezone.utc) + self.lifetime(app, session)
        return None


def start_session(user, remember=False):
    session.clear()
    session["uid"] = user["id"]
    session["sv"] = user["session_version"]
    session["csrf"] = secrets.token_urlsafe(32)
    session["remember"] = bool(remember)
    session.permanent = True


def load_current_user():
    g.user = None
    uid = session.get("uid")
    if uid is None:
        return
    user = db.query("SELECT * FROM users WHERE id = %s", (uid,), one=True)
    if user is None or not user["active"] or user["session_version"] != session.get("sv"):
        session.clear()
        return
    g.user = user


def csrf_token():
    if "csrf" not in session:
        session["csrf"] = secrets.token_urlsafe(32)
    return session["csrf"]


def check_csrf():
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return
    sent = request.form.get("csrf_token") or request.headers.get("X-CSRF-Token") or ""
    if not hmac.compare_digest(sent, session.get("csrf", "")):
        abort(400, t("Jeton CSRF invalide, recharge la page."))


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if g.user is None:
            return redirect(url_for("web.login", next=request.path))
        if g.user["must_change_password"] and request.endpoint not in ("web.change_password", "web.logout"):
            flash(t("Choisis un nouveau mot de passe pour continuer."))
            return redirect(url_for("web.change_password"))
        return view(*args, **kwargs)

    return wrapped


def admin_required(view):
    @wraps(view)
    @login_required
    def wrapped(*args, **kwargs):
        if g.user["role"] != "admin":
            abort(403)
        return view(*args, **kwargs)

    return wrapped


def is_admin():
    return g.user is not None and g.user["role"] == "admin"


def accessible_devices():
    if is_admin():
        devices = db.query("SELECT * FROM devices ORDER BY name")
    else:
        devices = db.query(
            """SELECT d.* FROM devices d JOIN user_devices ud ON ud.device_id = d.id
               WHERE ud.user_id = %s ORDER BY d.name""",
            (g.user["id"],),
        )
    return [standby.freshen(d) for d in devices]


def device_or_403(device_id):
    """Vérifie côté serveur que l'utilisateur courant a le droit d'agir sur cet appareil."""
    device = db.query("SELECT * FROM devices WHERE id = %s", (device_id,), one=True)
    if device is None:
        abort(404)
    if not is_admin() and not db.query(
        "SELECT 1 FROM user_devices WHERE user_id = %s AND device_id = %s",
        (g.user["id"], device_id),
        one=True,
    ):
        abort(403)
    return standby.freshen(device)


def active_admin_count(excluding_user_id=None):
    row = db.query(
        "SELECT count(*) AS n FROM users WHERE role = 'admin' AND active AND id <> %s",
        (excluding_user_id or 0,),
        one=True,
    )
    return row["n"]
