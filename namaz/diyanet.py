"""Récupération des horaires de prière depuis l'API Diyanet (awqatsalah), remplace le script PHP d'OVH."""
import os
import re
from datetime import datetime, timezone

import requests

from . import db

API_BASE = os.environ.get("DIYANET_API_BASE", "https://awqatsalah.diyanet.gov.tr")
AUTH_PATH = os.environ.get("DIYANET_AUTH_PATH", "/Auth/Login")
TIME_KEYS = ("fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha")


class DiyanetError(Exception):
    pass


def authenticate():
    email = os.environ.get("DIYANET_EMAIL")
    password = os.environ.get("DIYANET_PASSWORD")
    if not email or not password:
        raise DiyanetError("DIYANET_EMAIL / DIYANET_PASSWORD non configurés")
    resp = requests.post(
        API_BASE + AUTH_PATH,
        json={"email": email, "password": password},
        headers={"accept": "application/json"},
        timeout=20,
    )
    if not resp.ok:
        raise DiyanetError(f"authentification refusée (HTTP {resp.status_code})")
    data = resp.json().get("data") or {}
    token = data.get("accessToken")
    if not token:
        raise DiyanetError("pas d'accessToken dans la réponse d'authentification")
    return token


# Champs optionnels conservés en plus des six horaires (affichage : date hégirienne, Kıble, Kandil…).
EXTRA_KEYS = {
    "hijri": ("hijriDateLong",),
    "hijri_short": ("hijriDateShort", "hijriDateShortIso8601"),
    "qibla": ("qiblaTime",),
    "astro_sunrise": ("astronomicalSunrise",),
    "astro_sunset": ("astronomicalSunset",),
}


def parse_weekly(entries):
    """[{gregorianDateShort: '11.12.2026', fajr: '06:45', ...}] -> {date: {fajr: .., hijri: .., qibla: ..}}"""
    out = {}
    for entry in entries or []:
        try:
            day = datetime.strptime(entry["gregorianDateShort"], "%d.%m.%Y").date()
            times = {k: entry[k][:5] for k in TIME_KEYS}
        except (KeyError, ValueError, TypeError):
            continue
        for key, sources in EXTRA_KEYS.items():
            value = next((entry.get(src) for src in sources if entry.get(src)), None)
            value = value.strip() if isinstance(value, str) else None
            if not value:
                continue
            if key in ("qibla", "astro_sunrise", "astro_sunset"):
                # Une vraie heure seulement (« 12:31 ») : ni vide, ni « 00:00 », ni texte.
                if not re.fullmatch(r"\d{2}:\d{2}", value[:5]) or value[:5] == "00:00":
                    continue
                value = value[:5]
            elif key == "hijri_short" and not re.search(r"\d+\D\d+\D\d+", value):
                continue
            times[key] = value
        out[day] = times
    return out


def fetch_city(token, city):
    resp = requests.get(
        f"{API_BASE}/api/PrayerTime/Weekly/{city['diyanet_id']}",
        headers={"accept": "application/json", "Authorization": f"Bearer {token}"},
        timeout=20,
    )
    if not resp.ok:
        raise DiyanetError(f"HTTP {resp.status_code}")
    payload = resp.json()
    # On garde la réponse brute (même inexploitable) pour pouvoir la consulter dans l'interface.
    db.execute("UPDATE cities SET last_raw = %s, last_raw_at = now() WHERE id = %s",
               (db.jsonb(payload), city["id"]))
    days = parse_weekly(payload.get("data") if isinstance(payload, dict) else None)
    if not days:
        raise DiyanetError("réponse sans horaires exploitables")
    for day, times in days.items():
        db.execute(
            """INSERT INTO prayer_times (city_id, day, times) VALUES (%s, %s, %s)
               ON CONFLICT (city_id, day) DO UPDATE SET times = EXCLUDED.times""",
            (city["id"], day, db.jsonb(times)),
        )
    return len(days)


def city_label(city):
    """Nom affiché d'une ville : nom officiel s'il est connu (« Châteaudun »), sinon le nom saisi avec majuscules."""
    if not city:
        return ""
    name = city.get("display_name")
    if name:
        return name
    return re.sub(r"(^|[\s\-'’])(\w)", lambda m: m.group(1) + m.group(2).upper(), str(city.get("name") or ""))


def refresh_all(city_ids=None):
    """Met à jour les villes (toutes, ou celles demandées). Retourne un rapport par ville."""
    cities = db.query("SELECT * FROM cities ORDER BY name")
    if city_ids is not None:
        cities = [c for c in cities if c["id"] in city_ids]
    report = {}
    if not cities:
        return report
    try:
        token = authenticate()
    except (DiyanetError, requests.RequestException) as e:
        for c in cities:
            report[city_label(c)] = f"échec : {e}"
        return report
    for city in cities:
        try:
            n = fetch_city(token, city)
            status = f"ok ({n} jours)"
        except (DiyanetError, requests.RequestException, ValueError) as e:
            status = f"échec : {e}"
        db.execute(
            "UPDATE cities SET last_fetch_at = %s, last_fetch_status = %s WHERE id = %s",
            (datetime.now(timezone.utc), status, city["id"]),
        )
        db.commit()
        report[city_label(city)] = status
    # Coordonnées manquantes (Kıble) ou nom officiel inconnu (accents) : géolocalisation automatique,
    # sans bloquer les horaires. Des coordonnées saisies à la main ne sont jamais remplacées.
    for city in cities:
        if city.get("lat") is None or not city.get("display_name"):
            try:
                from . import geo
                lat, lon, label = geo.geocode(city["name"])
                if city.get("lat") is None:
                    db.execute("UPDATE cities SET lat = %s, lon = %s, geo_label = %s WHERE id = %s", (lat, lon, label, city["id"]))
                official = geo.official_name(city["name"], geo.name_from_label(label))
                if official:
                    db.execute("UPDATE cities SET display_name = COALESCE(display_name, %s) WHERE id = %s", (official, city["id"]))
                db.commit()
            except Exception:  # noqa: BLE001 - best effort, l'admin peut saisir les coordonnées à la main
                pass
    # On garde un mois d'historique, pas plus.
    db.execute("DELETE FROM prayer_times WHERE day < current_date - 30")
    return report
