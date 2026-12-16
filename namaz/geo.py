"""Coordonnées des villes (pour la Kıble) : géocodage automatique via Open-Meteo (gratuit, sans clé)."""
import requests

GEOCODER = "https://geocoding-api.open-meteo.com/v1/search"


class GeoError(Exception):
    pass


def geocode(name, country_code="FR"):
    """Nom de ville → (latitude, longitude, libellé lisible). Préfère les résultats du pays donné."""
    try:
        resp = requests.get(GEOCODER, params={"name": name, "count": 10, "language": "fr", "format": "json"}, timeout=10)
        resp.raise_for_status()
        results = resp.json().get("results") or []
    except (requests.RequestException, ValueError) as e:
        raise GeoError("service de localisation injoignable pour le moment : saisis la latitude et la longitude à la main") from e
    if not results:
        raise GeoError(f"aucune ville trouvée pour « {name} »")
    best = next((r for r in results if r.get("country_code") == country_code), results[0])
    label = ", ".join(x for x in (best.get("name"), best.get("admin2") or best.get("admin1"), best.get("country")) if x)
    return float(best["latitude"]), float(best["longitude"]), label


KAABA = (21.4225, 39.8262)
CARDINALS = ("nord", "nord-nord-est", "nord-est", "est-nord-est", "est", "est-sud-est", "sud-est", "sud-sud-est",
             "sud", "sud-sud-ouest", "sud-ouest", "ouest-sud-ouest", "ouest", "ouest-nord-ouest", "nord-ouest", "nord-nord-ouest")


def qibla_bearing(lat, lon):
    """Cap vers La Mecque, en degrés depuis le nord (sens horaire), et son nom (« est-sud-est »)."""
    import math
    p1, p2, dl = math.radians(lat), math.radians(KAABA[0]), math.radians(KAABA[1] - lon)
    deg = (math.degrees(math.atan2(math.sin(dl) * math.cos(p2),
                                   math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl))) + 360) % 360
    return deg, CARDINALS[round(deg / 22.5) % 16]
