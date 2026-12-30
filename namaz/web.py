"""Interface web : tableau de bord, pilotage des appareils, administration."""
import re
import secrets
import uuid
from datetime import date, datetime, timedelta, timezone

from flask import (Blueprint, abort, flash, g, jsonify, redirect, render_template, request,
                   send_from_directory, url_for)

from . import auth, blob, db, diyanet, geo, github, hijri, i18n, manifest, pages, standby
from .api import MAX_LOG_LINES, hash_token
from .auth import admin_required, login_required
from .i18n import known, t

bp = Blueprint("web", __name__)

USER_COMMANDS = ("reboot", "restart", "play_now")
COMMAND_LABELS = {
    "reboot": "Redémarrer la Raspi",
    "restart": "Redémarrer le script",
    "play_next": "MP3 forcé au prochain ezan (supprimé)",  # anciennes lignes de l'historique
    "play_now": "Jouer maintenant",
}
COMMAND_TTL = timedelta(hours=24)
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
AUDIO_PATH_RE = re.compile(r"^audio/(%s)/[A-Za-z0-9._-]+\.mp3$" % "|".join(manifest.CATEGORIES))
AGENT_PATH_RE = re.compile(r"^agent/namaz-vakti-[A-Za-z0-9._-]+\.py$")


# --------------------------------------------------------------------------- helpers

def power_state(throttled):
    """Alimentation de la Raspi d'après `vcgencmd get_throttled` (agent >= 2.0.6) ; None si inconnue.
    Bits 0 / 16 : sous-tension maintenant / depuis le démarrage ; 1-3 / 17-19 : fréquence bridée, ralentie, trop chaude."""
    try:
        bits = int(throttled)
    except (TypeError, ValueError):
        return None
    if bits & 0x1:
        level, text = "bad", "sous-tension en ce moment"
    elif bits & 0x10000:
        level, text = "warn", "sous-tension depuis le démarrage"
    elif bits & 0xE000E:
        level, text = "warn", "Raspi bridée (chaleur)"
    else:
        level, text = "ok", "alimentation OK"
    return {"level": level, "text": text, "under_voltage": bool(bits & 0x10001), "raw": f"0x{bits:x}"}


def device_status(device, current_hash=None, admin=None):
    """État affiché sur le tableau de bord, calculé à partir du dernier compte-rendu de la Raspi.
    current_hash et admin : à donner s'ils sont déjà connus (bloc « État » affiché sans ouvrir la base)."""
    now = datetime.now(timezone.utc)
    last = device["last_seen_at"]
    # Hors ligne après 3 passages manqués ; un de plus, car seul un passage sur deux est noté (standby.note).
    online = bool(last and now - last < timedelta(seconds=4 * manifest.poll_interval() + 30))
    report = device["last_report"] or {}
    current_hash = current_hash or manifest.manifest_hash(manifest.build(device))
    return {
        "online": online,
        "never_seen": last is None,
        "synced": report.get("manifest_hash") == current_hash,
        "manifest_hash": current_hash,
        "ip": report.get("ip") if (auth.is_admin() if admin is None else admin) else None,
        "report": report,
        "status": report.get("status") or {},
        "power": power_state((report.get("status") or {}).get("throttled")),
    }


def all_audio():
    return db.query("SELECT * FROM audio_files WHERE NOT deleted ORDER BY category, name")


def new_device_token():
    return "nvd_" + secrets.token_urlsafe(32)


def form_ids(field):
    out = []
    for v in request.form.getlist(field):
        try:
            out.append(int(v))
        except ValueError:
            pass
    return out


WEEKDAYS = ("lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim.")


def category_name(cat):
    """« aksam » → « Akşam » ; catégorie inconnue → majuscule simple."""
    return manifest.CATEGORY_NAMES.get(cat) or cap(cat)


EVENT_KINDS = {"ezan": "Ezan", "alert10": "Alerte 10 min ·", "alert45": "Alerte 45 min ·", "bird": "Oiseaux ·",
               "iftar": "Son d'iftar ·", "sala": "Salâ ·", "dua": "Ezan duası ·"}


def event_label(value):
    """« alert10 Akşam » → « Alerte 10 min · Akşam », « ezan Öğle » → « Ezan Öğle » (dans la langue de l'interface)."""
    value = str(value or "")
    kind, _, rest = value.partition(" ")
    if kind.lower() in EVENT_KINDS:
        prayer, chosen = rest.removesuffix(" (choisi)"), rest.endswith(" (choisi)")
        rest = t(prayer) + (f" ({t('choisi')})" if chosen else "")
        return f"{t(EVENT_KINDS[kind.lower()])} {rest}".strip()
    return known(value[:1].upper() + value[1:])


def cap(value):
    """Majuscule au début de chaque mot (« saint-denis » → « Saint-Denis »), sans toucher au reste."""
    return re.sub(r"(^|[\s\-'’])(\w)", lambda m: m.group(1) + m.group(2).upper(), str(value or ""))


city_label = diyanet.city_label   # nom affiché d'une ville (« Châteaudun »), filtre « cityname »
DISPLAY_TZ = manifest.DISPLAY_TZ


def local_now():
    return datetime.now(DISPLAY_TZ)


def local_today():
    return local_now().date()


def week_times(city_id, days=7):
    """Horaires des `days` prochains jours (à partir d'aujourd'hui, heure de Paris) pour une ville."""
    if not city_id:
        return []
    rows = db.query(
        "SELECT day, times FROM prayer_times WHERE city_id = %s AND day >= %s ORDER BY day LIMIT %s",
        (city_id, local_today(), days),
    )
    days = [{"date": r["day"].isoformat(), "weekday": t(WEEKDAYS[r["day"].weekday()]),
             "day": f"{r['day']:%d/%m}", "times": r["times"], "_d": r["day"]} for r in rows]
    # Jours saints (Kandil, Bayram, Ramazan…) d'après les dates hégiriennes de Diyanet.
    infos = [hijri.day_info(d["_d"], d["times"]) for d in days]
    events = hijri.events_for(infos)
    for d, info in zip(days, infos):
        d["hijri"] = hijri_label(info)
        d["events"] = events.get(d.pop("_d"), [])
    return days


def hijri_label(info):
    """Date hégirienne d'un jour : libellé Diyanet en français et en turc, mois traduit dans les autres langues."""
    if not info["hijri"] or i18n.current() in ("fr", "tr"):
        return info["hijri_long"]
    y, m, d = info["hijri"]
    return f"{d} {t(hijri.MONTHS[m - 1])} {y}"


