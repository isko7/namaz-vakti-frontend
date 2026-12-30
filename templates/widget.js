// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: teal; icon-glyph: moon;

// Namaz Vakti : widget pour iPhone et iPad, dans l'appli gratuite Scriptable. Mode d'emploi : https://namaz-vakti.kilinc.fr/appli
// Le script se met à jour tout seul, une fois par jour : inutile de le modifier ici.
const VERSION = "__VERSION__";
const SITE = "https://namaz-vakti.kilinc.fr";
const PRAYERS = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];
const SOON = 45 * 60, URGENT = 10 * 60;                       // s : orange, rouge (comme public/static/hero.js)
const COLORS = { normal: "#ffffff", soon: "#ffb547", urgent: "#ff6b6b" };
const HALO = 4;                                               // points autour du bloc, pour le halo rouge
const HOUR = 3600 * 1000;

const TEXTS = {
  fr: { ezan: "avant l'ezan", sunrise: "avant le lever du soleil", then: "puis", waiting: "Horaires en attente du réseau.", city: "Choisis ta ville",
    first: "Ouvre Scriptable et lance ce script pour choisir ta ville.", small: "Voir le petit widget", medium: "Voir le widget moyen", change: "Changer de ville",
    close: "Fermer", unknown: "Ville inconnue :", offline: "Pas de connexion. Réessaie dans un moment.",
    ready: "C'est prêt. Pose maintenant le widget Scriptable sur ton écran d'accueil, puis choisis ce script." },
  tr: { ezan: "ezana kalan", sunrise: "güneşe kalan", then: "sonra", waiting: "Vakitler için bağlantı bekleniyor.", city: "Şehrini seç",
    first: "Scriptable'ı aç ve şehrini seçmek için bu betiği çalıştır.", small: "Küçük widget'ı gör", medium: "Orta widget'ı gör", change: "Şehri değiştir",
    close: "Kapat", unknown: "Bilinmeyen şehir:", offline: "Bağlantı yok. Birazdan tekrar dene.",
    ready: "Hazır. Şimdi ana ekranına Scriptable widget'ını ekle, sonra bu betiği seç." },
  en: { ezan: "until the adhan", sunrise: "until sunrise", then: "then", waiting: "Waiting for a connection.", city: "Choose your city",
    first: "Open Scriptable and run this script to choose your city.", small: "See the small widget", medium: "See the medium widget", change: "Change city",
    close: "Close", unknown: "Unknown city:", offline: "No connection. Try again in a moment.",
    ready: "All set. Now add the Scriptable widget to your home screen, then choose this script." },
  es: { ezan: "para el adhan", sunrise: "para el amanecer", then: "luego", waiting: "Esperando conexión.", city: "Elige tu ciudad",
    first: "Abre Scriptable y ejecuta este script para elegir tu ciudad.", small: "Ver el widget pequeño", medium: "Ver el widget mediano", change: "Cambiar de ciudad",
    close: "Cerrar", unknown: "Ciudad desconocida:", offline: "Sin conexión. Inténtalo de nuevo en un momento.",
    ready: "Listo. Ahora añade el widget de Scriptable a tu pantalla de inicio y elige este script." },
  de: { ezan: "bis zum Adhan", sunrise: "bis Sonnenaufgang", then: "danach", waiting: "Warten auf Verbindung.", city: "Wähle deine Stadt",
    first: "Öffne Scriptable und starte dieses Skript, um deine Stadt zu wählen.", small: "Kleines Widget ansehen", medium: "Mittleres Widget ansehen", change: "Stadt ändern",
    close: "Schließen", unknown: "Unbekannte Stadt:", offline: "Keine Verbindung. Versuche es gleich noch einmal.",
    ready: "Fertig. Füge jetzt das Scriptable-Widget zum Home-Bildschirm hinzu und wähle dieses Skript." },
  ar: { ezan: "حتى الأذان", sunrise: "حتى الشروق", then: "ثم", waiting: "بانتظار الاتصال.", city: "اختر مدينتك",
    first: "افتح Scriptable وشغّل هذا السكربت لاختيار مدينتك.", small: "عرض الأداة الصغيرة", medium: "عرض الأداة المتوسطة", change: "تغيير المدينة",
    close: "إغلاق", unknown: "مدينة غير معروفة:", offline: "لا يوجد اتصال. حاول مجددًا بعد قليل.",
    ready: "جاهز. أضف الآن أداة Scriptable إلى الشاشة الرئيسية ثم اختر هذا السكربت." },
};
const LANG = Device.preferredLanguages().map((l) => l.slice(0, 2)).find((l) => TEXTS[l]) || "fr";
const T = TEXTS[LANG];
const LOCALE = { fr: "fr-FR", tr: "tr-TR", en: "en-GB", es: "es-ES", de: "de-DE", ar: "ar-u-ca-gregory-nu-latn" }[LANG];

