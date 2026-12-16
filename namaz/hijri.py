"""Calendrier hégirien (données Diyanet) : jours saints, Kandil, Bayram, Ramazan.

Les dates hégiriennes viennent du JSON Diyanet (champ hijriDateShort, ex. « 26.6.1448 »), mémorisé avec les
horaires de chaque jour. Les règles suivent le calendrier officiel turc (Diyanet) :
  - un Kandil est une nuit : on le signale le soir du jour qui la précède ;
  - Regaip Kandili : nuit du premier vendredi de Recep (donc le jeudi soir) ;
  - Miraç : 26→27 Recep ; Berat : 14→15 Şaban ; Kadir Gecesi : 26→27 Ramazan ; Mevlid : 11→12 Rebiülevvel.
"""
import re
from datetime import date, timedelta

MONTHS = ("Muharrem", "Safer", "Rebiülevvel", "Rebiülahir", "Cemaziyelevvel", "Cemaziyelahir",
          "Recep", "Şaban", "Ramazan", "Şevval", "Zilkade", "Zilhicce")

# Nuits saintes (mois, jour du soir où commence la nuit) → nom
KANDILS = {(3, 11): "Mevlid Kandili", (7, 26): "Miraç Kandili", (8, 14): "Berat Kandili", (9, 26): "Kadir Gecesi"}


def parse_short(value):
    """« 26.6.1448 » (ou « 1448-06-26 ») → (année, mois, jour), sinon None."""
    if not value:
        return None
    nums = [int(n) for n in re.findall(r"\d+", str(value))]
    if len(nums) < 3:
        return None
    a, b, c = nums[:3]
    y, m, d = (a, b, c) if a > 31 else (c, b, a)
    if not (1 <= m <= 12 and 1 <= d <= 30 and y > 1300):
        return None
    return y, m, d


def long_label(hijri, fallback=None):
    """(1448, 6, 26) → « 26 Cemaziyelahir 1448 »."""
    if fallback:
        return fallback
    if not hijri:
        return None
    y, m, d = hijri
    return f"{d} {MONTHS[m - 1]} {y}"


def _next_hijri(hijri, following):
    """Date hégirienne du lendemain : celle connue, sinon +1 jour si le mois ne peut pas être fini."""
    if following:
        return following
    if hijri and hijri[2] < 29:
        return hijri[0], hijri[1], hijri[2] + 1
    return None


def events_for(days):
    """days : [{"date": date, "hijri": (y, m, d) | None}, …] dans l'ordre, consécutifs.

    Retourne {date: [{"type": …, "name": …}, …]} :
      kandil (le soir même), bayram, arife, ramazan (jour de jeûne), yilbasi, asure.
    """
    out = {}
    for i, day in enumerate(days):
        h = day.get("hijri")
        if not h:
            continue
        nxt = days[i + 1].get("hijri") if i + 1 < len(days) and days[i + 1]["date"] == day["date"] + timedelta(days=1) else None
        nxt = _next_hijri(h, nxt)
        ev = []
        y, m, d = h
        if (m, d) in KANDILS:
            ev.append({"type": "kandil", "name": KANDILS[(m, d)]})
        # Regaip : jeudi soir, veille du premier vendredi de Recep.
        if day["date"].weekday() == 3 and nxt and nxt[1] == 7 and nxt[2] <= 7:
            ev.append({"type": "kandil", "name": "Regaip Kandili"})
        if m == 9:
            ev.append({"type": "ramazan", "name": f"Ramazan, {d}e jour", "day": d})
        if m == 10 and d <= 3:
            ev.append({"type": "bayram", "name": f"Ramazan Bayramı ({d}. gün)"})
        if m == 12 and 10 <= d <= 13:
            ev.append({"type": "bayram", "name": f"Kurban Bayramı ({d - 9}. gün)"})
        if m == 12 and d == 9:
            ev.append({"type": "arife", "name": "Kurban Bayramı Arifesi"})
        if m == 9 and nxt and nxt[1] == 10 and nxt[2] == 1:
            ev.append({"type": "arife", "name": "Ramazan Bayramı Arifesi"})
        if m == 1 and d == 1:
            ev.append({"type": "yilbasi", "name": f"Hicrî Yılbaşı {y}"})
        if m == 1 and d == 10:
            ev.append({"type": "asure", "name": "Aşure Günü"})
        if ev:
            out[day["date"]] = ev
    return out


def is_kandil_eve(events):
    return any(e["type"] == "kandil" for e in events or [])


def is_ramazan(events):
    return any(e["type"] == "ramazan" for e in events or [])


def day_info(day, times):
    """Infos hégiriennes d'un jour à partir de ce qu'on a mémorisé de Diyanet."""
    h = parse_short(times.get("hijri_short"))
    return {"date": day, "hijri": h, "hijri_long": long_label(h, times.get("hijri")), "qibla": times.get("qibla")}


__all__ = ["MONTHS", "parse_short", "long_label", "events_for", "is_kandil_eve", "is_ramazan", "day_info", "date"]