def today_data(city_id, plan):
    """Données de la page appareil pour hero.js : horaires d'hier à J+7, dates hégiriennes, Kıble,
    jours saints, ezan prévus. Tout le reste (lune, arc du soleil, Ramazan…) est calculé dans le navigateur."""
    if not city_id:
        return None
    rows = db.query(
        "SELECT day, times FROM prayer_times WHERE city_id = %s AND day >= %s ORDER BY day LIMIT 9",
        (city_id, local_today() - timedelta(days=1)),
    )
    infos = [hijri.day_info(r["day"], r["times"]) for r in rows]
    events = hijri.events_for(infos)
    days = []
    for r, info in zip(rows, infos):
        iso = r["day"].isoformat()
        days.append({
            "date": iso,
            "times": {k: r["times"].get(k) for k in ("fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha")},
            "hijri": list(info["hijri"]) if info["hijri"] else None,
            "hijri_long": hijri_label(info),
            "qibla": info["qibla"],
            "events": events.get(r["day"], []),
            "files": {p: (plan.get(f"{iso}|{p}") or {}).get("name", "").removesuffix(".mp3")
                      for p in ("fajr", "dhuhr", "asr", "maghrib", "isha")},
        })
    city = db.query("SELECT name, lat, lon, geo_label FROM cities WHERE id = %s", (city_id,), one=True)
    geo_info = {"lat": city["lat"], "lon": city["lon"], "label": city["geo_label"]} if city and city["lat"] is not None else None
    return {"tz": str(DISPLAY_TZ), "days": days, "geo": geo_info}


# --------------------------------------------------------------------------- session

@bp.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        user, error = auth.attempt_login(request.form.get("username", "").strip(), request.form.get("password", ""))
        if error:
            flash(error, "error")
            return render_template("login.html"), 401
        auth.start_session(user, remember=request.form.get("remember") == "1")
        db.audit("login", user=user)
        nxt = request.args.get("next", "")
        return redirect(nxt if nxt.startswith("/") and not nxt.startswith("//") else url_for("web.dashboard"))
    return render_template("login.html")


# Dernière version publiée par le dépôt des Raspis (dossier android/)
APK = "https://github.com/isko7/namaz-vakti/releases/latest/download/namaz-vakti.apk"


@bp.get("/appli")
def app_page():
    """Page à envoyer à la famille : comment installer l'appli. Sans compte."""
    return render_template("appli.html", apk=APK)


@bp.post("/logout")
def logout():
    from flask import session
    session.clear()
    return redirect(url_for("web.login"))


@bp.route("/password", methods=["GET", "POST"])
@login_required
def change_password():
    if request.method == "POST":
        from werkzeug.security import check_password_hash
        current = request.form.get("current", "")
        new = request.form.get("new", "")
        if not check_password_hash(g.user["password_hash"], current):
            flash(t("Mot de passe actuel incorrect."), "error")
        elif new != request.form.get("confirm", ""):
            flash(t("Les deux mots de passe ne correspondent pas."), "error")
        elif auth.password_problem(new):
            flash(auth.password_problem(new), "error")
        else:
            db.execute(
                """UPDATE users SET password_hash = %s, must_change_password = FALSE,
                   session_version = session_version + 1 WHERE id = %s RETURNING session_version""",
                (auth.hash_password(new), g.user["id"]),
            )
            db.audit("password_changed")
            user = db.query("SELECT * FROM users WHERE id = %s", (g.user["id"],), one=True)
            from flask import session
            auth.start_session(user, remember=session.get("remember", False))   # garde le choix « Rester connecté »
            flash(t("Mot de passe modifié."))
            return redirect(url_for("web.dashboard"))
    return render_template("password.html")


# --------------------------------------------------------------------------- appareils

@bp.get("/")
@login_required
def dashboard():
    devices = auth.accessible_devices()
    # Un utilisateur simple avec un seul appareil arrive directement sur sa page (sans redirection : un aller-retour de moins).
    if not auth.is_admin() and len(devices) == 1:
        return device_page(devices[0])
    rows = [(d, device_status(d)) for d in devices]
    return pages.render("dashboard.html", rows, local_now(), auth.is_admin(), rows=rows)


@bp.get("/devices/<int:device_id>")
@login_required
def device_detail(device_id):
    return device_page(auth.device_or_403(device_id))


def device_page(device):
    device_id, now = device["id"], local_now()
    status = device_status(device)
    files = [f for f in all_audio() if f["category"] in manifest.CATEGORIES]   # sans les catégories retirées
    present = set((status["status"].get("files_present") or []))
    playlists = manifest.resolve_playlists(device, files)
    commands = db.query(
        """SELECT c.*, u.username FROM commands c LEFT JOIN users u ON u.id = c.created_by
           WHERE c.device_id = %s ORDER BY c.created_at DESC LIMIT 20""",
        (device_id,),
    )
    city = db.query("SELECT id, name, display_name FROM cities WHERE id = %s", (device["city_id"],), one=True) if device["city_id"] else None
    slots = manifest.scheduled_slots(device["id"], 0)
    ctx = dict(device=device, st=status, files=files, present=present, playlists=playlists,
               commands=commands, command_labels=COMMAND_LABELS, city=city,
               labels=manifest.CATEGORY_LABELS,
               pending_count=sum(1 for c in commands if c["status"] == "pending"),
               ezan_list=ezan_list(files, playlists),
               schedule={f"{r['day'].isoformat()}|{r['prayer']}": r for r in slots if r["audio_id"]},
               now_local=now.strftime("%Y-%m-%d %H:%M"),
               week=week_times(device["city_id"]))
    ctx["plan"] = predict_plan(ctx["week"], ctx["now_local"], ctx["schedule"], playlists, files,
                               status["status"].get("rotation"))
    ctx["rotation_known"] = "rotation" in status["status"]
    # Horloge, compte à rebours, Ramazan, Kandil, arc du soleil, Kıble : calculés par hero.js et today.js.
    ctx["today"] = today_data(device["city_id"], ctx["plan"])
    ctx["salas"], ctx["salas_on"] = manifest.SALAS, manifest.salas_on(device["settings"])
    ctx["sala_slots"] = sala_slots(ctx["week"], device["settings"], slots, [f["name"] for f in files if f["id"] in playlists["sala"]])
    if auth.is_admin():
        ctx["cities"] = db.query("SELECT * FROM cities ORDER BY name")
        ctx["users"] = db.query("SELECT id, username, role FROM users ORDER BY username")
        ctx["assigned"] = {r["user_id"] for r in db.query(
            "SELECT user_id FROM user_devices WHERE device_id = %s", (device_id,))}
        ctx["chosen"] = (device["settings"] or {}).get("playlists") or {}
    known_days = (ctx["today"] or {}).get("days")
    return pages.render("device.html", [(device, status)], now, auth.is_admin(), until=known_days[-1]["date"] if known_days else None,
                        turns=rotation_turns(ctx["week"], ctx["plan"], playlists, now.date().isoformat()), **ctx)


