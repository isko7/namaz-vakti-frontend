"""Langues de l'interface : français (par défaut), turc, anglais, espagnol, allemand, arabe.

Le texte français écrit dans le code sert de clé : `t("Horaires")` renvoie « Horaires » en français et la
traduction dans les autres langues. Un texte absent de `translations.py` s'affiche donc simplement en français.

  - gabarits et Python : `t("Bonjour {name}", name=…)` ; `th(…)` si le texte contient du HTML ;
  - navigateur : `t("…", {name: …})`, défini dans base.html avec les textes de `JS_MESSAGES` ;
  - textes français déjà enregistrés (messages de la Raspi, état des récupérations) : filtre `known` ;
  - noms des jours saints (« Ramazan, 12e jour ») : filtre `evname`.

La langue est choisie par appareil, dans le cookie « lang ». Contrôle des traductions manquantes :
`python -m namaz.i18n`.
"""
import re

from flask import g, has_request_context, request
from markupsafe import Markup

from .translations import JS_MESSAGES, MESSAGES, STORED

LANGUAGES = {"fr": "Français", "tr": "Türkçe", "en": "English", "es": "Español", "de": "Deutsch", "ar": "العربية"}
DEFAULT = "fr"
COLUMNS = ("tr", "en", "es", "de", "ar")   # ordre des traductions dans translations.py
RTL = ("ar",)
COOKIE = "lang"
COOKIE_MAX_AGE = 365 * 86400


def load_language():
    """Langue de la requête en cours, d'après le cookie."""
    code = request.cookies.get(COOKIE, "")
    g.lang = code if code in LANGUAGES else DEFAULT


def current():
    return g.get("lang", DEFAULT) if has_request_context() else DEFAULT


def _translate(msg, ctx=None):
    lang = current()
    if lang == DEFAULT:
        return msg
    key = f"{ctx}|{msg}" if ctx else msg
    row = MESSAGES.get(key) or JS_MESSAGES.get(key)
    return row[COLUMNS.index(lang)] if row else msg


def isolate(value):
    """En arabe, un nom en lettres latines (« 01_Ezan.mp3 ») garde son sens de lecture au milieu d'une phrase."""
    if direction() == "rtl" and isinstance(value, str) and not isinstance(value, Markup) and re.search("[A-Za-z]", value):
        return f"\u2068{value}\u2069"
    return value


def t(msg, ctx=None, **values):
    """Texte traduit. `ctx` distingue deux sens d'un même mot français (« Connexion » : réseau ou identification)."""
    text = _translate(msg, ctx)
    return text.format(**{k: isolate(v) for k, v in values.items()}) if values else text


def th(msg, ctx=None, **values):
    """Comme t(), pour un texte qui contient du HTML ; les valeurs insérées sont échappées."""
    text = Markup(_translate(msg, ctx))
    return text.format(**{k: isolate(v) for k, v in values.items()}) if values else text


def translate_to(lang, msg):
    """Texte dans une langue précise, quelle que soit celle de la requête."""
    row = MESSAGES.get(msg) or JS_MESSAGES.get(msg)
    return row[COLUMNS.index(lang)] if row and lang in COLUMNS else msg


def _regex(msg):
    parts = re.split(r"\{(\w+)\}", msg)
    return re.compile("^" + "".join(re.escape(p) if i % 2 == 0 else f"(?P<{p}>.+?)" for i, p in enumerate(parts)) + "$", re.S)


_STORED = [(_regex(m), m) for m in STORED]
_STAMP = re.compile(r"^(\d\d/\d\d \d\d:\d\d )?(.*)$", re.S)


def known(text):
    """Traduit un texte français enregistré (erreur de la Raspi, état d'une récupération…) s'il est reconnu."""
    if not text or current() == DEFAULT:
        return text
    stamp, body = _STAMP.match(str(text)).groups()
    for rx, msg in _STORED:
        m = rx.match(body)
        if m:
            return (stamp or "") + t(msg, **{k: known(v) for k, v in m.groupdict().items()})
    return text


def event_name(name):
    """« Ramazan Bayramı (1. gün) » → traduction, le nombre étant remis à sa place."""
    m = re.search(r"\d+", name or "")
    return t(name.replace(m[0], "{n}", 1), n=m[0]) if m else t(name or "")


def js_catalog():
    """Textes du navigateur dans la langue en cours (vide en français : le code contient déjà le texte)."""
    lang = current()
    if lang == DEFAULT:
        return {}
    i = COLUMNS.index(lang)
    return {msg: row[i] for msg, row in JS_MESSAGES.items()}


def direction():
    return "rtl" if current() in RTL else "ltr"


def init_app(app):
    app.jinja_env.globals.update(t=t, th=th, languages=LANGUAGES, lang_code=current, lang_dir=direction, js_catalog=js_catalog)
    app.add_template_filter(known, "known")
    app.add_template_filter(event_name, "evname")
    app.add_template_filter(isolate, "isolate")


# --------------------------------------------------------------------------- contrôle (développement)

