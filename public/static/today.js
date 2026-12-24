// Page appareil : tout ce qui vit en temps réel (heure de Paris).
//   - en-tête « ciel » : dégradé selon la hauteur du soleil, étoiles la nuit, arc du soleil entre les horaires,
//     soleil ou lune qui avance, petite mosquée sur l'horizon ;
//   - tuiles : heure actuelle et compte à rebours (prochain ezan ou Güneş ; İftar / Sahur pendant le Ramazan) ;
//   - date hégirienne + phase de la lune, jours saints du jour ;
//   - Kıble : boussole réelle (direction de La Mecque, soleil en direct, heure de la Kıble ou prochaine date) ;
//   - calendrier hégirien repliable + jours saints de l'année ;
//   - état de la Raspi rafraîchi toutes les 20 s.
import { qiblaBearing, distanceKm, sunPosition, qiblaTimes, nextQibla, cardinal } from "./qibla.js";

const dataEl = document.getElementById("today-data");
const DATA = dataEl ? JSON.parse(dataEl.textContent) : null;
const TZ = (DATA && DATA.tz) || document.documentElement.dataset.tz || "Europe/Paris";
const PRAYERS = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];
const t = window.t;   // traduction (base.html) : le texte français est la clé
// Dates dans la langue de l'interface, chiffres occidentaux partout (comme les horaires).
const LOCALE = { fr: "fr-FR", tr: "tr-TR", en: "en-GB", es: "es-ES", de: "de-DE", ar: "ar-u-ca-gregory-nu-latn" }[document.documentElement.lang] || "fr-FR";
const relFmt = new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto" });   // « il y a 5 minutes », « in 12 Tagen »
const NAMES = { fajr: t("İmsak"), sunrise: t("Güneş"), dhuhr: t("Öğle"), asr: t("İkindi"), maghrib: t("Akşam"), isha: t("Yatsı") };
const MONTHS = ["Muharrem", "Safer", "Rebiülevvel", "Rebiülahir", "Cemaziyelevvel", "Cemaziyelahir",
  "Recep", "Şaban", "Ramazan", "Şevval", "Zilkade", "Zilhicce"].map((m) => t(m));
// Nom d'un jour saint, le nombre étant remis à sa place : « Ramazan Bayramı (1. gün) ».
const evName = (name) => { const m = /\d+/.exec(name); return m ? t(name.replace(m[0], "{n}"), { n: m[0] }) : t(name); };
const nb = (s) => s.replace(/ /g, "\u00a0");   // « dans 12 j » ne se coupe pas en fin de ligne
const DAY = 86400;
const SVGNS = "http://www.w3.org/2000/svg";
const days = DATA ? DATA.days : [];

// ------------------------------------------------------------------ temps « mural » de Paris
// Secondes depuis 1970 en traitant l'heure de Paris comme de l'UTC : les écarts entre horaires restent justes.
const partsFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const nowParts = () => Object.fromEntries(partsFmt.formatToParts(new Date()).map((p) => [p.type, p.value]));
const wall = (iso, hm = "00:00", sec = 0) => {
  const [y, m, d] = iso.split("-").map(Number);
  const [h, mi] = hm.split(":").map(Number);
  return Date.UTC(y, m - 1, d) / 1000 + h * 3600 + mi * 60 + sec;
};
const nowWall = () => {
  const p = nowParts();
  return wall(`${p.year}-${p.month}-${p.day}`, `${p.hour}:${p.minute}`, Number(p.second) + (Date.now() % 1000) / 1000);
};
const todayIso = () => { const p = nowParts(); return `${p.year}-${p.month}-${p.day}`; };
const addDays = (iso, n) => new Date((wall(iso) + n * DAY) * 1000).toISOString().slice(0, 10);
const weekday = (iso) => new Date(wall(iso) * 1000).getUTCDay();
const realMs = (wallSec) => Date.now() + (wallSec - nowWall()) * 1000;   // heure de Paris → instant réel
const pad = (n) => String(Math.floor(n)).padStart(2, "0");
const hms = (s) => { s = Math.max(0, Math.floor(s)); return `${pad(s / 3600)}:${pad((s % 3600) / 60)}:${pad(s % 60)}`; };
// Durée compacte « 10 h 05 » (bloc étroit du mobile).
const hm = (s) => { const m = Math.max(0, Math.round(s / 60)); return t("{h} h {m}", { h: Math.floor(m / 60), m: String(m % 60).padStart(2, "0") }); };
const human = (s) => {
  s = Math.max(0, Math.round(s / 60)) * 60;
  const d = Math.floor(s / DAY), h = Math.floor((s % DAY) / 3600), m = Math.floor((s % 3600) / 60);
  return [d ? t("{n} j", { n: d }) : "", h ? t("{n} h", { n: h }) : "", !d && m ? t("{n} min", { n: m }) : ""].filter(Boolean).join(" ") || t("moins d'une minute");
};
const fmtTime = (ms) => new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
const dateFr = (iso, opts = { weekday: "long", day: "numeric", month: "long" }) =>
  new Intl.DateTimeFormat(LOCALE, { timeZone: "UTC", ...opts }).format(new Date(wall(iso) * 1000));