@bp.get("/devices/<int:device_id>/status")
def device_status_fragment(device_id):
    """Bloc « État » et pastille de l'en-tête, rechargés toutes les 20 s par la page (sans recharger la page entière). Tant que rien n'a
    changé, ils viennent de la mémoire partagée : une page laissée ouverte n'empêche pas la base de dormir (voir standby.py)."""
    seen = standby.watched(device_id)
    if seen is None:
        auth.load_current_user()
        return _device_status_from_db(device_id)
    device, manifest_hash, admin = seen
    return render_template("_poll.html", device=device, st=device_status(device, manifest_hash, admin))


@login_required
def _device_status_from_db(device_id):
    device = auth.device_or_403(device_id)
    st = device_status(device)
    standby.watch(device_id, standby.pointer(device, st["manifest_hash"]), auth.is_admin())
    return render_template("_poll.html", device=device, st=st)


def ezan_list(files, playlists):
    """Pour la « Liste des Ezan » : tous les MP3 de chaque catégorie, actifs ou non, avec leur rang de rotation."""
    out = []
    for cat in manifest.CATEGORIES:
        active = playlists.get(cat) or []
        rows = []
        for f in sorted((f for f in files if f["category"] == cat), key=lambda f: f["name"]):
            rows.append({"file": f, "enabled": f["id"] in active,
                         "rank": active.index(f["id"]) + 1 if f["id"] in active else None})
        out.append({"cat": cat, "label": manifest.CATEGORY_LABELS[cat], "rows": rows, "active": active,
                    "rotation": cat in ("sabah", "aksam", "ezan")})
    return out


def sala_slots(week, settings, slots=(), active=()):
    """Salâs de la semaine, par créneau (« AAAA-MM-JJ|prière ») : heure, MP3 choisi (audio_id, None sans choix) et nom de celui qui
    sera joué quand on le connaît : le choisi, ou le seul actif. Sinon la Raspi en tire un au hasard."""
    chosen = {f"{s['day'].isoformat()}|{s['prayer']}": s for s in slots if s["sala_id"]}
    out = {}
    for s in manifest.salas_for([(date.fromisoformat(d["date"]), d["times"]) for d in week], settings):
        key = f"{s['date']}|{s['prayer']}"
        pick = chosen.get(key) or {}
        out[key] = {"time": s["time"], "audio_id": pick.get("sala_id"),
                    "name": pick.get("sala_name") or (active[0] if len(active) == 1 else None)}
    return out


PRAYER_NAMES = {"fajr": "İmsak", "dhuhr": "Öğle", "asr": "İkindi", "maghrib": "Akşam", "isha": "Yatsı"}
EZAN_CATEGORY = {"fajr": "sabah", "maghrib": "aksam", "dhuhr": "ezan", "asr": "ezan", "isha": "ezan"}


def predict_plan(week, now_local, schedule, playlists, files, rotation):
    """Ezan qui sera joué à chaque créneau à venir, avec la même logique que l'agent de la Raspi :
    1. ezan choisi pour le créneau, 2. sinon rotation.
    Seule la rotation fait avancer l'index (comme sur la Raspi). `rotation` = index courant remonté par la Raspi."""
    by_id = {f["id"]: f for f in files}
    idx = {cat: int((rotation or {}).get(cat, 0) or 0) for cat in ("sabah", "aksam", "ezan")}
    plan = {}
    for d in week:
        for prayer in ("fajr", "dhuhr", "asr", "maghrib", "isha"):
            t = d["times"].get(prayer)
            if not t or f"{d['date']} {t}" <= now_local:
                continue
            key = f"{d['date']}|{prayer}"
            if key in schedule:
                plan[key] = {"name": schedule[key]["name"], "kind": "chosen", "audio_id": schedule[key]["audio_id"]}
            else:
                cat = EZAN_CATEGORY[prayer]
                ids = playlists.get(cat) or []
                if ids:
                    fid = ids[idx[cat] % len(ids)]
                    idx[cat] = (idx[cat] % len(ids)) + 1
                    plan[key] = {"name": by_id[fid]["name"], "kind": "rotation", "audio_id": fid}
    return plan


def rotation_turns(week, plan, playlists, today):
    """Par catégorie : nombre de MP3 joués à tour de rôle, et créneaux du jour encore à venir qui feront avancer la rotation."""
    turns = {cat: [len(playlists.get(cat) or []), []] for cat in ("sabah", "aksam", "ezan")}
    for d in week:
        for prayer, t in d["times"].items() if d["date"] == today else ():
            if (plan.get(f"{today}|{prayer}") or {}).get("kind") == "rotation":
                turns[EZAN_CATEGORY[prayer]][1].append(f"{today} {t}")
    return turns


