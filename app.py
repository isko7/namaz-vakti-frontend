"""Point d'entrée Flask (détecté automatiquement par Vercel)."""
import hashlib
import json
import os
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from zoneinfo import ZoneInfo

from flask import Flask, g, jsonify, redirect, render_template, request, url_for

from namaz import api, auth, db, i18n, pages, times, web  # noqa: F401 - times ajoute ses adresses à api.bp
from namaz.i18n import t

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

app.session_interface = auth.RememberSessionInterface()   # « Rester connecté » : 30 jours, sinon 12 h
app.register_blueprint(api.bp)
app.register_blueprint(web.bp)
app.teardown_appcontext(db.close_db)


@app.before_request
def before_request():
    i18n.load_language()
    if request.blueprint == "api" or request.endpoint in ("static", "web.local_blob", "favicon", "web_manifest", "service_worker", "offline", "android_app", "set_language",
                                                          "web.device_status_fragment"):   # vérifie l'accès elle-même, si possible sans la base
        return
    if request.endpoint in ("web.dashboard", "web.device_detail"):   # page gardée par le téléphone et toujours bonne : sans la base
        resp = pages.still_good(web.local_now(), web.device_status)
        if resp is not None:
            return resp
    auth.load_current_user()
    auth.check_csrf()


@app.after_request
def security_headers(resp):
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    if resp.mimetype == "text/html":
        resp.headers.setdefault("Cache-Control", "private, no-cache")
    return resp


