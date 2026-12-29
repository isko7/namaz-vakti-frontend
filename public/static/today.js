// Page appareil, sous l'en-tête (voir hero.js), préparé une fois la page affichée :
//   - Kıble : boussole réelle (direction de La Mecque, soleil en direct, heure de la Kıble ou prochaine date) ;
//   - calendrier hégirien repliable + jours saints de l'année ;
//   - état de la Raspi rafraîchi toutes les 20 s.
const { t, LOCALE, relFmt, MONTHS, WEEK, DAY, DATA, wall, nowWall, realMs, todayIso, addDays, weekday, human, fmtTime, dateFr, capFirst, dayOf, el,
  hijriOf, eventsOf, evName, evLabel, monthDays, moonPhase, moonSvg, holyDays, inDays, everySecond } = window.vakit;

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
let kible = null;   // calculs de qibla.js
let compass = null, qDay = null, qInfo = null, heading = null;
if (qCard && GEO) qCard.hidden = false;   // sa place est prise tout de suite, son contenu arrive un instant après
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
  const today = kible.qiblaTimes(startMs, GEO.lat, GEO.lon);
  return { iso, startMs, ...today, next: today.face ? null : kible.nextQibla(startMs, GEO.lat, GEO.lon),
    tomorrow: kible.qiblaTimes(startMs + DAY * 1000, GEO.lat, GEO.lon) };
}
function tickQibla() {
  const iso = todayIso();
  if (GEO) {
    const bearing = kible.qiblaBearing(GEO.lat, GEO.lon);
    if (!compass) {
      compass = buildCompass(bearing);
      qDir.innerHTML = t("Direction : <strong>{deg}°</strong> ({card}) · La Mecque à <strong>{km} km</strong>",
        { deg: Math.round(bearing), card: t(kible.cardinal(bearing)), km: Math.round(kible.distanceKm(GEO.lat, GEO.lon)).toLocaleString(LOCALE) }).replace(" km<", "\u00a0km<");
      if (qPhone && "DeviceOrientationEvent" in window && matchMedia("(pointer: coarse)").matches) qPhone.hidden = false;
    }
    if (qDay !== iso) { qDay = iso; qInfo = qiblaDayInfo(iso); }
    const nowMs = Date.now();
    const sp = kible.sunPosition(nowMs, GEO.lat, GEO.lon);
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
if (qCard) {
  import(qCard.dataset.module).then((module) => {
    kible = module;
    const idle = window.requestIdleCallback || ((start) => setTimeout(start, 100));
    idle(() => everySecond(tickQibla), { timeout: 2000 });
  }).catch(() => { qCard.hidden = true; });
}

// ------------------------------------------------------------------ calendrier hégirien (repliable)
const cal = document.getElementById("hijri-cal");
const calGrid = document.getElementById("hijri-grid");
const calTitle = document.getElementById("hijri-title");
const calGreg = document.getElementById("hijri-greg");
const calList = document.getElementById("hijri-list");
const calSummary = document.getElementById("hijri-summary");
let calAnchor = null;   // un jour (ISO) du mois hégirien affiché
let upcoming = null;   // jours saints de l'année
function renderSummary() {
  const today = todayIso(), th = hijriOf(today), next = holyDays(addDays(today, 1), 1)[0];
  upcoming = null;
  calSummary.textContent = [th ? `${MONTHS[th.h[1] - 1]} ${th.h[0]}` : "",
    next ? t("prochain : {name} {when}", { name: evName(next.name), when: inDays(next.i + 1) }) : ""].filter(Boolean).join(" · ");
}
function renderCalendar() {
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
      ...ev.filter((e) => e.type !== "ramazan" || e.day === 1).map((e) => e.type === "kandil" ? t("{name} (le soir)", { name: evName(e.name) }) : evLabel(e, d.iso))].join(" · ");
    const mark = types.includes("kandil") ? "✦" : types.includes("bayram") ? "☪" : "";
    cells.push(`<div class="${cls}" role="gridcell" title="${title}">
      <span class="hc-h">${d.h[2]}</span><span class="hc-g">${dateFr(d.iso, { day: "numeric", month: LOCALE.startsWith("ar") ? "numeric" : "short" })}</span>
      <span class="hc-moon">${moonSvg(moonPhase(realMs(wall(d.iso, "21:00"))), 12)}</span>${mark ? `<span class="hc-mark">${mark}</span>` : ""}</div>`);
  }
  calGrid.innerHTML = head + cells.join("");
  // Liste des jours saints de l'année.
  upcoming ||= holyDays(today);
  calList.innerHTML = upcoming.slice(0, 14).map((u) => `<li class="${u.type}">
      <span class="hl-name">${evName(u.name)}</span>
      <span class="hl-date">${capFirst(dateFr(u.iso, { weekday: "short", day: "numeric", month: "long", year: "numeric" }))}${u.evening ? ` ${t("(le soir)")}` : ""}${u.exact ? "" : " ≈"}</span>
      <span class="hl-in">${inDays(u.i)}</span></li>`).join("");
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
  cal.addEventListener("toggle", () => { if (cal.open) renderCalendar(); });
  let day = null;
  everySecond(() => {
    if (day === todayIso()) return;
    day = todayIso();
    renderSummary();
    if (cal.open) renderCalendar();
  });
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
    live.querySelectorAll("template[data-live]").forEach((block) => {   // pastille de l'en-tête
      document.getElementById(block.dataset.live)?.replaceChildren(block.content);
      block.remove();
    });
    if (openErrors) live.querySelector("details")?.setAttribute("open", "");
    live.classList.remove("flash-update"); void live.offsetWidth; live.classList.add("flash-update");
    liveNote?.classList.remove("stale");
  } catch (e) {
    liveNote?.classList.add("stale");
  }
  tickSince();
}
if (live) {
  everySecond(tickSince);
  setInterval(refreshStatus, 20000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshStatus(); });
}