@bp.post("/devices/<int:device_id>/schedule")
@login_required
def device_schedule(device_id):
    """Choisit (ou retire) l'ezan joué à un créneau précis (un jour + une prière), et la salâ jouée avant quand il y en a une.
    La page n'envoie que ce qui change : sala_id seul ne touche pas à l'ezan. clear, ou rien d'autre : l'ezan choisi est retiré."""
    device = auth.device_or_403(device_id)
    back = redirect(url_for("web.device_detail", device_id=device_id, _anchor="horaires"))
    prayer = request.form.get("prayer", "")
    try:
        day = datetime.strptime(request.form.get("date", ""), "%Y-%m-%d").date()
    except ValueError:
        abort(400)
    if prayer not in manifest.SCHEDULABLE:
        abort(400)
    label = f"{t(WEEKDAYS[day.weekday()])} {day:%d/%m} · {t(PRAYER_NAMES[prayer])}"
    clear, sala_id = "clear" in request.form, request.form.get("sala_id")
    audio_id = "" if clear else request.form.get("audio_id", "")

    def playable(value, category, at, unknown):
        """Le MP3 demandé ; None, avec un message, s'il ne peut pas être joué à cette heure (at, heure de Paris)."""
        audio = db.query("SELECT id, name, category FROM audio_files WHERE id = %s AND NOT deleted", (int(value),), one=True) \
            if value.isdigit() else None
        if audio is None:
            abort(400)
        if audio["category"] != category:
            problem = t("{slot} : choisis un MP3 de la catégorie {cat}.", slot=label, cat=manifest.CATEGORY_NAMES[category])
        elif not at:
            problem = unknown
        elif f"{day.isoformat()} {at}" <= local_now().strftime("%Y-%m-%d %H:%M"):
            problem = t("{slot} : cet horaire est déjà passé.", slot=label)
        else:
            return audio
        flash(problem, "error")
        return None

    def save(column, audio):
        """Enregistre le choix (audio=None : retiré). Faux s'il n'y avait rien à retirer."""
        slot, what = (device_id, day, prayer), "schedule_sala" if column == "sala_id" else "schedule"
        details = {"date": day.isoformat(), "prayer": prayer}
        if audio:
            db.execute(
                f"""INSERT INTO device_schedule (device_id, day, prayer, {column}, created_by) VALUES (%s, %s, %s, %s, %s)
                    ON CONFLICT (device_id, day, prayer) DO UPDATE SET {column} = EXCLUDED.{column},
                      created_by = EXCLUDED.created_by, created_at = now()""",
                (*slot, audio["id"], g.user["id"]),
            )
            db.audit(f"{what}_set", device_id=device_id, details={**details, "audio_id": audio["id"], "name": audio["name"]})
            return True
        if not db.execute(f"""UPDATE device_schedule SET {column} = NULL
                              WHERE device_id = %s AND day = %s AND prayer = %s AND {column} IS NOT NULL""", slot):
            return False
        db.execute("""DELETE FROM device_schedule WHERE device_id = %s AND day = %s AND prayer = %s
                      AND audio_id IS NULL AND sala_id IS NULL""", slot)
        db.audit(f"{what}_removed", device_id=device_id, details=details)
        return True

    if sala_id:
        sala = sala_slots(week_times(device["city_id"]), device["settings"]).get(f"{day.isoformat()}|{prayer}") or {}
        audio = playable(sala_id, "sala", sala.get("time"), t("{slot} : pas de salâ prévue à ce créneau.", slot=label))
        if audio and save("sala_id", audio):
            flash(t("{slot} : salâ {name} à {time}. La Raspi la reçoit au prochain passage.", slot=label, time=sala["time"], name=audio["name"]))
    elif sala_id is not None and save("sala_id", None):
        flash(t("{slot} : choix de la salâ retiré.", slot=label))
    if audio_id:
        row = db.query("SELECT times FROM prayer_times WHERE city_id = %s AND day = %s",
                       (device["city_id"], day), one=True) if device["city_id"] else None
        at = (row["times"] or {}).get(prayer) if row else None
        audio = playable(audio_id, EZAN_CATEGORY[prayer], at, t("{slot} : horaire inconnu pour ce jour.", slot=label))
        if audio and save("audio_id", audio):
            flash(t("{slot} à {time} : {name} sera joué. La Raspi le reçoit au prochain passage.", slot=label, time=at, name=audio["name"]))
    elif (clear or sala_id is None) and save("audio_id", None):
        flash(t("{slot} : retour à l'ezan prévu (rotation).", slot=label))
    return back


@bp.get("/devices/<int:device_id>/logs")
@admin_required
def device_logs(device_id):
    """Dernières lignes de log reçues de la Raspi (bouton « Rafraîchir » de la page appareil)."""
    device = auth.device_or_403(device_id)
    try:
        n = max(10, min(int(request.args.get("n", 200)), 1000))
    except ValueError:
        n = 200
    lines = (device["log_lines"] or [])[-n:]
    last = device["last_seen_at"]
    return jsonify(lines=lines, total=len(device["log_lines"] or []),
                   last_seen=last.isoformat() if last else None,
                   fetched_at=datetime.now(timezone.utc).isoformat())


@bp.post("/devices/<int:device_id>/command")
@login_required
def device_command(device_id):
    device = auth.device_or_403(device_id)
    ctype = request.form.get("type")
    if ctype not in USER_COMMANDS:
        abort(400)
    payload = {}
    if ctype == "play_now":
        try:
            audio_id = int(request.form.get("audio_id", ""))
        except ValueError:
            abort(400)
        audio = db.query("SELECT id, name FROM audio_files WHERE id = %s AND NOT deleted", (audio_id,), one=True)
        if audio is None:
            abort(400)
        payload = {"audio_id": audio["id"], "name": audio["name"]}
    cid = uuid.uuid4()
    db.execute(
        "INSERT INTO commands (id, device_id, type, payload, created_by, expires_at) VALUES (%s, %s, %s, %s, %s, %s)",
        (cid, device_id, ctype, db.jsonb(payload), g.user["id"], datetime.now(timezone.utc) + COMMAND_TTL),
    )
    db.audit(f"command:{ctype}", device_id=device_id, details={"command_id": str(cid), **payload})
    what = t(COMMAND_LABELS[ctype]) + (f" : {payload['name']}" if payload.get("name") else "")
    flash(t("« {what} » envoyé à {device}. Il sera exécuté au prochain passage de la Raspi.", what=what, device=device["name"]))
    anchor = request.form.get("anchor", "")
    return redirect(url_for("web.device_detail", device_id=device_id,
                            _anchor=anchor if re.fullmatch(r"[a-z0-9-]{1,40}", anchor) else None))


@bp.post("/devices/<int:device_id>/commands/<uuid:cid>/cancel")
@login_required
def cancel_command(device_id, cid):
    auth.device_or_403(device_id)
    n = db.execute(
        "UPDATE commands SET status = 'cancelled' WHERE id = %s AND device_id = %s AND status = 'pending'",
        (cid, device_id),
    )
    if n:
        db.audit("command_cancelled", device_id=device_id, details={"command_id": str(cid)})
    return redirect(url_for("web.device_detail", device_id=device_id, _anchor="admin-commandes"))


# --------------------------------------------------------------------------- admin : appareils

@bp.route("/admin/devices/new", methods=["GET", "POST"])
@admin_required
def device_new():
    cities = db.query("SELECT * FROM cities ORDER BY name")
    if request.method == "POST":
        name = request.form.get("name", "").strip()
        if not name:
            flash(t("Nom obligatoire."), "error")
            return render_template("device_new.html", cities=cities)
        if db.query("SELECT 1 FROM devices WHERE name = %s", (name,), one=True):
            flash(t("Un appareil porte déjà ce nom."), "error")
            return render_template("device_new.html", cities=cities)
        city_id = request.form.get("city_id") or None
        token = new_device_token()
        row = db.query(
            "INSERT INTO devices (name, token_hash, city_id) VALUES (%s, %s, %s) RETURNING id",
            (name, hash_token(token), city_id),
            one=True,
        )
        db.audit("device_created", device_id=row["id"], details={"name": name})
        return render_template("secret_once.html", kind="device", device_id=row["id"], name=name,
                               secret=token, server_url=request.url_root.rstrip("/"))
    return render_template("device_new.html", cities=cities)


@bp.post("/admin/devices/<int:device_id>/settings")
@admin_required
def device_settings(device_id):
    device = auth.device_or_403(device_id)
    name = request.form.get("name", "").strip() or device["name"]
    if name != device["name"] and db.query("SELECT 1 FROM devices WHERE name = %s", (name,), one=True):
        flash(t("Un appareil porte déjà ce nom."), "error")
        return redirect(url_for("web.device_detail", device_id=device_id, _anchor="admin-params"))
    # Nom et ville seulement : les MP3 actifs et les alertes se règlent dans la « Liste des Ezan ».
    city_id = request.form.get("city_id") or None
    db.execute("UPDATE devices SET name = %s, city_id = %s WHERE id = %s", (name, city_id, device_id))
    db.audit("device_settings", device_id=device_id, details={"name": name, "city_id": city_id})
    flash(t("Paramètres enregistrés. La Raspi les appliquera au prochain passage."))
    return redirect(url_for("web.device_detail", device_id=device_id, _anchor="admin-params"))