// ---------------------------------------------------------------- ce qui est gardé sur le téléphone
const files = FileManager.local();
const STORE = files.joinPath(files.documentsDirectory(), "namaz-vakti.json");
let store = { city: 0, cities: [], citiesAt: 0, checked: 0, times: {} };
try { if (files.fileExists(STORE)) store = { ...store, ...JSON.parse(files.readString(STORE)) }; } catch (e) { /* fichier abîmé : on repart de zéro */ }
const save = () => files.writeString(STORE, JSON.stringify(store));

async function ask(path) {
  const req = new Request(SITE + path);
  req.timeoutInterval = 10;
  const text = await req.loadString();
  if (req.response.statusCode !== 200) throw new Error(`HTTP ${req.response.statusCode}`);
  return text;
}

async function loadCities(force) {
  if (!force && store.cities.length && Date.now() - store.citiesAt < 20 * HOUR) return;
  const { cities } = JSON.parse(await ask("/api/times"));
  if (cities.length) { store.cities = cities; store.citiesAt = Date.now(); save(); }
}

/** Horaires d'une ville : ceux du téléphone s'ils datent de moins de 20 h, sinon ceux du site. Sans réseau, les derniers reçus. */
async function timesOf(id) {
  const kept = store.times[id];
  if (kept && kept.data.lang === LANG && Date.now() - kept.at < 20 * HOUR) return kept.data;
  try {
    const data = JSON.parse(await ask(`/api/times/${id}?lang=${LANG}`));
    if (data.days.length) { store.times[id] = { at: Date.now(), data }; save(); return data; }
  } catch (e) { console.log(`Horaires : ${e}`); }
  return kept ? kept.data : null;
}

/** Nouvelle version du script, une fois par jour. Elle sert à partir du prochain passage. */
async function update() {
  if (Date.now() - store.checked < 20 * HOUR) return;
  try {
    const code = await ask("/api/widget.js");
    const version = /^const VERSION = "([0-9a-f]{10})";$/m.exec(code);
    if (!version || !code.trimEnd().endsWith("// fin")) return;     // réponse incomplète : on garde la version actuelle
    if (version[1] !== VERSION) {
      const fm = files.isFileStoredIniCloud(module.filename) ? FileManager.iCloud() : files;
      fm.writeString(module.filename, code);
    }
    store.checked = Date.now();
    save();
  } catch (e) { console.log(`Mise à jour : ${e}`); }
}

const plain = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ı/g, "i").toLowerCase().trim();

// ---------------------------------------------------------------- compte à rebours : mêmes règles que hero.js
function stateOf(data, now) {
  const all = data.days.flatMap((day) => PRAYERS.map((p) => ({ p, day, at: day.at[p], time: day.times[p] })));
  const i = all.findIndex((m) => m.at > now);
  if (i < 0) return null;
  const next = all[i], before = i ? all[i - 1].at : next.at - 7200, left = next.at - now;
  return {
    data, now, next, after: all[i + 1],
    level: left <= URGENT ? "urgent" : left <= SOON ? "soon" : "normal",
    progress: Math.min(1, Math.max(0, (now - before) / (next.at - before))),
    // Ce qu'iOS n'écrit pas : il affiche 7:12 ou 1:08:55, on veut toujours hh:mm:ss.
    zeros: left > 10 * 3600 ? "" : left > 3600 ? "0" : left > 600 ? "00:" : "00:0",
    change: [next.at - 10 * 3600, next.at - 3600, next.at - SOON, next.at - URGENT, next.at].find((t) => t > now),
    sun: sunAt(data, now, next),
  };
}

