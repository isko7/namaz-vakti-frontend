// Page appareil : tout ce qui vit en temps réel (heure de Paris).
//   - horloge + date hégirienne + phase de la lune (calculée ici, sans image externe) ;
//   - compte à rebours : prochain ezan, ou « İftar dans … » / « Sahur jusqu'à … » pendant le Ramazan ;
//   - bandeau des jours saints (Kandil, Bayram, Ramazan) ;
//   - arc du soleil : le soleil (ou la lune) avance entre les horaires, le ciel change de couleur ;
//   - boussole de la Kıble : le soleil s'aligne sur la Kaaba à l'heure de la Kıble ;
//   - état de la Raspi rafraîchi toutes les 20 s.
// Les dates hégiriennes viennent de Diyanet (7 jours) ; au-delà, estimation par le calendrier hégirien
// du navigateur, recalée sur Diyanet.
(() => {
  const dataEl = document.getElementById("today-data");
  const DATA = dataEl ? JSON.parse(dataEl.textContent) : null;
  const TZ = (DATA && DATA.tz) || document.documentElement.dataset.tz || "Europe/Paris";
  const PRAYERS = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];
  const NAMES = { fajr: "İmsak", sunrise: "Güneş", dhuhr: "Öğle", asr: "İkindi", maghrib: "Akşam", isha: "Yatsı" };
  const MONTHS = ["Muharrem", "Safer", "Rebiülevvel", "Rebiülahir", "Cemaziyelevvel", "Cemaziyelahir",
    "Recep", "Şaban", "Ramazan", "Şevval", "Zilkade", "Zilhicce"];
  const DAY = 86400;
  const SVGNS = "http://www.w3.org/2000/svg";

  // ------------------------------------------------------------------ temps « mural » de Paris
  // On compte en secondes depuis 1970 en traitant l'heure de Paris comme si c'était UTC :
  // les écarts entre deux horaires restent justes et on évite tout souci de fuseau.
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
  const addDays = (iso, n) => new Date(wall(iso) * 1000 + n * DAY * 1000).toISOString().slice(0, 10);
  const weekday = (iso) => new Date(wall(iso) * 1000).getUTCDay();   // 0 = dimanche, 4 = jeudi, 5 = vendredi
  const pad = (n) => String(Math.floor(n)).padStart(2, "0");
  const hms = (s) => { s = Math.max(0, Math.floor(s)); return `${pad(s / 3600)}:${pad((s % 3600) / 60)}:${pad(s % 60)}`; };
  const human = (s) => {
    s = Math.max(0, Math.round(s / 60)) * 60;
    const d = Math.floor(s / DAY), h = Math.floor((s % DAY) / 3600), m = Math.floor((s % 3600) / 60);
    return [d ? `${d} j` : "", h ? `${h} h` : "", !d && m ? `${pad(m)} min`.replace(/^0/, "") : ""].filter(Boolean).join(" ") || "moins d'une minute";
  };
  const dateFr = (iso, opts = { weekday: "long", day: "numeric", month: "long" }) =>
    new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", ...opts }).format(new Date(wall(iso) * 1000));
  const days = DATA ? DATA.days : [];
  const dayOf = (iso) => days.find((d) => d.date === iso);
  const at = (iso, prayer) => { const d = dayOf(iso); return d && d.times[prayer] ? wall(iso, d.times[prayer]) : null; };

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
    const p = Object.fromEntries(islamicFmt.formatToParts(new Date(wall(iso) * 1000 + 12 * 3600 * 1000)).map((x) => [x.type, x.value]));
    return [parseInt(p.year || p.relatedYear, 10), parseInt(p.month, 10), parseInt(p.day, 10)];
  };
  const same = (a, b) => a && b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  // Décalage (en jours) entre le calendrier du navigateur et celui de Diyanet.
  const offset = (() => {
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
  const hijriText = (iso) => {
    const d = dayOf(iso);
    if (d && d.hijri_long) return d.hijri_long;
    const x = hijriOf(iso);
    return x ? `${x.h[2]} ${MONTHS[x.h[1] - 1]} ${x.h[0]}` : "";
  };
  // Mêmes règles que le serveur (namaz/hijri.py).
  const eventsOf = (iso) => {
    const d = dayOf(iso);
    if (d && d.hijri) return d.events || [];
    const x = hijriOf(iso), n = hijriOf(addDays(iso, 1));
    if (!x) return [];
    const [y, m, dd] = x.h, nx = n && n.h;
    const ev = [];
    const kandils = { "3-11": "Mevlid Kandili", "7-26": "Miraç Kandili", "8-14": "Berat Kandili", "9-26": "Kadir Gecesi" };
    if (kandils[`${m}-${dd}`]) ev.push({ type: "kandil", name: kandils[`${m}-${dd}`] });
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

  // ------------------------------------------------------------------ phase de la lune
  const moonPhase = (date = new Date()) => {
    const synodic = 29.530588853;
    const ref = Date.UTC(2000, 0, 6, 18, 14) / 1000;   // nouvelle lune de référence
    return (((date.getTime() / 1000 - ref) / DAY / synodic) % 1 + 1) % 1;   // 0 = nouvelle, 0,5 = pleine
  };
  // Dessin : disque sombre + partie éclairée (côté droit quand elle croît, gauche quand elle décroît).
  function moonSvg(phase, size = 18) {
    const r = 10, c = 12;
    const k = Math.cos(2 * Math.PI * phase);
    const rx = Math.abs(k) * r;
    const waxing = phase < 0.5;
    const outer = waxing ? 1 : 0;
    const inner = waxing ? (k > 0 ? 0 : 1) : (k > 0 ? 1 : 0);
    const lit = `M${c} ${c - r} A${r} ${r} 0 0 ${outer} ${c} ${c + r} A${rx} ${r} 0 0 ${inner} ${c} ${c - r}Z`;
    const pct = Math.round(((1 - k) / 2) * 100);
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" class="moon-svg" role="img" aria-label="Lune éclairée à ${pct} %">
      <circle cx="${c}" cy="${c}" r="${r}" class="moon-dark"/><path d="${lit}" class="moon-lit"/></svg>`;
  }

  // ------------------------------------------------------------------ horloge
  const ncTime = document.getElementById("nc-time");
  const ncDate = document.getElementById("nc-date");
  const ncMoon = document.getElementById("nc-moon");
  const ncHijri = document.getElementById("nc-hijri-text");
  const timeFmt = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  let lastDay = null;
  function tickClock() {
    if (!ncTime) return;
    const t = timeFmt.format(new Date());
    ncTime.innerHTML = `${t.slice(0, 5)}<span class="sec">:${t.slice(6, 8)}</span>`;
    const iso = todayIso();
    if (iso !== lastDay) {   // une fois par jour suffit pour la date, l'hégirien et la lune
      lastDay = iso;
      ncDate.textContent = dateFr(iso);
      const x = hijriOf(iso);
      ncHijri.textContent = hijriText(iso) + (x && !x.exact ? " (≈)" : "");
      const ph = moonPhase();
      ncMoon.innerHTML = moonSvg(ph);
      ncMoon.title = ["Nouvelle lune", "Premier croissant", "Premier quartier", "Lune gibbeuse croissante", "Pleine lune",
        "Lune gibbeuse décroissante", "Dernier quartier", "Dernier croissant"][Math.round(ph * 8) % 8];
    }
  }

  // ------------------------------------------------------------------ compte à rebours (normal / Ramazan)
  const cd = document.getElementById("countdown");
  const cdLabel = document.getElementById("cd-label");
  const cdClock = document.getElementById("cd-clock");
  const cdSub = document.getElementById("cd-sub");
  function nextEzan(now) {
    for (const d of days) for (const p of ["fajr", "dhuhr", "asr", "maghrib", "isha"]) {
      const t = at(d.date, p);
      if (t && t > now) return { iso: d.date, p, t, file: (d.files || {})[p] };
    }
    return null;
  }
  function tickCountdown() {
    if (!cd) return;
    const now = nowWall();
    const iso = todayIso();
    const tomorrow = addDays(iso, 1);
    const fajr = at(iso, "fajr"), maghrib = at(iso, "maghrib"), fajrTomorrow = at(tomorrow, "fajr");
    let label, target, sub = "", mode = "";
    const fast = fajr && maghrib ? maghrib - fajr : 0;
    if (isRamazan(iso) && fajr && now < fajr) {
      mode = "sahur"; target = fajr;
      label = `Sahur jusqu'à <strong>${dayOf(iso).times.fajr}</strong>`;
      sub = `Ramazan, ${ramazanDay(iso)}e jour · ${human(fast)} de jeûne`;
    } else if (isRamazan(iso) && maghrib && now < maghrib) {
      mode = "iftar"; target = maghrib;
      label = `<strong>İftar</strong> dans`;
      sub = `à ${dayOf(iso).times.maghrib} · ${human(fast)} de jeûne · ${ramazanDay(iso)}e jour`;
    } else if (isRamazan(tomorrow) && fajrTomorrow && now < fajrTomorrow && (!maghrib || now >= maghrib)) {
      mode = "sahur"; target = fajrTomorrow;
      label = `Sahur jusqu'à <strong>${dayOf(tomorrow).times.fajr}</strong>`;
      sub = ramazanDay(tomorrow) === 1 ? "Le Ramazan commence demain · Hayırlı Ramazanlar" : "Hayırlı iftarlar";
    }
    if (!mode) {
      const n = nextEzan(now);
      if (!n) { cd.hidden = true; return; }
      target = n.t;
      label = `Prochain ezan · <strong>${NAMES[n.p]}</strong> à <strong>${dayOf(n.iso).times[n.p]}</strong>`;
      sub = n.file ? `♪ ${n.file}` : "";
    }
    const left = target - now;
    if (cdLabel.innerHTML !== label) cdLabel.innerHTML = label;
    const d = Math.floor(left / DAY);
    cdClock.textContent = (d ? `${d} j ` : "") + hms(left % DAY);
    cdSub.textContent = sub;
    cd.classList.toggle("ramazan", !!mode);
    cd.classList.toggle("urgent", left <= 10 * 60);
    cd.classList.toggle("soon", left > 10 * 60 && left <= 45 * 60);
  }

  // ------------------------------------------------------------------ bandeau des jours saints
  const banner = document.getElementById("holy-banner");
  const ICONS = { kandil: "✦", bayram: "☪", arife: "☪", ramazan: "☾", yilbasi: "✧", asure: "✧" };
  let bannerItems = [];
  function computeBanner() {
    const iso = todayIso();
    const items = [];
    for (const e of eventsOf(iso)) {
      if (e.type === "kandil") items.push({ icon: ICONS.kandil, html: `<strong>Ce soir : ${e.name}</strong> · Kandiliniz mübarek olsun`, cls: "kandil" });
      else if (e.type === "bayram") items.push({ icon: ICONS.bayram, html: `<strong>Bugün ${e.name}</strong> · Bayramınız mübarek olsun`, cls: "bayram" });
      else if (e.type === "arife") items.push({ icon: ICONS.arife, html: `<strong>Aujourd'hui : ${e.name}</strong>`, cls: "bayram" });
      else if (e.type === "ramazan") {
        const f = at(iso, "fajr"), m = at(iso, "maghrib");
        items.push({ icon: ICONS.ramazan, html: `<strong>${e.name}</strong>${f && m ? ` · ${human(m - f)} de jeûne aujourd'hui` : ""} · Hayırlı Ramazanlar`, cls: "ramazan" });
      } else items.push({ icon: ICONS[e.type] || "✧", html: `<strong>Aujourd'hui : ${e.name}</strong>`, cls: "info" });
    }
    // À venir : prochaine nuit sainte, début du Ramazan, prochain Bayram (compte à rebours en direct).
    let kandil = null, bayram = null, ramazanStart = null;
    for (let i = 1; i <= 400 && !(kandil && bayram && ramazanStart); i++) {
      const d = addDays(iso, i);
      const ev = eventsOf(d);
      if (!kandil && i <= 45) { const k = ev.find((e) => e.type === "kandil"); if (k) kandil = { d, i, name: k.name }; }
      if (!ramazanStart && ev.some((e) => e.type === "ramazan" && e.day === 1) && !isRamazan(iso)) ramazanStart = { d, i };
      if (!bayram) { const b = ev.find((e) => e.type === "bayram" && /\(1\. gün\)/.test(e.name)); if (b) bayram = { d, i, name: b.name.replace(/ \(1\. gün\)/, "") }; }
    }
    const approx = (d) => (dayOf(d) && dayOf(d).hijri ? "" : " (date estimée)");
    if (kandil && !items.some((x) => x.cls === "kandil")) {
      items.push({ icon: ICONS.kandil, html: `Prochaine nuit sainte : <strong>${kandil.name}</strong>, ${dateFr(kandil.d)} au soir · dans ${kandil.i} j${approx(kandil.d)}`, cls: "kandil soft", at: wall(kandil.d) });
    }
    if (ramazanStart && ramazanStart.i <= 60) {
      items.push({ icon: ICONS.ramazan, html: `Le Ramazan commence le <strong>${dateFr(ramazanStart.d)}</strong> · dans ${ramazanStart.i} j${approx(ramazanStart.d)}`, cls: "ramazan soft", at: wall(ramazanStart.d) });
    }
    if (bayram && bayram.i <= 120 && !eventsOf(iso).some((e) => e.type === "bayram")) {
      items.push({ icon: ICONS.bayram, html: `<strong>${bayram.name}</strong> dans <span class="banner-count" data-to="${wall(bayram.d)}"></span>${approx(bayram.d)}`, cls: "bayram soft", at: wall(bayram.d) });
    }
    // Aujourd'hui d'abord, puis le plus proche ; deux lignes au plus.
    bannerItems = [...items.filter((x) => !x.at), ...items.filter((x) => x.at).sort((a, b) => a.at - b.at)].slice(0, 2);
    if (!banner) return;
    banner.hidden = !bannerItems.length;
    banner.innerHTML = bannerItems.map((x) => `<div class="banner-item ${x.cls}"><span class="banner-icon">${x.icon}</span><span>${x.html}</span></div>`).join("");
  }
  function tickBanner() {
    if (!banner || banner.hidden) return;
    const now = nowWall();
    banner.querySelectorAll(".banner-count").forEach((el) => {
      const left = Number(el.dataset.to) - now;
      const d = Math.floor(left / DAY);
      el.textContent = `${d ? d + " j " : ""}${hms(left % DAY)}`;
    });
  }

  // ------------------------------------------------------------------ arc du soleil
  const arc = document.getElementById("sun-arc");
  const sunNow = document.getElementById("sun-now");
  const sunCaption = document.getElementById("sun-caption");
  const G = { cx: 320, cy: 175, rx: 205, ry: 125 };   // marge sur les côtés pour les libellés
  const pt = (deg) => ({ x: G.cx + G.rx * Math.cos((deg * Math.PI) / 180), y: G.cy - G.ry * Math.sin((deg * Math.PI) / 180) });
  // Angles fixes : lever 180°, Öğle 90° (zénith), coucher (Akşam) 0°, puis la nuit passe sous l'horizon.
  // Liste de [instant, angle] : l'angle décroît avec le temps (le soleil tourne dans le sens horaire).
  function frames(iso) {
    const t = {};
    for (const p of PRAYERS) t[p] = at(iso, p);
    if (PRAYERS.some((p) => !t[p])) return null;
    const prevIsha = at(addDays(iso, -1), "isha") || t.isha - DAY;
    const nextFajr = at(addDays(iso, 1), "fajr") || t.fajr + DAY;
    const asrAngle = 90 * (1 - (t.asr - t.dhuhr) / (t.maghrib - t.dhuhr));
    return {
      t,
      list: [[prevIsha, 335], [t.fajr, 205], [t.sunrise, 180], [t.dhuhr, 90], [t.asr, asrAngle], [t.maghrib, 0], [t.isha, -25], [nextFajr, -155]],
      angle: { fajr: 205, sunrise: 180, dhuhr: 90, asr: asrAngle, maghrib: 0, isha: -25 },
    };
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
  const el = (name, attrs = {}, parent) => {
    const n = document.createElementNS(SVGNS, name);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (parent) parent.appendChild(n);
    return n;
  };
  // Couleur du ciel selon la hauteur du soleil (angle) : nuit, aube/crépuscule, jour.
  function sky(angle) {
    const a = ((angle % 360) + 360) % 360;   // 0..360
    const alt = Math.sin((a * Math.PI) / 180);   // >0 au-dessus de l'horizon
    if (alt > 0.25) return ["#8cc8f0", "#dff1fb"];
    if (alt > 0) return ["#f6b36b", "#fde5c8"];
    if (alt > -0.35) return ["#4b3b78", "#c27a74"];
    return ["#0c1a33", "#22335c"];
  }
  let arcBuilt = null;
  function buildArc(iso) {
    const f = frames(iso);
    arc.innerHTML = "";
    if (!f) { arc.closest(".today-card").hidden = true; return null; }
    const defs = el("defs", {}, arc);
    const grad = el("linearGradient", { id: "sky-grad", x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    const s1 = el("stop", { offset: "0%" }, grad), s2 = el("stop", { offset: "100%" }, grad);
    const glow = el("radialGradient", { id: "sun-glow" }, defs);
    el("stop", { offset: "0%", "stop-color": "#fff6b0", "stop-opacity": 1 }, glow);
    el("stop", { offset: "100%", "stop-color": "#ffcf33", "stop-opacity": 0 }, glow);
    el("rect", { x: 0, y: 0, width: 640, height: 175, rx: 14, fill: "url(#sky-grad)", class: "sky" }, arc);
    el("rect", { x: 0, y: 175, width: 640, height: 115, rx: 14, class: "ground" }, arc);
    el("line", { x1: 0, x2: 640, y1: G.cy, y2: G.cy, class: "horizon" }, arc);
    // Ellipse : moitié haute = jour (trait plein), moitié basse = nuit (pointillés).
    el("path", { d: `M${G.cx - G.rx} ${G.cy} A${G.rx} ${G.ry} 0 0 1 ${G.cx + G.rx} ${G.cy}`, class: "orbit day" }, arc);
    el("path", { d: `M${G.cx + G.rx} ${G.cy} A${G.rx} ${G.ry} 0 0 1 ${G.cx - G.rx} ${G.cy}`, class: "orbit night" }, arc);
    const trail = el("path", { class: "trail" }, arc);
    const marks = {};
    for (const p of PRAYERS) {
      const a = f.angle[p], q = pt(a);
      const g = el("g", { class: `mark ${p}` }, arc);
      el("circle", { cx: q.x, cy: q.y, r: 6 }, g);
      // Libellés : au-dessus pour le jour, en dessous pour la nuit, vers l'extérieur sur les côtés.
      const place = {
        fajr: [q.x - 10, q.y + 22, "end"], sunrise: [q.x - 12, q.y - 10, "end"], dhuhr: [q.x, q.y - 16, "middle"],
        asr: [q.x + 8, q.y - 14, "start"], maghrib: [q.x + 12, q.y - 10, "start"], isha: [q.x + 10, q.y + 22, "start"],
      }[p];
      const label = el("text", { x: place[0], y: place[1], "text-anchor": place[2] }, g);
      label.textContent = `${NAMES[p]} ${dayOf(iso).times[p]}`;
      marks[p] = g;
    }
    const halo = el("circle", { r: 30, fill: "url(#sun-glow)", class: "sun-halo" }, arc);
    const sun = el("circle", { r: 12, class: "sun" }, arc);
    const moon = el("g", { class: "moon-on-arc" }, arc);
    moon.innerHTML = moonSvg(moonPhase(), 28).replace("<svg ", '<svg x="-14" y="-14" ');
    return { iso, f, s1, s2, trail, marks, halo, sun, moon };
  }
  function tickArc() {
    if (!arc) return;
    const iso = todayIso();
    if (!arcBuilt || arcBuilt.iso !== iso) arcBuilt = buildArc(iso);
    if (!arcBuilt) return;
    const { f, s1, s2, trail, marks, halo, sun, moon } = arcBuilt;
    const now = nowWall();
    const a = angleAt(f, now);
    const q = pt(a);
    const [top, bottom] = sky(a);
    s1.setAttribute("stop-color", top);
    s2.setAttribute("stop-color", bottom);
    const day = Math.sin((a * Math.PI) / 180) >= 0;
    for (const n of [halo, sun]) { n.setAttribute("cx", q.x); n.setAttribute("cy", q.y); n.style.display = day ? "" : "none"; }
    moon.setAttribute("transform", `translate(${q.x} ${q.y})`);
    moon.style.display = day ? "none" : "";
    // Traînée depuis l'İmsak (ou depuis le Yatsı d'hier avant l'İmsak).
    const from = now < f.t.fajr ? 335 : 205;
    const p0 = pt(from);
    const sweepDeg = from - a;
    const large = sweepDeg > 180 ? 1 : 0;
    trail.setAttribute("d", sweepDeg > 0.5 ? `M${p0.x} ${p0.y} A${G.rx} ${G.ry} 0 ${large} 1 ${q.x} ${q.y}` : "");
    // Vakit en cours et suivant.
    let current = "isha", next = "fajr", nextT = at(addDays(iso, 1), "fajr");
    for (const p of PRAYERS) if (f.t[p] <= now) current = p;
    if (now < f.t.fajr) { current = "isha"; next = "fajr"; nextT = f.t.fajr; }
    else { const i = PRAYERS.indexOf(current); if (i < PRAYERS.length - 1) { next = PRAYERS[i + 1]; nextT = f.t[next]; } }
    for (const p of PRAYERS) {
      marks[p].classList.toggle("past", f.t[p] <= now);
      marks[p].classList.toggle("current", p === current);
    }
    sunNow.textContent = `En cours : ${NAMES[current]}${nextT ? ` · ${NAMES[next]} dans ${human(nextT - now)}` : ""}`;
    const len = f.t.maghrib - f.t.sunrise;
    sunCaption.textContent = `Jour de ${human(len)} : lever ${dayOf(iso).times.sunrise}, coucher ${dayOf(iso).times.maghrib}`
      + (isRamazan(iso) ? ` · jeûne de ${human(f.t.maghrib - f.t.fajr)}` : "");
  }

  // ------------------------------------------------------------------ boussole de la Kıble
  const qBox = document.getElementById("qibla");
  const qSvg = document.getElementById("qibla-compass");
  const qText = document.getElementById("qibla-text");
  const qSub = document.getElementById("qibla-sub");
  let qBuilt = null;
  function buildCompass() {
    qSvg.innerHTML = "";
    el("circle", { cx: 110, cy: 110, r: 96, class: "q-face" }, qSvg);
    for (let i = 0; i < 72; i++) {
      const a = (i * 5 * Math.PI) / 180, long = i % 18 === 0, mid = i % 6 === 0;
      const r1 = 96, r2 = long ? 80 : mid ? 86 : 90;
      el("line", { x1: 110 + r1 * Math.sin(a), y1: 110 - r1 * Math.cos(a), x2: 110 + r2 * Math.sin(a), y2: 110 - r2 * Math.cos(a), class: long ? "q-tick long" : "q-tick" }, qSvg);
    }
    // Kaaba en haut : « devant toi » quand le soleil la rejoint.
    const kaaba = el("g", { class: "q-kaaba", transform: "translate(110 40)" }, qSvg);
    el("rect", { x: -11, y: -11, width: 22, height: 22, rx: 2 }, kaaba);
    el("rect", { x: -11, y: -5, width: 22, height: 3, class: "q-band" }, kaaba);
    const rotor = el("g", { class: "q-rotor" }, qSvg);
    el("line", { x1: 110, y1: 110, x2: 110, y2: 52, class: "q-needle" }, rotor);
    el("circle", { cx: 110, cy: 38, r: 14, class: "q-sun-glow" }, rotor);
    el("circle", { cx: 110, cy: 38, r: 9, class: "q-sun" }, rotor);
    el("circle", { cx: 110, cy: 110, r: 6, class: "q-hub" }, qSvg);
    return { rotor };
  }
  function tickQibla() {
    if (!qBox) return;
    const iso = todayIso();
    const d = dayOf(iso);
    // Rien d'affiché sans une vraie heure de Kıble pour aujourd'hui (champ qiblaTime de Diyanet).
    if (!d || !/^\d{2}:\d{2}$/.test(d.qibla || "") || d.qibla === "00:00") { qBox.hidden = true; return; }
    qBox.hidden = false;
    if (!qBuilt) qBuilt = buildCompass();
    const now = nowWall();
    const t = wall(iso, d.qibla);
    const delta = now - t;   // secondes, négatif avant l'heure
    // Le soleil tourne d'environ 15° par heure : il rejoint la Kaaba à l'heure de la Kıble.
    const angle = Math.max(-165, Math.min(165, (delta / 3600) * 15));
    qBuilt.rotor.style.transform = `rotate(${angle}deg)`;
    const nowish = Math.abs(delta) <= 120;
    qBox.classList.toggle("aligned", nowish);
    const tomorrow = dayOf(addDays(iso, 1));
    if (nowish) {
      qText.innerHTML = `<strong>C'est maintenant !</strong> Tourne-toi face au soleil : c'est la direction de la Kıble.`;
      qSub.textContent = `Heure de la Kıble aujourd'hui : ${d.qibla}`;
    } else if (delta < 0) {
      qText.innerHTML = `Aujourd'hui à <strong>${d.qibla}</strong>, tourne-toi face au soleil : c'est la Kıble.`;
      qSub.textContent = `Dans ${human(-delta)}`;
    } else {
      qText.innerHTML = `C'était à <strong>${d.qibla}</strong> : face au soleil, on regardait la Kıble.`;
      qSub.textContent = `Il y a ${human(delta)}${tomorrow && tomorrow.qibla ? ` · demain à ${tomorrow.qibla}` : ""}`;
    }
  }

  // ------------------------------------------------------------------ état de la Raspi, en direct
  const live = document.getElementById("etat-live");
  const liveNote = document.getElementById("etat-refresh");
  const relFmt = new Intl.RelativeTimeFormat("fr", { numeric: "auto" });
  function tickSince() {
    document.querySelectorAll("[data-since]").forEach((n) => {
      const s = Math.round((Date.now() - new Date(n.dataset.since).getTime()) / 1000);
      n.textContent = s < 60 ? `il y a ${Math.max(0, s)} s` : s < 3600 ? relFmt.format(-Math.floor(s / 60), "minute")
        : s < DAY ? relFmt.format(-Math.floor(s / 3600), "hour") : relFmt.format(-Math.floor(s / DAY), "day");
    });
  }
  async function refreshStatus() {
    if (!live || document.hidden) return;
    try {
      const res = await fetch(live.dataset.url, { credentials: "same-origin", headers: { "X-Requested-With": "fetch" } });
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
  computeBanner();
  let bannerDay = todayIso();
  const loop = () => {
    tickClock();
    tickCountdown();
    if (todayIso() !== bannerDay) { bannerDay = todayIso(); computeBanner(); }
    tickBanner();
    tickArc();
    tickQibla();
    tickSince();
  };
  loop();
  // Aligné sur le changement de seconde : horloge, décomptes et soleil bougent ensemble.
  setTimeout(() => { loop(); setInterval(loop, 1000); }, 1000 - (Date.now() % 1000));
  if (live) setInterval(refreshStatus, 20000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { loop(); refreshStatus(); } });
})();