@bp.post("/devices/<int:device_id>/alerts/<kind>")
@login_required
def device_alert_toggle(device_id, kind):
    """Active / coupe un son sur cette Raspi (interrupteurs de la « Liste des Ezan ») :
    ezan duası, alertes 10 / 45 min, salâ du jeudi soir, du vendredi et des soirs de Kandil."""
    device = auth.device_or_403(device_id)
    labels = {"dua": t("Ezan duası après chaque ezan"),
              "alert10": t("Alerte 10 min avant l'ezan et le lever du soleil"),
              "alert45": t("Alerte 45 min avant l'ezan et le lever du soleil"),
              **{k: t(s["label"]) for k, s in manifest.SALAS.items()}}
    if kind not in labels:
        abort(404)
    enabled = request.form.get("enabled") == "1"
    settings = dict(device["settings"] or {})
    settings[kind] = enabled
    db.execute("UPDATE devices SET settings = %s WHERE id = %s", (db.jsonb(settings), device_id))
    db.audit(f"{kind}_{'on' if enabled else 'off'}", device_id=device_id)
    flash(t("{what} : activé. La Raspi l'appliquera au prochain passage.", what=labels[kind]) if enabled
          else t("{what} : désactivé. La Raspi l'appliquera au prochain passage.", what=labels[kind]))
    return redirect(url_for("web.device_detail", device_id=device_id, _anchor="cat-sala" if kind in manifest.SALAS else f"cat-{kind}"))


@bp.post("/devices/<int:device_id>/files/<int:audio_id>/toggle")
@login_required
def device_file_toggle(device_id, audio_id):
    """Active / désactive un MP3 pour cet appareil (interrupteur de la « Liste des Ezan »).
    Ouvert à tout utilisateur ayant accès à l'appareil (vérifié par device_or_403)."""
    device = auth.device_or_403(device_id)
    files = all_audio()
    f = next((x for x in files if x["id"] == audio_id), None)
    if f is None:
        abort(404)
    enabled = request.form.get("enabled") == "1"
    settings = manifest.set_enabled(device, files, f["category"], audio_id, enabled)
    db.execute("UPDATE devices SET settings = %s WHERE id = %s", (db.jsonb(settings), device_id))
    db.audit("device_file_enabled" if enabled else "device_file_disabled", device_id=device_id,
             details={"audio_id": audio_id, "category": f["category"], "name": f["name"]})
    flash(t("{name} activé : la Raspi l'appliquera au prochain passage.", name=f["name"]) if enabled
          else t("{name} désactivé : la Raspi l'appliquera au prochain passage.", name=f["name"]))
    return redirect(url_for("web.device_detail", device_id=device_id, _anchor=f"cat-{f['category']}"))


@bp.post("/admin/devices/<int:device_id>/users")
@admin_required
def device_users(device_id):
    auth.device_or_403(device_id)
    ids = form_ids("user_ids")
    db.execute("DELETE FROM user_devices WHERE device_id = %s", (device_id,))
    for uid in ids:
        db.execute("INSERT INTO user_devices (user_id, device_id) VALUES (%s, %s) ON CONFLICT DO NOTHING", (uid, device_id))
    db.audit("device_users", device_id=device_id, details={"user_ids": ids})
    flash(t("Accès mis à jour."))
    return redirect(url_for("web.device_detail", device_id=device_id, _anchor="admin-acces"))


@bp.post("/admin/devices/<int:device_id>/token")
@admin_required
def device_token(device_id):
    device = auth.device_or_403(device_id)
    token = new_device_token()
    # Dernier contact et journal en attente sont rangés sous l'ancien jeton (standby.py) : on les enregistre avec le nouveau.
    db.execute(
        """UPDATE devices SET token_hash = %s, revoked = FALSE, last_seen_at = %s, last_report = %s, log_lines = %s WHERE id = %s""",
        (hash_token(token), device["last_seen_at"], db.jsonb(device["last_report"]),
         db.jsonb((device["log_lines"] or [])[-MAX_LOG_LINES:]), device_id),
    )
    db.audit("device_token_regenerated", device_id=device_id)
    return render_template("secret_once.html", kind="device", device_id=device_id, name=device["name"],
                           secret=token, server_url=request.url_root.rstrip("/"))


@bp.post("/admin/devices/<int:device_id>/revoke")
@admin_required
def device_revoke(device_id):
    auth.device_or_403(device_id)
    db.execute("UPDATE devices SET revoked = TRUE WHERE id = %s", (device_id,))
    db.audit("device_revoked", device_id=device_id)
    flash(t("Jeton révoqué : cette Raspi ne peut plus se synchroniser. Régénère un jeton pour le réactiver."))
    return redirect(url_for("web.device_detail", device_id=device_id, _anchor="admin-jeton"))


@bp.post("/admin/devices/<int:device_id>/delete")
@admin_required
def device_delete(device_id):
    device = auth.device_or_403(device_id)
    if request.form.get("confirm_name") != device["name"]:
        flash(t("Tape le nom exact de l'appareil pour confirmer la suppression."), "error")
        return redirect(url_for("web.device_detail", device_id=device_id, _anchor="admin-jeton"))
    db.audit("device_deleted", details={"device_id": device_id, "name": device["name"]})
    db.execute("DELETE FROM devices WHERE id = %s", (device_id,))
    flash(t("Appareil {name} supprimé.", name=device["name"]))
    return redirect(url_for("web.dashboard"))


# --------------------------------------------------------------------------- admin : comptes

@bp.get("/admin/users")
@admin_required
def users():
    rows = db.query("SELECT * FROM users ORDER BY username")
    links = db.query("SELECT ud.user_id, d.name FROM user_devices ud JOIN devices d ON d.id = ud.device_id ORDER BY d.name")
    devices_by_user = {}
    for link in links:
        devices_by_user.setdefault(link["user_id"], []).append(link["name"])
    devices = db.query("SELECT id, name FROM devices ORDER BY name")
    assigned = {}
    for r in db.query("SELECT user_id, device_id FROM user_devices"):
        assigned.setdefault(r["user_id"], set()).add(r["device_id"])
    return render_template("users.html", users=rows, devices_by_user=devices_by_user, devices=devices, assigned=assigned)