const capFirst = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const WEEK = ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."];
const dateShort = (iso) => `${capFirst(t(WEEK[(weekday(iso) + 6) % 7]))} ${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`;   // « Mer. 23/12/26 »
const dayOf = (iso) => days.find((d) => d.date === iso);
const at = (iso, prayer) => { const d = dayOf(iso); return d && d.times[prayer] ? wall(iso, d.times[prayer]) : null; };
const el = (name, attrs = {}, parent) => {
  const n = document.createElementNS(SVGNS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
};

// ------------------------------------------------------------------ calendrier hégirien
const islamicFmt = (() => {
  for (const cal of ["islamic-umalqura", "islamic-civil", "islamic"]) {
    try {
      const f = new Intl.DateTimeFormat(`en-u-ca-${cal}`, { timeZone: "UTC", day: "numeric", month: "numeric", year: "numeric" });
      if (f.resolvedOptions().calendar.startsWith("islamic")) return f;
    } catch (e) { /* calendrier non disponible */ }
  }
  return null;
})();
const intlHijri = (iso) => {
  if (!islamicFmt) return null;
  const p = Object.fromEntries(islamicFmt.formatToParts(new Date((wall(iso) + 12 * 3600) * 1000)).map((x) => [x.type, x.value]));
  return [parseInt(p.year || p.relatedYear, 10), parseInt(p.month, 10), parseInt(p.day, 10)];
};
const same = (a, b) => a && b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const offset = (() => {   // décalage (jours) entre le calendrier du navigateur et Diyanet
  const ref = days.find((d) => d.hijri);
  if (!ref || !islamicFmt) return 0;
  for (const k of [0, 1, -1, 2, -2]) if (same(intlHijri(addDays(ref.date, k)), ref.hijri)) return k;
  return 0;
})();
const hijriOf = (iso) => {
  const d = dayOf(iso);
  if (d && d.hijri) return { h: d.hijri, exact: true };
  const h = intlHijri(addDays(iso, offset));
  return h ? { h, exact: false } : null;
};
const hijriLabel = (h) => `${h[2]} ${MONTHS[h[1] - 1]} ${h[0]}`;
// Mêmes règles que le serveur (namaz/hijri.py).
const KANDILS = { "3-11": "Mevlid Kandili", "7-26": "Miraç Kandili", "8-14": "Berat Kandili", "9-26": "Kadir Gecesi" };
const eventsOf = (iso) => {
  const d = dayOf(iso);
  if (d && d.hijri) return d.events || [];
  const x = hijriOf(iso), n = hijriOf(addDays(iso, 1));
  if (!x) return [];
  const [y, m, dd] = x.h, nx = n && n.h;
  const ev = [];
  if (KANDILS[`${m}-${dd}`]) ev.push({ type: "kandil", name: KANDILS[`${m}-${dd}`] });
  if (weekday(iso) === 4 && nx && nx[1] === 7 && nx[2] <= 7) ev.push({ type: "kandil", name: "Regaip Kandili" });
  if (m === 9) ev.push({ type: "ramazan", name: `Ramazan, ${dd}e jour`, day: dd });
  if (m === 10 && dd <= 3) ev.push({ type: "bayram", name: `Ramazan Bayramı (${dd}. gün)` });
  if (m === 12 && dd >= 10 && dd <= 13) ev.push({ type: "bayram", name: `Kurban Bayramı (${dd - 9}. gün)` });
  if (m === 12 && dd === 9) ev.push({ type: "arife", name: "Kurban Bayramı Arifesi" });
  if (m === 9 && nx && nx[1] === 10 && nx[2] === 1) ev.push({ type: "arife", name: "Ramazan Bayramı Arifesi" });
  if (m === 1 && dd === 1) ev.push({ type: "yilbasi", name: `Hicrî Yılbaşı ${y}` });
  if (m === 1 && dd === 10) ev.push({ type: "asure", name: "Aşure Günü" });
  return ev;
};
const isRamazan = (iso) => eventsOf(iso).some((e) => e.type === "ramazan");
const ramazanDay = (iso) => (eventsOf(iso).find((e) => e.type === "ramazan") || {}).day;

// ------------------------------------------------------------------ lune
const moonPhase = (ms = Date.now()) => {
  const synodic = 29.530588853, ref = Date.UTC(2000, 0, 6, 18, 14);
  return ((((ms - ref) / 86400000) / synodic) % 1 + 1) % 1;   // 0 = nouvelle, 0,5 = pleine
};
const PHASES = [t("Nouvelle lune"), t("Premier croissant"), t("Premier quartier"), t("Lune gibbeuse croissante"), t("Pleine lune"),
  t("Lune gibbeuse décroissante"), t("Dernier quartier"), t("Dernier croissant")];
function moonSvg(phase, size = 18) {
  const r = 10, c = 12, k = Math.cos(2 * Math.PI * phase), rx = Math.abs(k) * r, waxing = phase < 0.5;
  const outer = waxing ? 1 : 0, inner = waxing ? (k > 0 ? 0 : 1) : (k > 0 ? 1 : 0);
  const lit = `M${c} ${c - r} A${r} ${r} 0 0 ${outer} ${c} ${c + r} A${rx} ${r} 0 0 ${inner} ${c} ${c - r}Z`;
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" class="moon-svg" aria-hidden="true">
    <circle cx="${c}" cy="${c}" r="${r}" class="moon-dark"/><path d="${lit}" class="moon-lit"/></svg>`;
}

// ------------------------------------------------------------------ en-tête : date, hégirien, lune, jours saints
const heroDate = document.getElementById("hero-date");
const ncMoon = document.getElementById("nc-moon");
const ncHijri = document.getElementById("nc-hijri-text");
const chips = document.getElementById("hero-chips");
function holyUpcoming(fromIso, limitDays = 365) {
  const out = [];
  for (let i = 0; i <= limitDays; i++) {
    const d = addDays(fromIso, i);
    for (const e of eventsOf(d)) {
      if (e.type === "ramazan" && e.day !== 1) continue;
      if (e.type === "bayram" && !/\(1\. gün\)/.test(e.name)) continue;
      const name = e.type === "ramazan" ? "Début du Ramazan" : e.type === "bayram" ? e.name.replace(/ \(1\. gün\)/, "") : e.name;
      out.push({ iso: d, i, type: e.type, name, evening: e.type === "kandil", exact: !!(dayOf(d) && dayOf(d).hijri) });
    }
  }
  return out;
}
// « demain », « dans 12 j » ; hors français, la tournure (et l'accord) vient du navigateur.
const inDays = (n) => nb(LOCALE !== "fr-FR" ? relFmt.format(n, "day") : n === 0 ? "aujourd'hui" : n === 1 ? "demain" : `dans ${n} j`);
let upcomingCache = null;
function renderHeader() {
  const iso = todayIso();
  heroDate.textContent = capFirst(dateFr(iso, { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
  const x = hijriOf(iso);
  ncHijri.textContent = x ? hijriLabel(x.h) + (x.exact ? "" : " (≈)") : "";
  const ph = moonPhase();
  ncMoon.innerHTML = moonSvg(ph, 16);
  ncMoon.title = PHASES[Math.round(ph * 8) % 8];
  upcomingCache = holyUpcoming(iso);
  if (!chips) return;
  const items = [];
  for (const e of eventsOf(iso)) {
    if (e.type === "kandil") items.push(["kandil", `✦ ${t("Ce soir : {name}", { name: evName(e.name) })}`]);
    else if (e.type === "bayram") items.push(["bayram", `☪ ${evName(e.name)} · ${t("Bayramınız mübarek olsun")}`]);
    else if (e.type === "arife") items.push(["bayram", `☪ ${evName(e.name)}`]);
    else if (e.type === "ramazan") items.push(["ramazan", `☾ ${evName(e.name)} · ${t("Hayırlı Ramazanlar")}`]);
    else items.push(["info", `✧ ${evName(e.name)}`]);
  }
  const next = upcomingCache.find((u) => u.i > 0);
  // « Miraç Kandili - Lun. 04/01/27 ». Le détail (nombre de jours, date estimée) est dans le calendrier hégirien.
  if (next) items.push(["soft", `${evName(next.name)} - ${nb(dateShort(next.iso))}`]);
  chips.innerHTML = items.slice(0, 3).map(([cls, text]) => `<button type="button" class="chip ${cls}" data-open-cal>${text}</button>`).join("");
  chips.querySelectorAll("[data-open-cal]").forEach((b) => b.addEventListener("click", () => {
    const cal = document.getElementById("hijri-cal");
    if (cal) { cal.open = true; cal.scrollIntoView({ behavior: "smooth", block: "start" }); }
  }));
}

// ------------------------------------------------------------------ tuiles : heure + compte à rebours
const ncTime = document.getElementById("nc-time");
const heroNow = document.getElementById("hero-now");
const cdLabel = document.getElementById("cd-label");
const cdClock = document.getElementById("cd-clock");
const cdSub = document.getElementById("cd-sub");
const countdown = document.getElementById("countdown");
const timeFmt = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
function currentVakit(now) {
  const iso = todayIso();
  let cur = null;
  for (const p of PRAYERS) { const t = at(iso, p); if (t && t <= now) cur = p; }
  return cur || (at(addDays(iso, -1), "isha") ? "isha" : null);
}
// Échéances du compte à rebours : les cinq ezans et le Güneş (lever du soleil).
function nextTime(now) {
  for (const d of days) for (const p of PRAYERS) {
    const t = at(d.date, p);
    if (t && t > now) return { iso: d.date, p, t, file: (d.files || {})[p] };
  }
  return null;
}
function prevTime(now) {
  let best = null;
  for (const d of days) for (const p of PRAYERS) {
    const t = at(d.date, p);
    if (t && t <= now && (!best || t > best)) best = t;
  }
  return best;
}

// Contour du compte à rebours : un trait qui part du haut du bloc et en fait le tour (sens horaire)
// à mesure que l'échéance approche. Le chemin est recalculé à la taille réelle du bloc.
const ring = countdown && countdown.querySelector(".tile-ring");
const ringBar = ring && ring.querySelector(".ring-bar");
let ringLen = 0, ringProgress = 0;
function layoutRing() {
  if (!ringBar) return;
  const w = countdown.offsetWidth, h = countdown.offsetHeight;
  if (!w || !h) return;
  ring.setAttribute("width", w); ring.setAttribute("height", h); ring.setAttribute("viewBox", `0 0 ${w} ${h}`);
  const i = 1.5, r = Math.max(0, (parseFloat(getComputedStyle(countdown).borderTopLeftRadius) || 0) - i);
  const x0 = i, y0 = i, x1 = w - i, y1 = h - i;
  ringBar.setAttribute("d", `M${w / 2} ${y0}H${x1 - r}A${r} ${r} 0 0 1 ${x1} ${y0 + r}V${y1 - r}A${r} ${r} 0 0 1 ${x1 - r} ${y1}`
    + `H${x0 + r}A${r} ${r} 0 0 1 ${x0} ${y1 - r}V${y0 + r}A${r} ${r} 0 0 1 ${x0 + r} ${y0}Z`);
  const first = !ringLen;
  ringLen = ringBar.getTotalLength();
  if (first) { ringBar.style.strokeDasharray = `0 ${ringLen}`; void ringBar.getBoundingClientRect(); }   // le trait se dessine à l'arrivée
  setRing(ringProgress);
}
function setRing(p) {
  ringProgress = p;
  if (!ringLen) return;
  ringBar.style.strokeDasharray = `${(ringLen * p).toFixed(1)} ${ringLen.toFixed(1)}`;
  ring.classList.toggle("empty", p < 0.005);
}
if (ring && "ResizeObserver" in window) new ResizeObserver(layoutRing).observe(countdown);
function tickTiles() {
  const clock = timeFmt.format(new Date());
  ncTime.innerHTML = `${clock.slice(0, 5)}<span class="sec">:${clock.slice(6, 8)}</span>`;
  const now = nowWall();
  const cur = currentVakit(now);
  if (heroNow) heroNow.textContent = cur ? t("{name} en cours", { name: NAMES[cur] }) : t("Heure de Paris");
  if (!countdown) return;
  const iso = todayIso(), tomorrow = addDays(iso, 1);
  const fajr = at(iso, "fajr"), maghrib = at(iso, "maghrib"), fajrTomorrow = at(tomorrow, "fajr");
  let label, target, sub, mode = "", file = false;
  // Textes courts, même forme que « Öğle · 12:58 » : ils tiennent dans les blocs étroits du mobile.
  if (isRamazan(iso) && fajr && now < fajr) {
    mode = "sahur"; target = fajr; label = `${NAMES.fajr} · ${dayOf(iso).times.fajr}`;
    sub = t("Fin du sahur");
  } else if (isRamazan(iso) && maghrib && now < maghrib) {
    mode = "iftar"; target = maghrib; label = `${t("İftar")} · ${dayOf(iso).times.maghrib}`;
    sub = fajr ? t("Jeûne de {duration}", { duration: hm(maghrib - fajr) }) : t("Hayırlı iftarlar");
  } else if (isRamazan(tomorrow) && fajrTomorrow && now < fajrTomorrow && (!maghrib || now >= maghrib)) {
    mode = "sahur"; target = fajrTomorrow; label = `${NAMES.fajr} · ${dayOf(tomorrow).times.fajr}`;
    sub = ramazanDay(tomorrow) === 1 ? t("Fin du 1er sahur") : t("Fin du sahur");
  }
  if (!mode) {
    const n = nextTime(now);
    if (!n) { countdown.hidden = true; return; }
    target = n.t; label = `${NAMES[n.p]} · ${dayOf(n.iso).times[n.p]}`;
    file = !!n.file; sub = file ? `♪ ${n.file}` : n.p === "sunrise" ? t("Lever du soleil") : t("Prochain ezan");
  }
  const left = target - now;
  if (cdLabel.textContent !== label) cdLabel.textContent = label;
  const d = Math.floor(left / DAY);
  cdClock.textContent = (d ? `${t("{n} j", { n: d })} ` : "") + hms(left % DAY);
  if (cdSub.textContent !== sub) { cdSub.textContent = sub; cdSub.dir = file ? "ltr" : ""; }   // un nom de fichier se lit toujours de gauche à droite
  countdown.classList.toggle("ramazan", !!mode);
  const urgent = left <= 10 * 60, soon = left > 10 * 60 && left <= 45 * 60;
  cdClock.classList.toggle("urgent", urgent);                                // chiffres et contour changent de couleur
  cdClock.classList.toggle("soon", soon);
  if (ring) {
    // Début de la période : ezan précédent ou Güneş ; pendant le Ramazan, imsak (jeûne) ou iftar (nuit jusqu'au sahur).
    let start = mode === "iftar" ? fajr
      : mode === "sahur" ? (maghrib && now >= maghrib ? maghrib : at(addDays(iso, -1), "maghrib"))
      : prevTime(now);
    if (!start || start >= target) start = target - 2 * 3600;
    ring.classList.toggle("urgent", urgent);
    ring.classList.toggle("soon", soon);
    setRing(Math.min(1, Math.max(0, (now - start) / (target - start))));
  }
}

// ------------------------------------------------------------------ ciel : dégradé, étoiles, arc du soleil
const hero = document.getElementById("hero");
const sky = document.getElementById("hero-sky");
const arcZone = document.getElementById("hero-arc");
const SKY = [   // [hauteur du soleil (sinus de l'angle), haut, bas]
  [-1, "#081227", "#16244a"], [-0.3, "#0d1a3a", "#1f2f5c"], [-0.08, "#2b2a5e", "#9b5470"],
  [0.05, "#3d5d9c", "#f0a46a"], [0.25, "#2f6cb0", "#7db8e4"], [1, "#2a66ad", "#6cb0e2"],
];
const mix = (a, b, t) => {
  const pa = a.match(/\w\w/g).map((h) => parseInt(h, 16)), pb = b.match(/\w\w/g).map((h) => parseInt(h, 16));
  return "#" + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, "0")).join("");
};
const skyAt = (alt) => {
  for (let i = 0; i + 1 < SKY.length; i++) {
    const [a0, t0, b0] = SKY[i], [a1, t1, b1] = SKY[i + 1];
    if (alt <= a1) { const t = Math.max(0, Math.min(1, (alt - a0) / (a1 - a0))); return [mix(t0, t1, t), mix(b0, b1, t)]; }
  }
  return [SKY[SKY.length - 1][1], SKY[SKY.length - 1][2]];
};
function frames(iso) {
  const t = {};
  for (const p of PRAYERS) t[p] = at(iso, p);
  if (PRAYERS.some((p) => !t[p])) return null;
  const prevIsha = at(addDays(iso, -1), "isha") || t.isha - DAY;
  const nextFajr = at(addDays(iso, 1), "fajr") || t.fajr + DAY;
  const asr = 90 * (1 - (t.asr - t.dhuhr) / (t.maghrib - t.dhuhr));
  // Angle décroissant dans le temps : lever 180°, Öğle 90° (au plus haut), Akşam 0°, puis la nuit sous l'horizon.
  return { t, list: [[prevIsha, 335], [t.fajr, 205], [t.sunrise, 180], [t.dhuhr, 90], [t.asr, asr], [t.maghrib, 0], [t.isha, -25], [nextFajr, -155]],
    angle: { fajr: 205, sunrise: 180, dhuhr: 90, asr, maghrib: 0, isha: -25 } };
}
function angleAt(f, now) {
  const l = f.list;
  if (now <= l[0][0]) return l[0][1];
  for (let i = 0; i + 1 < l.length; i++) {
    const [t0, a0] = l[i], [t1, a1] = l[i + 1];
    if (now <= t1) return a0 + ((a1 - a0) * (now - t0)) / (t1 - t0);
  }
  return l[l.length - 1][1];
}
let scene = null;
function buildScene() {
  if (!sky || !hero) return null;
  const H = hero.clientHeight, W = hero.clientWidth;
  sky.setAttribute("viewBox", `0 0 ${W} ${H}`);
  sky.innerHTML = "";
  const iso = todayIso();
  const defs = el("defs", {}, sky);
  const grad = el("linearGradient", { id: "sky-grad", x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
  const s1 = el("stop", { offset: "0%" }, grad), s2 = el("stop", { offset: "100%" }, grad);
  const glow = el("radialGradient", { id: "sun-glow" }, defs);
  el("stop", { offset: "0%", "stop-color": "#fff7c2", "stop-opacity": 0.95 }, glow);
  el("stop", { offset: "45%", "stop-color": "#ffd34d", "stop-opacity": 0.45 }, glow);
  el("stop", { offset: "100%", "stop-color": "#ffb300", "stop-opacity": 0 }, glow);
  el("rect", { x: 0, y: 0, width: W, height: H, fill: "url(#sky-grad)" }, sky);
  // Étoiles (positions fixes, pseudo-aléatoires), visibles la nuit.
  const stars = el("g", { class: "stars" }, sky);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < Math.round((W * H) / 3500); i++) {
    el("circle", { cx: rnd() * W, cy: rnd() * H * 0.85, r: rnd() < 0.15 ? 1.4 : 0.8, class: rnd() < 0.3 ? "star twinkle" : "star",
      style: `animation-delay:${(rnd() * 4).toFixed(2)}s` }, stars);
  }
  const f = DATA ? frames(iso) : null;
  if (!f || !arcZone) return { iso, s1, s2, stars, f: null };
  const hr = hero.getBoundingClientRect(), zr = arcZone.getBoundingClientRect();
  const zx = zr.left - hr.left, zy = zr.top - hr.top, zw = zr.width, zh = zr.height;
  const G = { cx: zx + zw / 2, hy: zy + zh * 0.74, rx: zw * (zw < 420 ? 0.44 : 0.42), up: zh * 0.6, down: zh * 0.2 };
  const pt = (deg) => {
    const r = (deg * Math.PI) / 180, s = Math.sin(r);
    return { x: G.cx + G.rx * Math.cos(r), y: G.hy - (s >= 0 ? G.up : G.down) * s };
  };
  el("line", { x1: zx + zw * 0.02, x2: zx + zw * 0.98, y1: G.hy, y2: G.hy, class: "sky-horizon" }, sky);
  el("path", { d: `M${G.cx - G.rx} ${G.hy} A${G.rx} ${G.up} 0 0 1 ${G.cx + G.rx} ${G.hy}`, class: "sky-orbit" }, sky);
  el("path", { d: `M${G.cx + G.rx} ${G.hy} A${G.rx} ${G.down} 0 0 1 ${G.cx - G.rx} ${G.hy}`, class: "sky-orbit night" }, sky);
  // Petite mosquée sur l'horizon.
  const sc = Math.max(0.55, Math.min(1, zw / 600));
  const mosque = el("g", { class: "mosque", transform: `translate(${G.cx} ${G.hy}) scale(${sc})` }, sky);
  el("path", { d: "M-48 0V-20H48V0Z M-26 -20A26 26 0 0 1 26 -20Z M-1.5 -46H1.5V-58H-1.5Z M-58 0V-62H-50V0Z M50 0V-62H58V0Z M-59 -62L-54 -74L-49 -62Z M49 -62L54 -74L59 -62Z" }, mosque);
  el("circle", { cx: 0, cy: -62, r: 3.5 }, mosque);
  const trail = el("path", { class: "sky-trail" }, sky);
  const marks = {};
  const small = zw < 420;
  for (const p of PRAYERS) {
    const q = pt(f.angle[p]);
    const g = el("g", { class: `sky-mark ${p}` }, sky);
    el("circle", { cx: q.x, cy: q.y, r: small ? 4 : 5 }, g);
    const below = Math.sin((f.angle[p] * Math.PI) / 180) < 0;
    const left = p === "fajr" || p === "sunrise", right = p === "maghrib" || p === "isha";
    // Grand écran : libellés vers l'extérieur ; petit écran : vers l'intérieur, pour ne pas sortir du cadre.
    const side = left ? (small ? "start" : "end") : right ? (small ? "end" : "start") : "middle";
    const dx = side === "end" ? -9 : side === "start" ? 9 : 0;
    const dy = p === "dhuhr" ? -22 : below ? 16 : small && (left || right) ? -26 : -18;
    const txt = el("text", { x: q.x + dx, y: q.y + dy, "text-anchor": side }, g);
    el("tspan", { x: q.x + dx, class: "n" }, txt).textContent = NAMES[p];
    el("tspan", { x: q.x + dx, dy: small ? 11 : 13, class: "h" }, txt).textContent = dayOf(iso).times[p];
    marks[p] = g;
  }
  const halo = el("circle", { r: small ? 22 : 30, fill: "url(#sun-glow)", class: "sky-halo" }, sky);
  const sun = el("circle", { r: small ? 8 : 10, class: "sky-sun" }, sky);
  const moon = el("g", { class: "sky-moon" }, sky);
  moon.innerHTML = moonSvg(moonPhase(), small ? 20 : 26).replace("<svg ", `<svg x="${small ? -10 : -13}" y="${small ? -10 : -13}" `);
  return { iso, s1, s2, stars, f, pt, trail, marks, halo, sun, moon, G };
}
function tickSky() {
  if (!sky) return;
  if (!scene || scene.iso !== todayIso()) scene = buildScene();
  if (!scene) return;
  const now = nowWall();
  let alt;
  if (scene.f) {
    const { f, pt, trail, marks, halo, sun, moon } = scene;
    const a = angleAt(f, now), q = pt(a);
    alt = Math.sin((a * Math.PI) / 180);
    const up = alt >= 0;
    for (const n of [halo, sun]) { n.setAttribute("cx", q.x); n.setAttribute("cy", q.y); n.style.display = up ? "" : "none"; }
    moon.setAttribute("transform", `translate(${q.x} ${q.y})`);
    moon.style.display = up ? "none" : "";
    const from = now < f.t.fajr ? 335 : 205;
    const pts = [];
    for (let d = from; d > a; d -= 2) { const p = pt(d); pts.push(`${p.x.toFixed(1)},${p.y.toFixed(1)}`); }
    pts.push(`${q.x.toFixed(1)},${q.y.toFixed(1)}`);
    trail.setAttribute("d", pts.length > 1 ? "M" + pts.join("L") : "");
    const cur = currentVakit(now);
    for (const p of PRAYERS) {
      marks[p].classList.toggle("past", f.t[p] <= now);
      marks[p].classList.toggle("current", p === cur);
    }
  } else {
    // Sans horaires : ciel approximatif selon l'heure.
    const h = (now % DAY) / 3600;
    alt = Math.sin(((h - 6) / 12) * Math.PI);
  }
  const [top, bottom] = skyAt(alt);
  scene.s1.setAttribute("stop-color", top);
  scene.s2.setAttribute("stop-color", bottom);
  scene.stars.style.opacity = Math.max(0, Math.min(1, (-alt - 0.05) / 0.25));
  hero.dataset.sky = alt > 0.05 ? "day" : alt > -0.25 ? "twilight" : "night";
}
if (hero && "ResizeObserver" in window) {
  let w = 0;
  new ResizeObserver(() => { if (hero.clientWidth !== w) { w = hero.clientWidth; scene = null; tickSky(); } }).observe(hero);
}

// ------------------------------------------------------------------ Kıble
const qCard = document.getElementById("qibla");
const qSvg = document.getElementById("qibla-compass");
const qDir = document.getElementById("qibla-dir");
const qText = document.getElementById("qibla-text");
const qSub = document.getElementById("qibla-sub");
const qPhone = document.getElementById("qibla-phone");
const qHint = document.getElementById("qibla-hint");
const qFold = document.getElementById("qibla-fold");
const qSummary = document.getElementById("qibla-summary");
// Résumé visible même quand la carte est repliée : direction et prochaine heure de la Kıble.
const setQSummary = (text) => { if (qSummary && qSummary.textContent !== text) qSummary.textContent = text; };
const GEO = DATA && DATA.geo;
let compass = null, qDay = null, qInfo = null, heading = null;
function buildCompass(bearing) {
  qSvg.innerHTML = "";
  const dial = el("g", { class: "q-dial" }, qSvg);
  el("circle", { cx: 110, cy: 110, r: 100, class: "q-face" }, dial);
  for (let i = 0; i < 72; i++) {
    const a = (i * 5 * Math.PI) / 180, long = i % 18 === 0, mid = i % 6 === 0;
    const r2 = long ? 84 : mid ? 90 : 94;
    el("line", { x1: 110 + 100 * Math.sin(a), y1: 110 - 100 * Math.cos(a), x2: 110 + r2 * Math.sin(a), y2: 110 - r2 * Math.cos(a), class: long ? "q-tick long" : "q-tick" }, dial);
  }
  for (const [txt, deg] of [[tc("card", "N"), 0], [tc("card", "E"), 90], [tc("card", "S"), 180], [tc("card", "O"), 270]]) {
    const a = (deg * Math.PI) / 180;
    el("text", { x: 110 + 72 * Math.sin(a), y: 110 - 72 * Math.cos(a) + 5, class: deg === 0 ? "q-card north" : "q-card", "text-anchor": "middle" }, dial).textContent = txt;
  }
  const b = (bearing * Math.PI) / 180;
  el("line", { x1: 110, y1: 110, x2: 110 + 74 * Math.sin(b), y2: 110 - 74 * Math.cos(b), class: "q-needle" }, dial);
  const kaaba = el("g", { class: "q-kaaba", transform: `translate(${110 + 84 * Math.sin(b)} ${110 - 84 * Math.cos(b)}) rotate(${bearing})` }, dial);
  el("rect", { x: -9, y: -9, width: 18, height: 18, rx: 2 }, kaaba);
  el("rect", { x: -9, y: -4, width: 18, height: 3, class: "q-band" }, kaaba);
  const sunG = el("g", { class: "q-sun" }, dial);
  el("circle", { cx: 110, cy: 14, r: 13, class: "q-sun-glow" }, sunG);
  el("circle", { cx: 110, cy: 14, r: 7.5, class: "q-sun-core" }, sunG);
  el("circle", { cx: 110, cy: 110, r: 5, class: "q-hub" }, qSvg);
  const front = el("path", { d: "M110 2 L116 14 L104 14 Z", class: "q-front" }, qSvg);
  front.style.display = "none";
  return { dial, sunG, front };
}
function qiblaDayInfo(iso) {
  const startMs = realMs(wall(iso));
  const today = qiblaTimes(startMs, GEO.lat, GEO.lon);
  return { iso, startMs, ...today, next: today.face ? null : nextQibla(startMs, GEO.lat, GEO.lon),
    tomorrow: qiblaTimes(startMs + DAY * 1000, GEO.lat, GEO.lon) };
}
function tickQibla() {
  if (!qCard) return;
  const iso = todayIso();
  if (GEO) {
    const bearing = qiblaBearing(GEO.lat, GEO.lon);
    if (!compass) {
      compass = buildCompass(bearing);
      qCard.hidden = false;
      qDir.innerHTML = t("Direction : <strong>{deg}°</strong> ({card}) · La Mecque à <strong>{km} km</strong>",
        { deg: Math.round(bearing), card: t(cardinal(bearing)), km: Math.round(distanceKm(GEO.lat, GEO.lon)).toLocaleString(LOCALE) }).replace(" km<", "\u00a0km<");
      if (qPhone && "DeviceOrientationEvent" in window && matchMedia("(pointer: coarse)").matches) qPhone.hidden = false;
    }
    if (qDay !== iso) { qDay = iso; qInfo = qiblaDayInfo(iso); }
    const nowMs = Date.now();
    const sp = sunPosition(nowMs, GEO.lat, GEO.lon);
    compass.sunG.style.transform = `rotate(${sp.az}deg)`;
    compass.sunG.style.opacity = sp.el > 0 ? 1 : 0.18;
    const gap = Math.abs(((sp.az - bearing + 540) % 360) - 180);
    const aligned = sp.el > 0 && gap < 1.5;
    qCard.classList.toggle("aligned", aligned);
    const tomorrow = qInfo.tomorrow;
    if (aligned) {
      qText.innerHTML = t("<strong>C'est maintenant !</strong> Tourne-toi face au soleil : tu es face à la Kıble.");
      qSub.textContent = "";
    } else if (qInfo.face && nowMs < qInfo.face) {
      qText.innerHTML = t("Aujourd'hui à <strong>{time}</strong>, tourne-toi face au soleil : tu seras face à la Kıble.", { time: fmtTime(qInfo.face) });
      qSub.textContent = t("Dans {duration}", { duration: human((qInfo.face - nowMs) / 1000) });
    } else if (qInfo.face) {
      qText.innerHTML = t("C'était à <strong>{time}</strong> : face au soleil, on regardait la Kıble.", { time: fmtTime(qInfo.face) });
      qSub.textContent = tomorrow.face ? t("Demain à {time}", { time: fmtTime(tomorrow.face) }) : "";
    } else {
      const n = qInfo.next;
      qText.textContent = t("Aujourd'hui, le soleil ne passe pas dans la direction de la Kıble : en cette saison, il reste trop au sud.");
      qSub.textContent = n ? t("Prochaine fois : {date} à {time} ({when})", { date: dateFr(addDays(iso, n.days)), time: fmtTime(n.face), when: inDays(n.days) }) : "";
    }
    if (qInfo.back && nowMs < qInfo.back && !aligned) {
      qSub.textContent += (qSub.textContent ? " · " : "") + t("Ce soir à {time}, le soleil sera dans ton dos : tu seras aussi face à la Kıble.", { time: fmtTime(qInfo.back) });
    }
    if (sp.el <= 0 && !aligned) {
      const morning = sp.az < 180;   // avant midi solaire : le soleil n'est pas encore levé
      qSub.textContent += (qSub.textContent ? " · " : "") + (morning ? t("Le soleil n'est pas encore levé.") : t("Le soleil est couché."));
    }
    let when = "";
    if (aligned) when = t("c'est maintenant !");
    else if (qInfo.face && nowMs < qInfo.face) when = t("aujourd'hui à {time}", { time: fmtTime(qInfo.face) });
    else if (qInfo.face) when = tomorrow.face ? t("demain à {time}", { time: fmtTime(tomorrow.face) }) : "";
    else if (qInfo.next) when = t("prochaine fois le {date} à {time}", { date: dateFr(addDays(iso, qInfo.next.days), { day: "numeric", month: "long" }), time: fmtTime(qInfo.next.face) });
    setQSummary(`${Math.round(bearing)}°${when ? ` · ${when}` : ""}`);
  } else {
    // Sans coordonnées : heure donnée par Diyanet, si elle existe.
    const d = dayOf(iso);
    const q = d && /^\d{2}:\d{2}$/.test(d.qibla || "") && d.qibla !== "00:00" ? d.qibla : null;
    if (!q) { qCard.hidden = true; return; }
    qCard.hidden = false;
    if (qSvg) qSvg.parentElement.hidden = true;
    qDir.textContent = "";
    const delta = nowWall() - wall(iso, q);
    qText.innerHTML = delta < 0 ? t("Aujourd'hui à <strong>{time}</strong>, tourne-toi face au soleil : tu seras face à la Kıble.", { time: q })
      : t("C'était à <strong>{time}</strong> : face au soleil, on regardait la Kıble.", { time: q });
    qSub.textContent = delta < 0 ? t("Dans {duration}", { duration: human(-delta) }) : "";
    setQSummary(delta < 0 ? t("aujourd'hui à {time}", { time: q }) : t("c'était à {time}", { time: q }));
  }
}
// Boussole du téléphone : la rose tourne pour que la Kaaba indique la vraie direction.
function onOrientation(e) {
  const h = typeof e.webkitCompassHeading === "number" ? e.webkitCompassHeading
    : (e.absolute || e.type === "deviceorientationabsolute") && typeof e.alpha === "number" ? (360 - e.alpha) % 360 : null;
  if (h === null || !compass) return;
  heading = h;
  compass.dial.style.transform = `rotate(${-h}deg)`;
}
qPhone?.addEventListener("click", async () => {
  if (heading !== null || qPhone.dataset.on) {
    window.removeEventListener("deviceorientationabsolute", onOrientation);
    window.removeEventListener("deviceorientation", onOrientation);
    heading = null; delete qPhone.dataset.on;
    if (compass) { compass.dial.style.transform = ""; compass.front.style.display = "none"; }
    qPhone.textContent = t("🧭 Utiliser la boussole du téléphone"); qHint.hidden = true;
    return;
  }
  try {
    if (typeof DeviceOrientationEvent.requestPermission === "function" && (await DeviceOrientationEvent.requestPermission()) !== "granted") {
      throw new Error(t("permission refusée"));
    }
    window.addEventListener("deviceorientationabsolute", onOrientation);
    window.addEventListener("deviceorientation", onOrientation);
    qPhone.dataset.on = "1";
    compass.front.style.display = "";
    qPhone.textContent = t("Arrêter la boussole");
    qHint.hidden = false;
    qHint.textContent = t("Tiens le téléphone à plat : le triangle en haut indique devant toi. Tourne-toi jusqu'à ce que la Kaaba soit en haut.");
  } catch (err) {
    qHint.hidden = false;
    qHint.textContent = t("Boussole indisponible : {err}.", { err: err.message });
  }
});
// Carte repliée : on arrête la boussole du téléphone (inutile de suivre les capteurs).
qFold?.addEventListener("toggle", () => { if (!qFold.open && qPhone?.dataset.on) qPhone.click(); });

// ------------------------------------------------------------------ calendrier hégirien (repliable)
const cal = document.getElementById("hijri-cal");
const calGrid = document.getElementById("hijri-grid");
const calTitle = document.getElementById("hijri-title");
const calGreg = document.getElementById("hijri-greg");
const calList = document.getElementById("hijri-list");
const calSummary = document.getElementById("hijri-summary");
let calAnchor = null;   // un jour (ISO) du mois hégirien affiché
function monthDays(iso) {
  const x = hijriOf(iso);
  if (!x) return [];
  let start = iso;
  for (let i = 0; i < 31; i++) { const p = hijriOf(addDays(start, -1)); if (!p || p.h[1] !== x.h[1]) break; start = addDays(start, -1); }
  const out = [];
  for (let d = start, i = 0; i < 31; i++, d = addDays(d, 1)) {
    const h = hijriOf(d);
    if (!h || h.h[1] !== x.h[1]) break;
    out.push({ iso: d, h: h.h, exact: h.exact });
  }
  return out;
}
function renderCalendar() {
  if (!calGrid) return;
  const today = todayIso();
  const list = monthDays(calAnchor || today);
  if (!list.length) { calGrid.textContent = t("Calendrier hégirien indisponible dans ce navigateur."); return; }
  const [y, m] = list[0].h;
  calTitle.textContent = `${MONTHS[m - 1]} ${y}`;
  document.getElementById("hijri-today").hidden = list.some((d) => d.iso === today);
  const g0 = dateFr(list[0].iso, { day: "numeric", month: "long" }), g1 = dateFr(list[list.length - 1].iso, { day: "numeric", month: "long", year: "numeric" });
  calGreg.textContent = `${g0} – ${g1}${list.some((d) => !d.exact) ? " · ≈" : ""}`;
  const head = WEEK.map((d, i) => `<div class="hc-head${i === 4 ? " fri" : ""}">${t(d)}</div>`).join("");
  const lead = (weekday(list[0].iso) + 6) % 7;
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push('<div class="hc-cell empty"></div>');
  for (const d of list) {
    const ev = eventsOf(d.iso);
    const types = ev.map((e) => e.type);
    const cls = ["hc-cell", d.iso === today ? "today" : "", weekday(d.iso) === 5 ? "fri" : "",
      types.includes("kandil") ? "kandil" : "", types.includes("bayram") ? "bayram" : "", types.includes("arife") ? "arife" : "",
      types.includes("ramazan") ? "ramazan" : "", d.iso < today ? "past" : ""].filter(Boolean).join(" ");
    const title = [capFirst(dateFr(d.iso, { weekday: "long", day: "numeric", month: "long", year: "numeric" })),
      ...ev.filter((e) => e.type !== "ramazan" || e.day === 1).map((e) => e.type === "kandil" ? t("{name} (le soir)", { name: evName(e.name) }) : evName(e.name))].join(" · ");
    const mark = types.includes("kandil") ? "✦" : types.includes("bayram") ? "☪" : "";
    cells.push(`<div class="${cls}" role="gridcell" title="${title}">
      <span class="hc-h">${d.h[2]}</span><span class="hc-g">${dateFr(d.iso, { day: "numeric", month: LOCALE.startsWith("ar") ? "numeric" : "short" })}</span>
      <span class="hc-moon">${moonSvg(moonPhase(realMs(wall(d.iso, "21:00"))), 12)}</span>${mark ? `<span class="hc-mark">${mark}</span>` : ""}</div>`);
  }
  calGrid.innerHTML = head + cells.join("");
  // Liste des jours saints de l'année.
  const up = upcomingCache || holyUpcoming(today);
  calList.innerHTML = up.slice(0, 14).map((u) => `<li class="${u.type}">
      <span class="hl-name">${evName(u.name)}</span>
      <span class="hl-date">${capFirst(dateFr(u.iso, { weekday: "short", day: "numeric", month: "long", year: "numeric" }))}${u.evening ? ` ${t("(le soir)")}` : ""}${u.exact ? "" : " ≈"}</span>
      <span class="hl-in">${inDays(u.i)}</span></li>`).join("");
  const next = up.find((u) => u.i > 0);
  const th = hijriOf(today);
  calSummary.textContent = [th ? `${MONTHS[th.h[1] - 1]} ${th.h[0]}` : "",
    next ? t("prochain : {name} {when}", { name: evName(next.name), when: inDays(next.i) }) : ""].filter(Boolean).join(" · ");
}
if (cal) {
  // Toujours replié à l'arrivée sur la page (les pastilles de l'en-tête l'ouvrent) : on oublie l'ancien état mémorisé.
  try { localStorage.removeItem("hijriCalOpen"); } catch (e) { /* ignore */ }
  const move = (dir) => {
    const list = monthDays(calAnchor || todayIso());
    if (list.length) calAnchor = dir < 0 ? addDays(list[0].iso, -1) : addDays(list[list.length - 1].iso, 1);
    renderCalendar();
  };
  document.getElementById("hijri-prev").addEventListener("click", () => move(-1));
  document.getElementById("hijri-next").addEventListener("click", () => move(1));
  document.getElementById("hijri-today").addEventListener("click", () => { calAnchor = null; renderCalendar(); });
}

// ------------------------------------------------------------------ état de la Raspi, en direct
const live = document.getElementById("etat-live");
const liveNote = document.getElementById("etat-refresh");
function tickSince() {
  document.querySelectorAll("[data-since]").forEach((n) => {
    const s = Math.round((Date.now() - new Date(n.dataset.since).getTime()) / 1000);
    n.textContent = s < 60 ? t("il y a {n} s", { n: Math.max(0, s) }) : s < 3600 ? relFmt.format(-Math.floor(s / 60), "minute")
      : s < DAY ? relFmt.format(-Math.floor(s / 3600), "hour") : relFmt.format(-Math.floor(s / DAY), "day");
  });
}
async function refreshStatus() {
  if (!live || document.hidden) return;
  try {
    const res = await fetch(live.dataset.url, { credentials: "same-origin" });
    if (!res.ok) throw new Error(res.status);
    const html = await res.text();
    const openErrors = live.querySelector("details[open]");
    live.innerHTML = html;
    if (openErrors) live.querySelector("details")?.setAttribute("open", "");
    live.classList.remove("flash-update"); void live.offsetWidth; live.classList.add("flash-update");
    liveNote?.classList.remove("stale");
  } catch (e) {
    liveNote?.classList.add("stale");
  }
  tickSince();
}

// ------------------------------------------------------------------ boucle
let shownDay = null;
function loop() {
  const iso = todayIso();
  if (iso !== shownDay) { shownDay = iso; renderHeader(); renderCalendar(); }
  tickTiles();
  tickSky();
  tickQibla();
  tickSince();
}
loop();
setTimeout(() => { loop(); setInterval(loop, 1000); }, 1000 - (Date.now() % 1000));   // aligné sur la seconde
if (live) setInterval(refreshStatus, 20000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { loop(); refreshStatus(); } });