/** Hauteur du soleil, de -1 à 1. */
function sunAt(data, now, next) {
  const t = (data.days.filter((d) => d.at.fajr <= now).pop() || next.day).at;
  const asr = 90 * (1 - (t.asr - t.dhuhr) / (t.maghrib - t.dhuhr));
  const list = [[t.isha - 86400, 335], [t.fajr, 205], [t.sunrise, 180], [t.dhuhr, 90], [t.asr, asr], [t.maghrib, 0], [t.isha, -25], [t.fajr + 86400, -155]];
  const i = list.findIndex(([at]) => at > now);
  let angle = i < 0 ? -155 : 335;
  if (i > 0) { const [t0, a0] = list[i - 1], [t1, a1] = list[i]; angle = a0 + ((a1 - a0) * (now - t0)) / (t1 - t0); }
  return Math.sin((angle * Math.PI) / 180);
}

const SKY = [[-1, "#081227", "#16244a"], [-0.3, "#0d1a3a", "#1f2f5c"], [-0.08, "#2b2a5e", "#9b5470"], [0.05, "#3d5d9c", "#f0a46a"], [0.25, "#2f6cb0", "#7db8e4"], [1, "#2a66ad", "#6cb0e2"]];
const mix = (a, b, t) => {
  const [pa, pb] = [a, b].map((c) => c.match(/\w\w/g).map((h) => parseInt(h, 16)));
  return "#" + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, "0")).join("");
};
function skyAt(sun) {
  const i = Math.max(1, SKY.findIndex(([s]) => sun <= s)), [s0, t0, b0] = SKY[i - 1], [s1, t1, b1] = SKY[i];
  const t = Math.min(1, Math.max(0, (sun - s0) / (s1 - s0)));
  return [mix(t0, t1, t), mix(b0, b1, t)];
}

// ---------------------------------------------------------------- dessins
function canvas(w, h) {
  const c = new DrawContext();
  c.size = new Size(w, h);
  c.opaque = false;
  c.respectScreenScale = true;
  return c;
}

/** Ciel, étoiles et mosquée. x : bord gauche de la mosquée, y : son pied, width : sa largeur. */
function sky(state, w, h, x, y, width) {
  const c = canvas(w, h), [top, bottom] = skyAt(state.sun);
  for (let i = 0; i < h; i++) {
    c.setFillColor(new Color(mix(top, bottom, i / h)));
    c.fillRect(new Rect(0, i, w, 2));
  }
  const night = Math.min(1, Math.max(0, (-state.sun - 0.05) / 0.25));
  if (night) {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    c.setFillColor(new Color("#ffffff", night * 0.65));
    for (let i = 0; i < (w * h) / 1400; i++) {
      const sx = rnd() * w, sy = rnd() * h * 0.7, r = rnd() < 0.15 ? 1.1 : 0.6;
      c.fillEllipse(new Rect(sx - r, sy - r, 2 * r, 2 * r));
    }
  }
  const k = width / 118, px = (n) => x + (59 + n) * k, py = (n) => y + n * k, at = (a, b) => new Point(px(a), py(b));
  const rect = (path, a, b, a2, b2) => path.addRect(new Rect(px(a), py(b), (a2 - a) * k, (b2 - b) * k));
  c.setFillColor(new Color(mix(top, "#060d20", 0.55), 0.63));
  const shape = new Path();
  rect(shape, -48, -20, 48, 0);
  shape.move(at(-26, -20));                                   // coupole : deux quarts de cercle
  shape.addCurve(at(0, -46), at(-26, -34.36), at(-14.36, -46));
  shape.addCurve(at(26, -20), at(14.36, -46), at(26, -34.36));
  shape.closeSubpath();
  rect(shape, -1.5, -58, 1.5, -46);
  for (const m of [-54, 54]) {
    rect(shape, m - 4, -62, m + 4, 0);
    shape.move(at(m - 5, -62)); shape.addLine(at(m, -74)); shape.addLine(at(m + 5, -62)); shape.closeSubpath();
  }
  shape.addEllipse(new Rect(px(-3.5), py(-65.5), 7 * k, 7 * k));
  c.addPath(shape);
  c.fillPath();
  return c.getImage();
}