@bp.post("/admin/users/new")
@admin_required
def user_new():
    username = request.form.get("username", "").strip().lower()
    role = request.form.get("role", "user")
    if not re.fullmatch(r"[a-z0-9._-]{3,40}", username) or role not in ("admin", "user"):
        flash(t("Identifiant invalide (3 à 40 caractères : lettres, chiffres, . _ -)."), "error")
        return redirect(url_for("web.users"))
    if db.query("SELECT 1 FROM users WHERE username = %s", (username,), one=True):
        flash(t("Cet identifiant existe déjà."), "error")
        return redirect(url_for("web.users"))
    temp = auth.generate_temp_password()
    row = db.query(
        "INSERT INTO users (username, password_hash, role, must_change_password) VALUES (%s, %s, %s, TRUE) RETURNING id",
        (username, auth.hash_password(temp), role),
        one=True,
    )
    for did in form_ids("device_ids"):
        db.execute("INSERT INTO user_devices (user_id, device_id) VALUES (%s, %s) ON CONFLICT DO NOTHING", (row["id"], did))
    db.audit("user_created", details={"user_id": row["id"], "username": username, "role": role})
    return render_template("secret_once.html", kind="user", name=username, secret=temp)


def _target_user(user_id):
    user = db.query("SELECT * FROM users WHERE id = %s", (user_id,), one=True)
    if user is None:
        abort(404)
    return user


@bp.post("/admin/users/<int:user_id>/active")
@admin_required
def user_toggle_active(user_id):
    user = _target_user(user_id)
    activate = request.form.get("active") == "1"
    if not activate:
        if user["id"] == g.user["id"]:
            flash(t("Tu ne peux pas désactiver ton propre compte."), "error")
            return redirect(url_for("web.users"))
        if user["role"] == "admin" and auth.active_admin_count(excluding_user_id=user["id"]) == 0:
            flash(t("Impossible : c'est le dernier administrateur actif."), "error")
            return redirect(url_for("web.users"))
    # La désactivation incrémente session_version : les sessions ouvertes sont coupées immédiatement.
    db.execute("UPDATE users SET active = %s, session_version = session_version + %s WHERE id = %s",
               (activate, 0 if activate else 1, user_id))
    db.audit("user_activated" if activate else "user_deactivated", details={"user_id": user_id, "username": user["username"]})
    return redirect(url_for("web.users"))


@bp.post("/admin/users/<int:user_id>/reset")
@admin_required
def user_reset_password(user_id):
    user = _target_user(user_id)
    temp = auth.generate_temp_password()
    db.execute(
        """UPDATE users SET password_hash = %s, must_change_password = TRUE, failed_logins = 0,
           locked_until = NULL, session_version = session_version + 1 WHERE id = %s""",
        (auth.hash_password(temp), user_id),
    )
    db.audit("user_password_reset", details={"user_id": user_id, "username": user["username"]})
    return render_template("secret_once.html", kind="user", name=user["username"], secret=temp)


@bp.post("/admin/users/<int:user_id>/role")
@admin_required
def user_role(user_id):
    user = _target_user(user_id)
    role = request.form.get("role")
    if role not in ("admin", "user"):
        abort(400)
    if user["role"] == "admin" and role == "user" and auth.active_admin_count(excluding_user_id=user["id"]) == 0:
        flash(t("Impossible : c'est le dernier administrateur actif."), "error")
        return redirect(url_for("web.users"))
    db.execute("UPDATE users SET role = %s, session_version = session_version + 1 WHERE id = %s", (role, user_id))
    db.audit("user_role", details={"user_id": user_id, "username": user["username"], "role": role})
    return redirect(url_for("web.users"))


@bp.post("/admin/users/<int:user_id>/devices")
@admin_required
def user_devices(user_id):
    user = _target_user(user_id)
    ids = form_ids("device_ids")
    db.execute("DELETE FROM user_devices WHERE user_id = %s", (user_id,))
    for did in ids:
        db.execute("INSERT INTO user_devices (user_id, device_id) VALUES (%s, %s) ON CONFLICT DO NOTHING", (user_id, did))
    db.audit("user_devices", details={"user_id": user_id, "username": user["username"], "device_ids": ids})
    flash(t("Appareils de {name} mis à jour.", name=user["username"]))
    return redirect(url_for("web.users"))


# --------------------------------------------------------------------------- admin : bibliothèque MP3

@bp.get("/admin/audio")
@admin_required
def audio():
    files = all_audio()
    # Catégories retirées : affichées seulement s'il leur reste des fichiers, pour pouvoir les supprimer.
    retired = [c for c in manifest.RETIRED_CATEGORIES if any(f["category"] == c for f in files)]
    return render_template("audio.html", files=files, categories=list(manifest.CATEGORIES) + retired,
                           upload_categories=manifest.CATEGORIES, retired=retired,
                           labels={**manifest.CATEGORY_LABELS, **manifest.RETIRED_CATEGORIES}, backend=blob.backend())


@bp.post("/admin/blob-token")
@admin_required
def blob_token():
    """Protocole `handleUpload` de @vercel/blob/client : délivre un jeton d'upload direct."""
    body = request.get_json(silent=True) or {}
    if body.get("type") != "blob.generate-client-token":
        abort(400)
    pathname = (body.get("payload") or {}).get("pathname", "")
    try:
        blob.check_token()
    except blob.BlobConfigError as e:
        return jsonify(error=str(e)), 500
    if AUDIO_PATH_RE.match(pathname):
        token = blob.generate_client_token(pathname, blob.MAX_AUDIO_BYTES, ["audio/mpeg", "audio/mp3"])
    elif AGENT_PATH_RE.match(pathname):
        token = blob.generate_client_token(pathname, blob.MAX_AGENT_BYTES)
    else:
        abort(400, t("chemin refusé"))
    return jsonify(type="blob.generate-client-token", clientToken=token)


def _valid_blob_url(url):
    if blob.backend() == "local":
        return url.startswith(request.url_root.rstrip("/") + "/local-blob/")
    return re.match(r"^https://[a-z0-9]+\.public\.blob\.vercel-storage\.com/", url or "") is not None


def _register_audio(category, name, url, pathname, sha256, size):
    """Ajoute un MP3 ; si le nom existe déjà dans la catégorie, il remplace l'ancien."""
    old = db.query("SELECT * FROM audio_files WHERE category = %s AND name = %s AND NOT deleted",
                   (category, name), one=True)
    if old:
        db.execute("UPDATE audio_files SET deleted = TRUE WHERE id = %s", (old["id"],))
    row = db.query(
        """INSERT INTO audio_files (category, name, url, pathname, sha256, size, created_by)
           VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING id""",
        (category, name, url, pathname, sha256, size, g.user["id"]),
        one=True,
    )
    if old:
        # Les appareils qui avaient choisi l'ancien fichier pointent vers le nouveau.
        for d in db.query("SELECT id, settings FROM devices"):
            settings = d["settings"] or {}
            changed = False
            for key in ("playlists", "disabled"):
                ids = (settings.get(key) or {}).get(category)
                if ids and old["id"] in ids:
                    settings[key][category] = [row["id"] if i == old["id"] else i for i in ids]
                    changed = True
            if changed:
                db.execute("UPDATE devices SET settings = %s WHERE id = %s", (db.jsonb(settings), d["id"]))
        # Les créneaux du calendrier qui avaient choisi l'ancien fichier gardent leur choix.
        column = "sala_id" if category == "sala" else "audio_id"
        db.execute(f"UPDATE device_schedule SET {column} = %s WHERE {column} = %s", (row["id"], old["id"]))
        try:
            blob.delete([old["url"]])
        except Exception:  # noqa: BLE001 - suppression best effort
            pass
    db.audit("audio_added", details={"id": row["id"], "category": category, "name": name, "sha256": sha256,
                                     "replaced": old["id"] if old else None})
    return row["id"]