@lru_cache(maxsize=None)
def file_version(filename):
    """Empreinte d'un fichier de public/static, ajoutée à son adresse (« style.css?v=… ») : le navigateur peut le garder pour de bon,
    l'adresse change avec le contenu. vercel.json règle l'en-tête et joint ces fichiers à la fonction, que Vercel en prive d'habitude ;
    sans eux, version du déploiement."""
    try:
        with open(os.path.join(app.static_folder, filename), "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()[:10]
    except OSError:
        return (os.environ.get("VERCEL_GIT_COMMIT_SHA") or "dev")[:10]


@app.url_defaults
def version_static_files(endpoint, values):
    if endpoint == "static" and "filename" in values:
        values.setdefault("v", file_version(values["filename"]))


@app.context_processor
def inject():
    return {"csrf_token": auth.csrf_token, "current_user": g.get("user"), "is_admin": auth.is_admin}


i18n.init_app(app)
app.add_template_filter(web.cap, "cap")
app.add_template_filter(web.city_label, "cityname")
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
        return t("jamais")
    if isinstance(value, str):
        value = datetime.fromisoformat(value)
    s = int((datetime.now(timezone.utc) - value).total_seconds())
    if s < 60:
        return t("il y a {n} s", n=max(s, 0))
    if s < 3600:
        return t("il y a {n} min", n=s // 60)
    if s < 86400:
        return t("il y a {n} h", n=s // 3600)
    return t("il y a {n} j", n=s // 86400)


@app.template_filter("filesize")
def filesize(n):
    if n is None:
        return "—"
    n = float(n)
    for unit in ("o", "Ko", "Mo", "Go"):
        if n < 1024:
            return f"{n:.0f} {t(unit)}" if unit == "o" else f"{n:.1f} {t(unit)}"
        n /= 1024
    return f"{n:.1f} {t('To')}"


@app.get("/favicon.ico")
def favicon():
    # Les navigateurs demandent /favicon.ico d'office : on sert l'icône PNG.
    return app.send_static_file("favicon-32.png")


# --------------------------------------------------------------------------- appli installable (Android, iOS, ordinateur)

@app.get("/.well-known/assetlinks.json")
def android_app():
    """Prouve à Chrome que l'appli Android (dépôt namaz-vakti-android) est à nous : elle ouvre le site sans barre d'adresse.
    Empreinte publique du certificat de signature, à changer seulement si la clé change."""
    resp = jsonify([{"relation": ["delegate_permission/common.handle_all_urls"], "target": {
        "namespace": "android_app", "package_name": "fr.kilinc.namazvakti", "sha256_cert_fingerprints": [
            "5C:BF:A8:48:02:5D:03:66:C0:8C:DC:B4:25:49:F0:36:9E:FF:B3:D1:EE:FB:5D:63:EA:30:13:D7:81:F2:A7:9B"]}}])
    resp.headers["Cache-Control"] = "public, max-age=0, s-maxage=3600"
    return resp


@app.get("/manifest.webmanifest")
def web_manifest():
    """Fiche de l'appli : nom, icônes, couleurs, ouverture en plein écran depuis l'écran d'accueil."""
    # Icônes sans version dans l'adresse : une adresse qui change ferait réinstaller l'appli par Android.
    icon = lambda f, size, purpose: {"src": f"{app.static_url_path}/{f}", "sizes": size, "type": "image/png", "purpose": purpose}
    data = {
        "id": "/",
        "name": "Namaz Vakti",
        "short_name": "Namaz Vakti",
        "description": t("Horaires de prière, compte à rebours avant l'ezan, Kıble et calendrier hégirien ; pilotage des Raspis."),
        "lang": i18n.current(),
        "dir": i18n.direction(),
        "start_url": "/",
        "scope": "/",
        "display": "standalone",
        "background_color": "#11665a",
        "theme_color": "#11665a",
        "categories": ["lifestyle", "utilities"],
        "icons": [icon("favicon-192.png", "192x192", "any"), icon("icon-512.png", "512x512", "any"),
                  icon("icon-maskable-192.png", "192x192", "maskable"), icon("icon-maskable-512.png", "512x512", "maskable")],
    }
    resp = app.response_class(json.dumps(data, ensure_ascii=False), mimetype="application/manifest+json")
    resp.headers["Cache-Control"] = "private, max-age=3600"   # dépend de la langue (cookie)
    return resp


@app.get("/sw.js")
def service_worker():
    """Service worker, servi à la racine pour couvrir tout le site. Sa version suit le commit déployé :
    après chaque déploiement, le navigateur installe la nouvelle version."""
    version = (os.environ.get("VERCEL_GIT_COMMIT_SHA") or "dev")[:12]
    resp = app.response_class(render_template("sw.js", version=version), mimetype="text/javascript")
    resp.headers["Cache-Control"] = "no-cache"
    return resp


OFFLINE_TEXTS = {"title": "Pas de connexion", "down": "Namaz Vakti n'est pas joignable pour le moment.",
                 "raspi": "Les Raspis continuent de jouer l'ezan à l'heure : elles gardent les horaires de la semaine.", "retry": "Réessayer"}


@app.get("/offline")
def offline():
    """Page affichée par le service worker quand le réseau manque (mise en cache à l'installation)."""
    texts = {code: {k: i18n.translate_to(code, msg) for k, msg in OFFLINE_TEXTS.items()} for code in i18n.COLUMNS}
    return render_template("offline.html", offline_texts=texts)


@app.get("/lang/<code>")
def set_language(code):
    """Change la langue (cookie d'un an) et revient à la page d'origine. Utilisée sans JavaScript ; sinon app.js s'en charge."""
    target = request.args.get("next", "/")
    if not target.startswith("/") or target.startswith(("//", "/\\")):   # jamais vers un autre site
        target = "/"
    resp = redirect(target)
    if code in i18n.LANGUAGES:
        resp.set_cookie(i18n.COOKIE, code, max_age=i18n.COOKIE_MAX_AGE, samesite="Lax", secure=bool(os.environ.get("VERCEL")))
    return resp


@app.errorhandler(403)
def forbidden(e):
    return render_template("error.html", code=403, message=t("Accès refusé.")), 403


@app.errorhandler(404)
def not_found(e):
    return render_template("error.html", code=404, message=t("Page introuvable.")), 404