/** Bloc du compte à rebours, avec HALO points de marge. Le contour part du haut, au milieu, et avance dans le sens horaire. */
function box(state, w, h) {
  const c = canvas(w + 2 * HALO, h + 2 * HALO), o = HALO;
  const fill = (rect, r, color) => { const p = new Path(); p.addRoundedRect(rect, r, r); c.addPath(p); c.setFillColor(color); c.fillPath(); };
  const twilight = state.sun > -0.25 && state.sun < 0.25;    // bas du ciel orange : bloc plus sombre pour rester lisible
  fill(new Rect(o, o, w, h), 14, new Color("#060e22", twilight ? 0.6 : 0.42));
  const edge = new Path();
  edge.addRoundedRect(new Rect(o + 0.5, o + 0.5, w - 1, h - 1), 13.5, 13.5);
  c.addPath(edge); c.setStrokeColor(new Color("#ffffff", 0.14)); c.setLineWidth(1); c.strokePath();
  if (state.progress < 0.005) return c.getImage();

  const i = 1.5, r = 12.5, x0 = o + i, y0 = o + i, x1 = o + w - i, y1 = o + h - i, arc = (Math.PI * r) / 2, mid = o + w / 2;
  const line = (ax, ay, bx, by) => ({ len: Math.hypot(bx - ax, by - ay), at: (t) => [ax + (bx - ax) * t, ay + (by - ay) * t] });
  const turn = (cx, cy, from) => ({ len: arc, at: (t) => { const a = from + (Math.PI / 2) * t; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; } });
  const parts = [line(mid, y0, x1 - r, y0), turn(x1 - r, y0 + r, -Math.PI / 2), line(x1, y0 + r, x1, y1 - r), turn(x1 - r, y1 - r, 0),
    line(x1 - r, y1, x0 + r, y1), turn(x0 + r, y1 - r, Math.PI / 2), line(x0, y1 - r, x0, y0 + r), turn(x0 + r, y0 + r, Math.PI), line(x0 + r, y0, mid, y0)];
  let left = parts.reduce((sum, p) => sum + p.len, 0) * state.progress;
  const points = [parts[0].at(0)];
  for (const part of parts) {
    const n = Math.max(1, Math.ceil(Math.min(left, part.len)));
    for (let s = 1; s <= n; s++) points.push(part.at((Math.min(left, part.len) / part.len) * (s / n)));
    left -= part.len;
    if (left <= 0) break;
  }
  const stroke = (width, alpha) => {
    const path = new Path(), color = new Color(COLORS[state.level], alpha);
    points.forEach(([x, y], n) => (n ? path.addLine(new Point(x, y)) : path.move(new Point(x, y))));
    c.addPath(path); c.setStrokeColor(color); c.setLineWidth(width); c.strokePath();
    if (alpha < 1) return;
    c.setFillColor(color);                                    // bouts arrondis
    for (const [x, y] of [points[0], points[points.length - 1]]) c.fillEllipse(new Rect(x - width / 2, y - width / 2, width, width));
  };
  if (state.level === "urgent") for (const [width, alpha] of [[9, 0.12], [7, 0.18], [5, 0.25]]) stroke(width, alpha);
  stroke(3, 1);
  return c.getImage();
}

// ---------------------------------------------------------------- widgets
// Tailles (petit, largeur du moyen) selon la hauteur de l'écran : iOS ne les donne pas aux scripts.
const SIZES = [[956, 170, 364], [932, 170, 364], [926, 170, 364], [912, 170, 364], [896, 169, 360], [874, 158, 338], [852, 158, 338], [844, 158, 338], [812, 155, 329], [736, 157, 348], [667, 148, 321], [0, 141, 292]];
function sizes() {
  const s = Device.screenSize(), tall = Math.max(s.width, s.height);
  if (Device.isPad()) return tall >= 1366 ? [170, 379] : [155, 342];
  return SIZES.find(([h]) => tall >= h).slice(1);
}

function text(parent, value, size, { bold, color = "#ffffff", alpha = 1 } = {}) {
  const t = parent.addText(String(value));
  t.font = bold ? Font.boldSystemFont(size) : Font.systemFont(size);
  t.textColor = new Color(color, alpha);
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.5;
  return t;
}