@bp.post("/admin/audio/register")
@admin_required
def audio_register():
    data = request.get_json(silent=True) or {}
    category = data.get("category")
    name = blob.safe_name(data.get("name"))
    sha256 = str(data.get("sha256", "")).lower()
    pathname = data.get("pathname", "")
    url = data.get("url", "")
    try:
        size = int(data.get("size"))
    except (TypeError, ValueError):
        size = -1
    if (category not in manifest.CATEGORIES or not name.lower().endswith(".mp3") or not SHA256_RE.match(sha256)
            or size <= 0 or not pathname.startswith(f"audio/{category}/") or not _valid_blob_url(url)):
        return jsonify(ok=False, error=t("données invalides")), 400
    fid = _register_audio(category, name, url, pathname, sha256, size)
    return jsonify(ok=True, id=fid)


@bp.post("/admin/audio/upload-local")
@admin_required
def audio_upload_local():
    """Développement uniquement (pas de BLOB_READ_WRITE_TOKEN)."""
    if blob.backend() != "local":
        abort(404)
    category = request.form.get("category")
    f = request.files.get("file")
    name = blob.safe_name(f.filename if f else "")
    if category not in manifest.CATEGORIES or not f or not name.lower().endswith(".mp3"):
        flash(t("Fichier ou catégorie invalide."), "error")
        return redirect(url_for("web.audio"))
    pathname, sha256, size = blob.save_local(f"audio/{category}/{name}", f.stream)
    _register_audio(category, name, url_for("web.local_blob", path=pathname, _external=True), pathname, sha256, size)
    flash(t("{name} ajouté.", name=name))
    return redirect(url_for("web.audio", _anchor=f"mp3-{category}"))


@bp.post("/admin/audio/<int:audio_id>/delete")
@admin_required
def audio_delete(audio_id):
    f = db.query("SELECT * FROM audio_files WHERE id = %s AND NOT deleted", (audio_id,), one=True)
    if f is None:
        abort(404)
    db.execute("UPDATE audio_files SET deleted = TRUE WHERE id = %s", (audio_id,))
    db.audit("audio_deleted", details={"id": audio_id, "category": f["category"], "name": f["name"]})
    try:
        blob.delete([f["url"]])
    except Exception:  # noqa: BLE001
        flash(t("Supprimé de la bibliothèque, mais la suppression du fichier dans Blob a échoué."), "error")
    flash(t("{name} supprimé : les Raspis l'effaceront au prochain passage.", name=f["name"]))
    return redirect(url_for("web.audio"))


@bp.get("/local-blob/<path:path>")
def local_blob(path):
    if blob.backend() != "local":
        abort(404)
    return send_from_directory(blob.LOCAL_DIR, path)


# --------------------------------------------------------------------------- admin : villes / horaires

@bp.get("/admin/cities")
@admin_required
def cities():
    rows = db.query(
        """SELECT c.*, (SELECT max(day) FROM prayer_times p WHERE p.city_id = c.id) AS last_day,
                  (SELECT count(*) FROM devices d WHERE d.city_id = c.id) AS devices
           FROM cities c ORDER BY name""")
    weeks = {c["id"]: week_times(c["id"]) for c in rows}
    # Champs optionnels réellement reçus de Diyanet (dernière récupération) : pour vérifier qu'ils sont remplis.
    fields = {}
    for c in rows:
        entries = (c["last_raw"] or {}).get("data") if isinstance(c["last_raw"], dict) else None
        parsed = diyanet.parse_weekly(entries) if entries else {}
        first = next(iter(parsed.values()), {})
        fields[c["id"]] = None if not entries else [
            (label, first.get(key), sum(1 for t in parsed.values() if t.get(key)), len(parsed))
            for key, label in (("qibla", "Kıble"), ("hijri", "Date hégirienne"), ("hijri_short", "Hégirien (court)"))
        ]
    bearings = {c["id"]: geo.qibla_bearing(c["lat"], c["lon"]) for c in rows if c["lat"] is not None}
    return render_template("cities.html", cities=rows, weeks=weeks, fields=fields, bearings=bearings)


@bp.post("/admin/cities/new")
@admin_required
def city_new():
    name = request.form.get("name", "").strip().lower()
    try:
        diyanet_id = int(request.form.get("diyanet_id", ""))
    except ValueError:
        diyanet_id = None
    if not name or not diyanet_id:
        flash(t("Nom et identifiant Diyanet obligatoires."), "error")
    elif db.query("SELECT 1 FROM cities WHERE name = %s", (name,), one=True):
        flash(t("Cette ville existe déjà."), "error")
    else:
        row = db.query("INSERT INTO cities (name, diyanet_id) VALUES (%s, %s) RETURNING id", (name, diyanet_id), one=True)
        db.audit("city_added", details={"name": name, "diyanet_id": diyanet_id})
        try:
            lat, lon, label = geo.geocode(name)
            official = geo.official_name(name, geo.name_from_label(label))
            db.execute("UPDATE cities SET lat = %s, lon = %s, geo_label = %s, display_name = %s WHERE id = %s",
                       (lat, lon, label, official, row["id"]))
            where = t("Localisée : {place}.", place=label)
        except geo.GeoError:
            where = t("Coordonnées introuvables : saisis-les sur la ville pour la Kıble.")
        shown = city_label(db.query("SELECT name, display_name FROM cities WHERE id = %s", (row["id"],), one=True))
        flash(f'{t("{name} ajoutée.", name=shown)} {where} {t("Clique sur « Mettre à jour maintenant » pour récupérer ses horaires.")}')
    return redirect(url_for("web.cities"))