def _check():
    """Compare les textes du code et les traductions : manquantes, inutilisées, valeurs {…} différentes."""
    from pathlib import Path

    from . import geo, hijri, manifest, web
    root = Path(__file__).resolve().parent.parent
    call = re.compile(r"""(?<![\w.])(t|th|tc)\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')(?:\s*,\s*("[a-z]+"|'[a-z]+'))?""")

    def used(sources):
        """Textes passés à t(), th() ou tc() : {clé: fichier}."""
        out = {}
        for name, src in sources.items():
            for fn, raw, second in call.findall(src):
                if fn == "tc":          # JS : tc("contexte", "texte") — le texte est le 2e argument, lu plus bas
                    continue
                msg = re.sub(r"\\(.)", r"\1", raw[1:-1])
                out.setdefault(f"{second[1:-1]}|{msg}" if second else msg, name)
            for ctx, msg in re.findall(r'(?<![\w.])tc\("(\w+)", "([^"]+)"\)', src):
                out.setdefault(f"{ctx}|{msg}", name)
        return out

    # Dans un gabarit, t(…) est du Python ({{ … }}) ou du JavaScript (dans un <script>, hors {{ … }}).
    pages, inline = {}, {}
    for path in root.glob("templates/*.html"):
        src = re.sub(r"\{#.*?#\}", "", path.read_text(encoding="utf-8"), flags=re.S)
        scripts = "\n".join(re.findall(r"<script(?![^>]*json)[^>]*>(.*?)</script>", src, re.S))
        inline[path.name] = re.sub(r"\{\{.*?\}\}|\{%.*?%\}", "", scripts, flags=re.S)
        pages[path.name] = re.sub(r"(<script(?![^>]*json)[^>]*>)(.*?)</script>",
                                  lambda m: " ".join(re.findall(r"\{\{.*?\}\}|\{%.*?%\}", m[2], re.S)), src, flags=re.S)
    code = {p.name: p.read_text(encoding="utf-8") for p in (*root.glob("namaz/*.py"), root / "app.py")
            if p.name not in ("i18n.py", "translations.py")}
    py = used({**pages, **code})
    js = used({**inline, **{p.name: p.read_text(encoding="utf-8") for p in root.glob("public/static/*.js")}})
    # Textes choisis à l'exécution (listes et tables du code).
    names = [*hijri.MONTHS, *hijri.KANDILS.values(), "Regaip Kandili", "Début du Ramazan", "Ramazan Bayramı", "Kurban Bayramı", "Kurban Bayramı Arifesi", "Ramazan Bayramı Arifesi",
             "Aşure Günü", "Ramazan, {n}e jour", "Ramazan Bayramı ({n}. gün)", "Kurban Bayramı ({n}. gün)", "Hicrî Yılbaşı {n}"]
    tables = [*web.WEEKDAYS, *web.PRAYER_NAMES.values(), "Güneş", *web.COMMAND_LABELS.values(), *web.EVENT_KINDS.values(),
              *manifest.CATEGORY_LABELS.values(), *manifest.RETIRED_CATEGORIES.values(), *geo.CARDINALS, *names,
              *(s[k] for s in manifest.SALAS.values() for k in ("label", "when"))]
    from app import OFFLINE_TEXTS
    tables += [*OFFLINE_TEXTS.values(), *(web.power_state(v)["text"] for v in (0, 1, 0x10000, 2)), "Kıble", "Date hégirienne", "Hégirien (court)", "Imsak", "o", "Ko", "Mo", "Go"]
    for msg in [*tables, *STORED]:
        py.setdefault(msg, "(table)")
    for msg in [*names, *web.WEEKDAYS, *web.PRAYER_NAMES.values(), "Güneş", *geo.CARDINALS]:
        js.setdefault(msg, "(table)")

    problems = 0
    for title, wanted, have in (("serveur", py, {**JS_MESSAGES, **MESSAGES}), ("navigateur", js, JS_MESSAGES)):
        for msg in sorted(m for m in wanted if m not in have):
            problems += 1
            print(f"MANQUE ({title}, {wanted[msg]}) : {msg!r}")
    for msg in sorted(m for m in {**MESSAGES, **JS_MESSAGES} if m not in py and m not in js):
        print(f"inutilisé : {msg!r}")
    for msg, row in {**MESSAGES, **JS_MESSAGES}.items():
        want = sorted(re.findall(r"\{\w+\}", msg))
        if len(row) != len(COLUMNS):
            problems += 1
            print(f"{len(row)} traductions au lieu de {len(COLUMNS)} : {msg!r}")
        for code, text in zip(COLUMNS, row):
            if sorted(re.findall(r"\{\w+\}", text)) != want or not text.strip():
                problems += 1
                print(f"valeurs différentes ({code}) : {msg!r} → {text!r}")
            if sorted(re.findall(r"</?\w+", text)) != sorted(re.findall(r"</?\w+", msg)):
                problems += 1
                print(f"balises différentes ({code}) : {msg!r} → {text!r}")
    print(f"{len(MESSAGES)} textes serveur, {len(JS_MESSAGES)} textes navigateur, {problems} problème(s)")
    return problems


if __name__ == "__main__":
    raise SystemExit(1 if _check() else 0)