/** Compte à rebours en hh:mm:ss, qu'iOS fait avancer chaque seconde. left : marge à gauche, room : place pour le texte. */
function timer(parent, state, size, color, left, room) {
  const row = parent.addStack(), font = Font.boldSystemFont(size);
  if (left) row.addSpacer(left);
  if (state.zeros) {
    const zeros = row.addText(state.zeros);
    zeros.font = font; zeros.textColor = color; zeros.lineLimit = 1;
  }
  const rest = row.addStack();                                // un compte à rebours prend toute la place : on la limite
  rest.size = new Size(room - DIGITS[state.zeros] * size, Math.ceil(size * 1.25));
  const date = rest.addDate(new Date(state.next.at * 1000));
  date.applyTimerStyle();
  date.font = font; date.textColor = color; date.lineLimit = 1; date.minimumScaleFactor = 0.6;
  date.leftAlignText();                                       // collé aux zéros
}
const DIGITS = { "": 0, "0": 0.65, "00:": 1.6, "00:0": 2.25 };  // largeur des zéros, en part de la taille du texte ; 4.5 pour 00:00:00

function countdown(parent, state, w, h, size, label) {
  const stack = parent.addStack();
  stack.size = new Size(w + 2 * HALO, h + 2 * HALO);
  stack.backgroundImage = box(state, w, h);
  stack.layoutVertically();
  stack.addSpacer();
  const left = (w + 2 * HALO - 4.5 * size) / 2;
  timer(stack, state, size, new Color(COLORS[state.level]), left, 4.5 * size + left - HALO);
  if (label) {
    const row = stack.addStack();
    row.addSpacer();
    text(row, label, 11.5, { alpha: 0.9 });
    row.addSpacer();
  }
  stack.addSpacer();
}

function small(widget, state) {
  const [w] = sizes(), { next, data } = state;
  widget.backgroundImage = sky(state, w, w, w - 66, w - 52, 52);
  widget.setPadding(12, 6, 6, 6);
  const top = widget.addStack();
  top.layoutVertically();
  top.setPadding(0, 8, 0, 0);
  text(top, data.city.name, 12, { alpha: 0.92 });
  text(top, data.names[next.p], 15);
  text(top, next.time, 28, { bold: true });
  widget.addSpacer();
  countdown(widget, state, w - 20, 36, 21);
}