@bp.post("/admin/cities/<int:city_id>/coords")
@admin_required
def city_coords(city_id):
    """Coordonnées d'une ville : saisies à la main, ou retrouvées automatiquement (« Localiser »)."""
    city = db.query("SELECT * FROM cities WHERE id = %s", (city_id,), one=True)
    if city is None:
        abort(404)
    back = redirect(url_for("web.cities", _anchor=f"city-{city_id}"))
    if request.form.get("action") == "auto":
        try:
            lat, lon, label = geo.geocode(request.form.get("query") or city["name"])
        except geo.GeoError as e:
            flash(f"{city_label(city)} : {e}", "error")
            return back
        official = geo.official_name(city["name"], geo.name_from_label(label))
        if official and not city["display_name"]:
            db.execute("UPDATE cities SET display_name = %s WHERE id = %s", (official, city_id))
            city = {**city, "display_name": official}
    else:
        try:
            lat = float(request.form.get("lat", "").replace(",", "."))
            lon = float(request.form.get("lon", "").replace(",", "."))
        except ValueError:
            flash(t("Latitude et longitude invalides (ex. 48.0703 et 1.3378)."), "error")
            return back
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            flash(t("Latitude entre -90 et 90, longitude entre -180 et 180."), "error")
            return back
        label = "saisie manuelle"
    db.execute("UPDATE cities SET lat = %s, lon = %s, geo_label = %s WHERE id = %s", (lat, lon, label, city_id))
    db.audit("city_coords", details={"city_id": city_id, "lat": lat, "lon": lon, "label": label})
    flash(t("{name} : coordonnées enregistrées ({coords}) — {place}.", name=city_label(city), coords=f"{lat:.4f}, {lon:.4f}", place=known(label)))
    return back


@bp.post("/admin/cities/<int:city_id>/name")
@admin_required
def city_rename(city_id):
    """Nom affiché d'une ville, avec ses accents (« Châteaudun »). Vide : le nom saisi, avec majuscules."""
    city = db.query("SELECT * FROM cities WHERE id = %s", (city_id,), one=True)
    if city is None:
        abort(404)
    shown = " ".join(request.form.get("display_name", "").split())[:80] or None
    db.execute("UPDATE cities SET display_name = %s WHERE id = %s", (shown, city_id))
    db.audit("city_renamed", details={"city_id": city_id, "display_name": shown})
    flash(t("Nom affiché : {name}.", name=city_label({**city, "display_name": shown})))
    return redirect(url_for("web.cities", _anchor=f"city-{city_id}"))


@bp.post("/admin/cities/<int:city_id>/delete")
@admin_required
def city_delete(city_id):
    if db.query("SELECT 1 FROM devices WHERE city_id = %s", (city_id,), one=True):
        flash(t("Des appareils utilisent encore cette ville."), "error")
    else:
        db.execute("DELETE FROM cities WHERE id = %s", (city_id,))
        db.audit("city_deleted", details={"city_id": city_id})
    return redirect(url_for("web.cities"))


@bp.post("/admin/cities/refresh")
@admin_required
def cities_refresh():
    report = diyanet.refresh_all()
    db.audit("prayer_times_refresh", details=report)
    for city, status in report.items():
        flash(f"{city} : {known(status)}", "error" if status.startswith("échec") else "info")
    if not report:
        flash(t("Aucune ville configurée."), "error")
    return redirect(url_for("web.cities"))


# --------------------------------------------------------------------------- admin : agent Raspi

@bp.get("/admin/agent")
@admin_required
def agent():
    release = db.query("SELECT * FROM agent_release WHERE id = 1", one=True)
    devices = auth.accessible_devices()
    try:
        latest, latest_error = github.latest_agent(), None
    except github.GitHubError as e:
        latest, latest_error = None, str(e)
    return render_template("agent.html", release=release, devices=devices, backend=blob.backend(),
                           latest=latest, latest_error=latest_error, repo=github.REPO, branch=github.BRANCH)


@bp.post("/admin/agent/publish-github")
@admin_required
def agent_publish_github():
    try:
        latest = github.latest_agent()
    except github.GitHubError as e:
        flash(str(e), "error")
        return redirect(url_for("web.agent"))
    if request.form.get("commit") and request.form["commit"] != latest["commit"]:
        flash(t("La branche a changé depuis l'affichage de la page : vérifie la version et republie."), "error")
        return redirect(url_for("web.agent"))
    _set_agent_release(latest["version"], latest["url"], latest["sha256"],
                       extra={"source": "github", "commit": latest["commit"], "message": latest["commit_message"]})
    flash(t("Agent {version} (commit {commit}) publié : les Raspis se mettront à jour au prochain passage.", version=latest["version"], commit=latest["commit"][:7]))
    return redirect(url_for("web.agent"))


def _set_agent_release(version, url, sha256, extra=None):
    db.execute(
        """INSERT INTO agent_release (id, version, url, sha256, created_by) VALUES (1, %s, %s, %s, %s)
           ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, url = EXCLUDED.url,
             sha256 = EXCLUDED.sha256, created_by = EXCLUDED.created_by, created_at = now()""",
        (version, url, sha256, g.user["id"]),
    )
    db.audit("agent_release", details={"version": version, "sha256": sha256, "url": url, **(extra or {})})


@bp.post("/admin/agent/register")
@admin_required
def agent_register():
    data = request.get_json(silent=True) or {}
    version = str(data.get("version", "")).strip()
    sha256 = str(data.get("sha256", "")).lower()
    if (not re.fullmatch(r"[0-9A-Za-z._-]{1,30}", version) or not SHA256_RE.match(sha256)
            or not AGENT_PATH_RE.match(data.get("pathname", "")) or not _valid_blob_url(data.get("url", ""))):
        return jsonify(ok=False, error=t("données invalides")), 400
    _set_agent_release(version, data["url"], sha256)
    return jsonify(ok=True)


@bp.post("/admin/agent/upload-local")
@admin_required
def agent_upload_local():
    if blob.backend() != "local":
        abort(404)
    version = request.form.get("version", "").strip()
    f = request.files.get("file")
    if not f or not re.fullmatch(r"[0-9A-Za-z._-]{1,30}", version):
        flash(t("Version ou fichier invalide."), "error")
        return redirect(url_for("web.agent"))
    pathname, sha256, _ = blob.save_local(f"agent/namaz-vakti-{version}.py", f.stream)
    _set_agent_release(version, url_for("web.local_blob", path=pathname, _external=True), sha256)
    flash(t("Agent {version} publié.", version=version))
    return redirect(url_for("web.agent"))


@bp.post("/admin/agent/clear")
@admin_required
def agent_clear():
    db.execute("DELETE FROM agent_release WHERE id = 1")
    db.audit("agent_release_cleared")
    flash(t("Plus aucune mise à jour d'agent n'est proposée aux Raspis."))
    return redirect(url_for("web.agent"))


# --------------------------------------------------------------------------- admin : journal

@bp.get("/admin/audit")
@admin_required
def audit_log():
    rows = db.query(
        """SELECT a.*, d.name AS device_name FROM audit_log a LEFT JOIN devices d ON d.id = a.device_id
           ORDER BY a.at DESC LIMIT 300""")
    return render_template("audit.html", rows=rows)
