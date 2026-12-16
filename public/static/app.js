// Thème clair / sombre et surlignage du vakit en cours. Chargé sur toutes les pages.

// ---------------------------------------------------------------- thème
(() => {
  const root = document.documentElement;
  const btn = document.getElementById("theme-toggle");
  if (!btn) return;
  const ORDER = ["system", "light", "dark"];
  const LABEL = { system: "système", light: "clair", dark: "sombre" };
  const current = () => {
    try { return localStorage.getItem("theme") || "system"; } catch (e) { return "system"; }
  };
  const apply = (mode) => {
    if (mode === "system") { delete root.dataset.theme; } else { root.dataset.theme = mode; }
    try { mode === "system" ? localStorage.removeItem("theme") : localStorage.setItem("theme", mode); } catch (e) { /* navigation privée */ }
    btn.dataset.mode = mode;
    btn.title = `Thème : ${LABEL[mode]} (cliquer pour changer)`;
    btn.setAttribute("aria-label", btn.title);
  };
  apply(current());
  btn.addEventListener("click", () => apply(ORDER[(ORDER.indexOf(current()) + 1) % ORDER.length]));
})();

// ---------------------------------------------------------------- vakit en cours
(() => {
  const tables = document.querySelectorAll("table.week");
  if (!tables.length) return;
  const tz = document.documentElement.dataset.tz || "Europe/Paris";
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const nowInTz = () => {
    const p = Object.fromEntries(fmt.formatToParts(new Date()).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
  };
  const minutes = (hm) => { const [h, m] = hm.split(":").map(Number); return h * 60 + m; };
  const human = (mins) => (mins >= 60 ? `${Math.floor(mins / 60)} h ${String(mins % 60).padStart(2, "0")}` : `${mins} min`);

  function update() {
    const now = nowInTz();
    tables.forEach((table) => {
      table.querySelectorAll(".today, .current, .next").forEach((el) => el.classList.remove("today", "current", "next"));
      const rows = [...table.querySelectorAll("tr[data-date]")];
      const idx = rows.findIndex((r) => r.dataset.date === now.date);
      const status = table.closest(".table-wrap")?.previousElementSibling;
      if (idx < 0) { if (status) status.textContent = ""; return; }
      const row = rows[idx];
      row.classList.add("today");
      const cells = [...row.querySelectorAll("td[data-time]")].filter((c) => c.dataset.time);
      let current = null;
      let next = null;
      for (const c of cells) {
        if (c.dataset.time <= now.hm) current = c; else { next = c; break; }
      }
      let nextDayOffset = 0;
      if (!next && rows[idx + 1]) {
        next = [...rows[idx + 1].querySelectorAll("td[data-time]")].find((c) => c.dataset.time);
        nextDayOffset = 24 * 60;
      }
      if (current) current.classList.add("current");
      if (next) next.classList.add("next");
      if (status) {
        const parts = [];
        parts.push(current ? `En cours : ${current.dataset.name} (depuis ${current.dataset.time})` : "En cours : Yatsı (depuis hier soir)");
        if (next) {
          const wait = minutes(next.dataset.time) + nextDayOffset - minutes(now.hm);
          parts.push(`Prochain : ${next.dataset.name} à ${next.dataset.time}, dans ${human(wait)}`);
        }
        status.textContent = parts.join(" · ");
      }
    });
  }
  update();
  setInterval(update, 30000);
})();

// ---------------------------------------------------------------- afficher / masquer le mot de passe
document.querySelectorAll(".pw-toggle").forEach((btn) => {
  const input = btn.parentElement.querySelector("input");
  btn.addEventListener("click", () => {
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.setAttribute("aria-pressed", String(show));
    const label = show ? "Masquer le mot de passe" : "Afficher le mot de passe";
    btn.setAttribute("aria-label", label);
    btn.title = label;
    input.focus({ preventScroll: true });
  });
});

// ---------------------------------------------------------------- lecteur MP3 (un seul pour toute la page)
(() => {
  const bar = document.getElementById("player");
  if (!bar) return;
  const audio = document.getElementById("player-audio");
  const title = document.getElementById("player-title");
  const toggle = document.getElementById("player-toggle");
  const seek = document.getElementById("player-seek");
  const cur = document.getElementById("player-cur");
  const dur = document.getElementById("player-dur");
  const vol = document.getElementById("player-vol");
  let seeking = false;
  const fmt = (t) => (Number.isFinite(t) ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}` : "0:00");

  const sync = () => {
    const playing = !audio.paused && !audio.ended;
    toggle.classList.toggle("playing", playing);
    document.querySelectorAll(".play-btn:not(#player-toggle)").forEach((b) => {
      b.classList.toggle("playing", playing && b.dataset.src && b.dataset.src === audio.dataset.src);
    });
  };

  const play = (src, name) => {
    if (!src) return;
    if (audio.dataset.src === src) {
      audio.paused ? audio.play() : audio.pause();
      return;
    }
    audio.dataset.src = src;
    audio.src = src;
    title.textContent = name || src.split("/").pop();
    bar.hidden = false;
    document.body.classList.add("has-player");
    audio.play().catch((e) => { title.textContent = `Lecture impossible : ${e.message}`; });
  };

  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".play-btn");
    if (!btn || btn === toggle) return;
    e.preventDefault();
    if (btn.classList.contains("from-select")) {
      const opt = btn.closest("form").querySelector("select[name=audio_id]").selectedOptions[0];
      if (opt) { btn.dataset.src = opt.dataset.url; btn.dataset.title = opt.textContent; }
    }
    play(btn.dataset.src, btn.dataset.title);
  });
  document.querySelectorAll("select[name=audio_id]").forEach((sel) => sel.addEventListener("change", () => {
    const btn = sel.closest("form").querySelector(".play-btn.from-select");
    if (btn) { btn.dataset.src = sel.selectedOptions[0]?.dataset.url || ""; sync(); }
  }));

  toggle.addEventListener("click", () => (audio.paused ? audio.play() : audio.pause()));
  document.getElementById("player-close").addEventListener("click", () => {
    audio.pause();
    audio.removeAttribute("src");
    delete audio.dataset.src;
    bar.hidden = true;
    document.body.classList.remove("has-player");
    sync();
  });
  ["play", "pause", "ended"].forEach((ev) => audio.addEventListener(ev, sync));
  // Durée : peut être estimée puis corrigée pendant la lecture (MP3 à débit variable).
  ["loadedmetadata", "durationchange"].forEach((ev) => audio.addEventListener(ev, () => { dur.textContent = fmt(audio.duration); }));
  // Barre de progression mise à jour à chaque image pendant la lecture (et pas seulement ~4 fois/s).
  let raf = 0;
  const progress = () => {
    cur.textContent = fmt(audio.currentTime);
    if (!seeking && audio.duration) seek.value = Math.round((audio.currentTime / audio.duration) * 1000);
  };
  const follow = () => { progress(); if (!audio.paused) raf = requestAnimationFrame(follow); };
  audio.addEventListener("play", () => { cancelAnimationFrame(raf); follow(); });
  ["pause", "ended", "seeked", "timeupdate"].forEach((ev) => audio.addEventListener(ev, progress));
  audio.addEventListener("error", () => { title.textContent = "Fichier illisible ou introuvable"; sync(); });
  seek.addEventListener("input", () => { seeking = true; if (audio.duration) cur.textContent = fmt((seek.value / 1000) * audio.duration); });
  seek.addEventListener("change", () => { if (audio.duration) audio.currentTime = (seek.value / 1000) * audio.duration; seeking = false; });
  try { vol.value = localStorage.getItem("playerVolume") ?? 100; } catch (e) { /* ignore */ }
  audio.volume = vol.value / 100;
  vol.addEventListener("input", () => {
    audio.volume = vol.value / 100;
    try { localStorage.setItem("playerVolume", vol.value); } catch (e) { /* ignore */ }
  });
  document.addEventListener("keydown", (e) => {
    if (bar.hidden || e.code !== "Space" || ["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(document.activeElement?.tagName)) return;
    e.preventDefault();
    audio.paused ? audio.play() : audio.pause();
  });
})();

// ---------------------------------------------------------------- ouvrir la section visée par l'ancre (#cat-ezan…)
(() => {
  const openTarget = () => {
    if (!location.hash) return;
    const el = document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (!el) return;
    for (let d = el.closest("details"); d; d = d.parentElement.closest("details")) d.open = true;
    el.scrollIntoView({ block: "start" });
  };
  openTarget();
  window.addEventListener("hashchange", openTarget);
})();

// ---------------------------------------------------------------- menu mobile (bouton ☰)
(() => {
  const bar = document.getElementById("topbar");
  const btn = document.getElementById("nav-toggle");
  const backdrop = document.getElementById("nav-backdrop");
  if (!bar || !btn) return;
  const set = (open) => {
    bar.classList.toggle("open", open);
    btn.setAttribute("aria-expanded", String(open));
    btn.setAttribute("aria-label", open ? "Fermer le menu" : "Ouvrir le menu");
    backdrop.hidden = !open;
  };
  btn.addEventListener("click", () => set(!bar.classList.contains("open")));
  backdrop.addEventListener("click", () => set(false));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && bar.classList.contains("open")) { set(false); btn.focus(); } });
  document.querySelectorAll("#nav-panel a").forEach((a) => a.addEventListener("click", () => set(false)));
  window.matchMedia("(min-width: 861px)").addEventListener("change", (m) => { if (m.matches) set(false); });
})();

// ---------------------------------------------------------------- choisir l'ezan d'un créneau (page appareil)
(() => {
  const dlg = document.getElementById("slot-dialog");
  if (!dlg) return;
  const form = dlg.querySelector("form");
  const sel = form.querySelector("select[name=audio_id]");
  const clear = document.getElementById("slot-clear");
  const CAT = { fajr: "sabah", maghrib: "aksam", dhuhr: "ezan", asr: "ezan", isha: "ezan" };
  const syncPreview = () => {
    const b = form.querySelector(".play-btn.from-select");
    const o = sel.selectedOptions[0];
    if (b && o) { b.dataset.src = o.dataset.url; b.dataset.title = o.textContent; }
  };
  document.querySelectorAll(".slot-btn").forEach((btn) => btn.addEventListener("click", () => {
    form.date.value = btn.dataset.date;
    form.prayer.value = btn.dataset.prayer;
    document.getElementById("slot-title").textContent = btn.dataset.label;
    const current = btn.dataset.audio;
    document.getElementById("slot-sub").textContent = current
      ? "Un ezan est déjà choisi pour ce créneau. Tu peux le changer ou revenir à la rotation."
      : "Choisis l'ezan à jouer à ce moment-là, à la place de celui prévu par la rotation.";
    // Seuls les MP3 du type de l'horaire : Sabah pour l'İmsak, Akşam pour l'Akşam, Ezan sinon.
    const all = [...document.getElementById("slot-all").options];
    const mine = all.filter((o) => o.dataset.cat === CAT[btn.dataset.prayer]);
    sel.replaceChildren(...mine.map((o) => o.cloneNode(true)));
    // Par défaut : l'ezan déjà choisi pour ce créneau, sinon celui prévu par la rotation.
    const planned = btn.dataset.planned;
    const plannedOpt = [...sel.options].find((o) => o.value === planned);
    if (plannedOpt && !current) plannedOpt.textContent += " — prévu";
    const empty = mine.length === 0;
    document.getElementById("slot-empty").hidden = !empty;
    form.querySelector("button[type=submit]:not(#slot-clear)").disabled = empty;
    const preferred = current || planned;
    if (preferred && mine.some((o) => o.value === preferred)) sel.value = preferred;
    clear.hidden = !current;
    syncPreview();
    dlg.showModal();
  }));
  sel.addEventListener("change", syncPreview);
  clear.addEventListener("click", () => { sel.required = false; sel.disabled = true; });  // audio_id absent = retirer
  document.getElementById("slot-cancel").addEventListener("click", () => dlg.close());
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });       // clic sur le fond
  dlg.addEventListener("close", () => { sel.disabled = false; sel.required = true; });
})();

// ---------------------------------------------------------------- compte à rebours du prochain ezan (page appareil)
(() => {
  const box = document.getElementById("countdown");
  if (!box) return;
  const ezans = JSON.parse(box.dataset.ezans || "[]");
  const tz = document.documentElement.dataset.tz || "Europe/Paris";
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const DAY = 86400;
  // Heure « murale » de Paris convertie en secondes depuis une origine commune (jours depuis 1970 × 86400 + secondes du jour).
  const wall = (date, h, m, sec) => Date.UTC(...date.split("-").map((v, i) => (i === 1 ? v - 1 : +v))) / 1000 + h * 3600 + m * 60 + sec;
  const nowWall = () => {
    const p = Object.fromEntries(fmt.formatToParts(new Date()).map((x) => [x.type, x.value]));
    return wall(`${p.year}-${p.month}-${p.day}`, +p.hour, +p.minute, +p.second);
  };
  const items = ezans.map((e) => { const [h, m] = e.time.split(":").map(Number); return { ...e, at: wall(e.date, h, m, 0) }; });
  const name = box.querySelector(".cd-name"), time = box.querySelector(".cd-time");
  const clock = box.querySelector(".cd-clock"), file = box.querySelector(".cd-file");
  const pad = (n) => String(n).padStart(2, "0");
  function tick() {
    const now = nowWall();
    const next = items.find((e) => e.at > now);
    if (!next) { box.hidden = true; return; }
    const left = next.at - now;
    name.textContent = next.name;
    time.textContent = next.time;
    const days = Math.floor(left / DAY);
    const rest = left % DAY;
    clock.textContent = `${days ? days + " j " : ""}${pad(Math.floor(rest / 3600))}:${pad(Math.floor((rest % 3600) / 60))}:${pad(rest % 60)}`;
    file.textContent = next.file ? `♪ ${next.file}` : "";
    box.classList.toggle("urgent", left <= 10 * 60);
    box.classList.toggle("soon", left > 10 * 60 && left <= 45 * 60);
  }
  tick();
  setTimeout(() => { tick(); setInterval(tick, 1000); }, 1000 - (Date.now() % 1000));
})();

// ---------------------------------------------------------------- heure actuelle (page appareil)
(() => {
  const t = document.getElementById("nc-time");
  if (!t) return;
  const d = document.getElementById("nc-date");
  const tz = document.documentElement.dataset.tz || "Europe/Paris";
  const timeFmt = new Intl.DateTimeFormat("fr-FR", { timeZone: tz, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const dateFmt = new Intl.DateTimeFormat("fr-FR", { timeZone: tz, weekday: "long", day: "numeric", month: "long" });
  const tick = () => {
    const now = timeFmt.format(new Date());
    const [hm, sec] = [now.slice(0, 5), now.slice(6, 8)];
    t.innerHTML = `${hm}<span class="sec">:${sec}</span>`;
    d.textContent = dateFmt.format(new Date());
  };
  tick();
  // Aligné sur le changement de seconde pour que l'horloge et le compte à rebours tournent ensemble.
  setTimeout(() => { tick(); setInterval(tick, 1000); }, 1000 - (Date.now() % 1000));
})();