function medium(widget, state) {
  const [h, w] = sizes(), { next, data, now } = state, { day } = next;
  widget.backgroundImage = w < 325 ? sky(state, w, h, w - 200, h - 63, 42) : sky(state, w, h, w - 224, h - 63, 64);
  widget.setPadding(12, 12, 11, 12);
  const top = widget.addStack();
  top.setPadding(0, 4, 0, 4);
  text(top, data.city.name, 13, { bold: true });
  top.addSpacer();
  const date = new Date(`${day.date}T12:00:00Z`).toLocaleDateString(LOCALE, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  text(top, date.charAt(0).toUpperCase() + date.slice(1) + (day.hijri_short ? ` · ${day.hijri_short}` : ""), 13);
  widget.addSpacer();

  const middle = widget.addStack();
  middle.centerAlignContent();
  const left = middle.addStack();
  left.layoutVertically();
  left.setPadding(0, 4, 0, 0);
  text(left, data.names[next.p], 15);
  text(left, next.time, w < 325 ? 28 : 33, { bold: true });
  middle.addSpacer();
  countdown(middle, state, 136, 56, 25, next.p === "sunrise" ? T.sunrise : T.ezan);
  widget.addSpacer();

  const row = widget.addStack(), cell = (w - 32) / 6;
  row.backgroundColor = new Color("#0c2044", 0.55);
  row.cornerRadius = 12;
  row.setPadding(4, 4, 4, 4);
  for (const p of LANG === "ar" ? [...PRAYERS].reverse() : PRAYERS) {
    const c = row.addStack(), on = p === next.p, style = on ? { color: "#1f4f8c" } : { alpha: day.at[p] <= now ? 0.62 : 1 };
    c.layoutVertically();
    c.size = new Size(cell, 37);
    c.cornerRadius = 8;
    if (on) c.backgroundColor = new Color("#ffffff");
    c.addSpacer();
    for (const [value, size, bold] of [[data.names[p], 11, false], [day.times[p], 13, true]]) {
      const line = c.addStack();
      line.addSpacer(); text(line, value, size, { ...style, bold }); line.addSpacer();
    }
    c.addSpacer();
  }
}

/** Écran verrouillé : iOS impose une seule couleur. */
function lock(widget, state, family) {
  const { next, after, data } = state, name = data.names[next.p];
  if (family === "accessoryInline") { widget.addText(`${name} ${next.time}`); return; }
  if (family === "accessoryCircular") {
    widget.addAccessoryWidgetBackground = true;
    for (const [value, bold] of [[name, false], [next.time, true]]) { const t = text(widget, value, bold ? 15 : 11, { bold }); t.centerAlignText(); }
    return;
  }
  text(widget, `${name} · ${next.time}`, 13, { bold: true });
  timer(widget, state, 23, Color.white(), 0, 150);
  if (after) text(widget, `${T.then} ${data.names[after.p]} ${after.time}`, 12, { alpha: 0.88 });
}

function message(value) {
  const widget = new ListWidget();
  widget.backgroundColor = new Color("#16244a");
  const t = widget.addText(value);
  t.font = Font.systemFont(13);
  t.textColor = Color.white();
  t.minimumScaleFactor = 0.6;
  widget.refreshAfterDate = new Date(Date.now() + 10 * 60 * 1000);
  return widget;
}

async function build(family, wanted) {
  let id = store.city;
  if (wanted) {                                               // « Paramètre » du widget : une autre ville
    const find = () => store.cities.find((c) => plain(c.name) === plain(wanted));
    if (!find()) await loadCities(true).catch(() => { /* sans réseau : villes déjà connues */ });
    if (!find()) return message(store.cities.length ? `${T.unknown} ${wanted}\n${store.cities.map((c) => c.name).join(", ")}` : T.waiting);
    id = find().id;
  }
  if (!id) return message(T.first);
  const data = await timesOf(id), state = data && stateOf(data, Math.floor(Date.now() / 1000));
  if (!state) return message(T.waiting);
  const widget = new ListWidget();
  widget.url = SITE;
  if (family.startsWith("accessory")) lock(widget, state, family);
  else if (family === "small") small(widget, state);
  else medium(widget, state);
  // Prochain changement de couleur ou d'horaire ; sinon toutes les 45 min pour le contour. iOS reste libre de le faire plus tard.
  widget.refreshAfterDate = new Date(Math.min(state.change * 1000 + 1000, Date.now() + 45 * 60 * 1000));
  return widget;
}

// ---------------------------------------------------------------- dans Scriptable
async function choose() {
  try { await loadCities(true); } catch (e) { console.log(`Villes : ${e}`); }
  if (!store.cities.length) return tell(T.offline);
  const sheet = new Alert();
  sheet.title = T.city;
  store.cities.forEach((c) => sheet.addAction(c.name));
  sheet.addCancelAction(T.close);
  const i = await sheet.presentSheet();
  if (i < 0) return false;
  store.city = store.cities[i].id;
  save();
  await timesOf(store.city);
  return true;
}

async function tell(value) {
  const box = new Alert();
  box.title = "Namaz Vakti";
  box.message = value;
  box.addAction("OK");
  await box.presentAlert();
  return false;
}

async function menu() {
  if (!store.city) { if (await choose()) await tell(T.ready); return; }
  const sheet = new Alert(), city = store.cities.find((c) => c.id === store.city);
  sheet.title = `Namaz Vakti${city ? ` · ${city.name}` : ""}`;
  [T.small, T.medium, T.change].forEach((label) => sheet.addAction(label));
  sheet.addCancelAction(T.close);
  const i = await sheet.presentSheet();
  if (i === 0) await (await build("small")).presentSmall();
  if (i === 1) await (await build("medium")).presentMedium();
  if (i === 2) await choose();
}

if (config.runsInWidget || config.runsInAccessoryWidget) {
  Script.setWidget(await build(config.widgetFamily || "small", (args.widgetParameter || "").trim()));
} else await menu();
await update();
Script.complete();
// fin
