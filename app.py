"""Point d'entrée Flask (détecté automatiquement par Vercel)."""
import os
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from flask import Flask, g, render_template

from namaz import api, auth, db, web

TZ = ZoneInfo(os.environ.get("DISPLAY_TIMEZONE", "Europe/Paris"))

app = Flask(__name__, static_folder="public/static", static_url_path="/static")
app.config.update(
    SECRET_KEY=os.environ.get("SECRET_KEY") or os.urandom(32),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=bool(os.environ.get("VERCEL")),
    PERMANENT_SESSION_LIFETIME=timedelta(hours=12),
    DISPLAY_TIMEZONE=os.environ.get("DISPLAY_TIMEZONE", "Europe/Paris"),
    MAX_CONTENT_LENGTH=60 * 1024 * 1024,  # upload local (dev) ; sur Vercel les MP3 ne passent pas par Flask
)
if os.environ.get("VERCEL") and not os.environ.get("SECRET_KEY"):
    raise RuntimeError("SECRET_KEY doit être défini en production")

app.register_blueprint(api.bp)
app.register_blueprint(web.bp)
app.teardown_appcontext(db.close_db)


@app.before_request
def before_request():
    from flask import request
    if request.blueprint == "api" or request.endpoint in ("static", "web.local_blob"):
        return
    auth.load_current_user()
    auth.check_csrf()


@app.after_request
def security_headers(resp):
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    return resp


@app.context_processor
def inject():
    return {"csrf_token": auth.csrf_token, "current_user": g.get("user"), "is_admin": auth.is_admin}


app.add_template_filter(web.cap, "cap")
app.add_template_filter(web.category_name, "catname")
app.add_template_filter(web.event_label, "event")


@app.template_filter("local")
def local_time(value, fmt="%d/%m/%Y %H:%M"):
    if not value:
        return "—"
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            return value
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(TZ).strftime(fmt)


@app.template_filter("ago")
def ago(value):
    if not value:
        return "jamais"
    if isinstance(value, str):
        value = datetime.fromisoformat(value)
    s = int((datetime.now(timezone.utc) - value).total_seconds())
    if s < 60:
        return f"il y a {max(s, 0)} s"
    if s < 3600:
        return f"il y a {s // 60} min"
    if s < 86400:
        return f"il y a {s // 3600} h"
    return f"il y a {s // 86400} j"


@app.template_filter("filesize")
def filesize(n):
    if n is None:
        return "—"
    n = float(n)
    for unit in ("o", "Ko", "Mo", "Go"):
        if n < 1024:
            return f"{n:.0f} {unit}" if unit == "o" else f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} To"


@app.get("/favicon.ico")
def favicon():
    # Les navigateurs demandent /favicon.ico d'office : on sert l'icône PNG.
    return app.send_static_file("favicon-32.png")


@app.errorhandler(403)
def forbidden(e):
    return render_template("error.html", code=403, message="Accès refusé."), 403


@app.errorhandler(404)
def not_found(e):
    return render_template("error.html", code=404, message="Page introuvable."), 404
