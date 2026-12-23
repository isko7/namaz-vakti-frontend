// Thème clair / sombre et surlignage du vakit en cours. Chargé sur toutes les pages.

// ---------------------------------------------------------------- thème
(() => {
  const root = document.documentElement;
  const btns = document.querySelectorAll("[data-theme-toggle]");   // bandeau, et menu sur mobile
  if (!btns.length) return;
  const ORDER = ["system", "light", "dark"];
  const LABEL = { system: t("système"), light: t("clair"), dark: t("sombre") };
  const bars = document.querySelectorAll('meta[name="theme-color"]');   // couleur de la barre d'état (appli installée)
  const current = () => {
    try { return localStorage.getItem("theme") || "system"; } catch (e) { return "system"; }
  };
  const apply = (mode) => {
    if (mode === "system") { delete root.dataset.theme; } else { root.dataset.theme = mode; }
    try { mode === "system" ? localStorage.removeItem("theme") : localStorage.setItem("theme", mode); } catch (e) { /* navigation privée */ }
    btns.forEach((btn) => {
      btn.dataset.mode = mode;
      btn.title = t("Thème : {mode} (cliquer pour changer)", { mode: LABEL[mode] });
      btn.setAttribute("aria-label", btn.title);
    });
    document.querySelectorAll("[data-theme-label]").forEach((n) => { n.textContent = LABEL[mode]; });
    bars.forEach((m) => { m.content = mode === "system" ? m.dataset.color : mode === "dark" ? "#12312b" : "#11665a"; });
  };
  apply(current());
  btns.forEach((btn) => btn.addEventListener("click", () => apply(ORDER[(ORDER.indexOf(current()) + 1) % ORDER.length])));
})();

// ---------------------------------------------------------------- langue
(() => {
  const menu = document.getElementById("lang-menu");
  if (!menu) return;
  const btn = document.getElementById("lang-btn");
  const list = document.getElementById("lang-list");
  const items = [...list.querySelectorAll("[data-lang]")];
  const set = (open) => { list.hidden = !open; btn.setAttribute("aria-expanded", String(open)); };
  btn.addEventListener("click", () => {
    set(list.hidden);
    if (!list.hidden) (items.find((i) => i.getAttribute("aria-checked") === "true") || items[0]).focus({ preventScroll: true });
  });
  document.addEventListener("click", (e) => { if (!menu.contains(e.target)) set(false); });
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { set(false); btn.focus(); return; }
    const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (d && !list.hidden) { e.preventDefault(); items[(items.indexOf(document.activeElement) + d + items.length) % items.length].focus(); }
  });
  items.forEach((item) => item.addEventListener("click", (e) => {
    e.preventDefault();
    set(false);
    if (item.dataset.lang === document.documentElement.lang) return;
    document.cookie = `lang=${item.dataset.lang}; path=/; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
    btn.firstElementChild.textContent = item.dataset.lang.toUpperCase();
    document.documentElement.classList.add("switching");
    // Même page, même position. Une page issue d'un formulaire est rouverte par son adresse, jamais renvoyée.
    if (list.dataset.get === "1") location.reload(); else location.assign(location.pathname + location.search);
  }));
})();

// ---------------------------------------------------------------- appli installable (Android, iPhone, ordinateur)
(() => {
  if ("serviceWorker" in navigator && window.isSecureContext) {
    addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => { /* le site marche aussi sans */ }));
  }
  const btn = document.getElementById("install-btn");
  const banner = document.getElementById("install-banner");
  const dlg = document.getElementById("ios-install");
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (!btn || standalone) return;   // déjà ouverte comme une appli
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const mobile = matchMedia("(pointer: coarse)").matches;
  const hintOff = () => { try { return localStorage.getItem("installHint") === "off"; } catch (e) { return false; } };
  const stopHint = () => { if (banner) banner.hidden = true; try { localStorage.setItem("installHint", "off"); } catch (e) { /* ignore */ } };
  let deferred = null;   // invitation d'installation d'Android / Chrome, gardée pour le clic
  const show = () => { btn.hidden = false; if (banner && mobile && !hintOff()) banner.hidden = false; };
  const hide = () => { btn.hidden = true; if (banner) banner.hidden = true; };
  const install = async () => {
    if (deferred) {
      const ev = deferred; deferred = null;
      ev.prompt();
      const choice = await ev.userChoice.catch(() => null);
      hide();   // Chrome reproposera l'installation plus tard si elle a été refusée
      if (choice && choice.outcome === "dismissed" && banner) stopHint();
    } else if (isIOS && dlg && dlg.showModal) {
      dlg.showModal();   // iPhone : pas d'invitation automatique, on explique le geste
    }
  };
  addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferred = e; show(); });
  addEventListener("appinstalled", hide);
  if (isIOS) show();
  btn.addEventListener("click", install);
  document.getElementById("install-banner-go")?.addEventListener("click", install);
  document.getElementById("install-banner-close")?.addEventListener("click", stopHint);
  document.getElementById("ios-install-ok")?.addEventListener("click", () => { dlg.close(); stopHint(); });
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
  const human = (mins) => (mins >= 60 ? t("{h} h {m}", { h: Math.floor(mins / 60), m: String(mins % 60).padStart(2, "0") }) : t("{n} min", { n: mins }));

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
        parts.push(current ? t("En cours : {name} (depuis {time})", { name: current.dataset.name, time: current.dataset.time }) : t("En cours : Yatsı (depuis hier soir)"));
        if (next) {
          const wait = minutes(next.dataset.time) + nextDayOffset - minutes(now.hm);
          parts.push(t("Prochain : {name} à {time}, dans {wait}", { name: next.dataset.name, time: next.dataset.time, wait: human(wait) }));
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
    const label = show ? t("Masquer le mot de passe") : t("Afficher le mot de passe");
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
    audio.play().catch((e) => {
      if (e.name !== "AbortError") title.textContent = t("Lecture impossible : {err}", { err: e.message });   // AbortError : pause ou autre MP3 choisi avant la fin du chargement
    });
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
  audio.addEventListener("error", () => { title.textContent = t("Fichier illisible ou introuvable"); sync(); });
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
    btn.setAttribute("aria-label", open ? t("Fermer le menu") : t("Ouvrir le menu"));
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
      ? t("Un ezan est déjà choisi pour ce créneau. Tu peux le changer ou revenir à la rotation.")
      : t("Choisis l'ezan à jouer à ce moment-là, à la place de celui prévu par la rotation.");
    // Seuls les MP3 du type de l'horaire : Sabah pour l'İmsak, Akşam pour l'Akşam, Ezan sinon.
    const all = [...document.getElementById("slot-all").options];
    const mine = all.filter((o) => o.dataset.cat === CAT[btn.dataset.prayer]);
    sel.replaceChildren(...mine.map((o) => o.cloneNode(true)));
    // Par défaut : l'ezan déjà choisi pour ce créneau, sinon celui prévu par la rotation.
    const planned = btn.dataset.planned;
    const plannedOpt = [...sel.options].find((o) => o.value === planned);
    if (plannedOpt && !current) plannedOpt.textContent = t("{name} — prévu", { name: plannedOpt.textContent });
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



// ---------------------------------------------------------------- onglets (bloc Administration)
(() => {
  document.querySelectorAll(".tabs").forEach((list) => {
    const tabs = [...list.querySelectorAll("[role=tab]")];
    const key = `tab:${location.pathname}`;
    const select = (tab, remember = true) => {
      tabs.forEach((t) => {
        const on = t === tab;
        t.setAttribute("aria-selected", String(on));
        t.tabIndex = on ? 0 : -1;
        document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
      });
      if (remember) { try { sessionStorage.setItem(key, tab.getAttribute("aria-controls")); } catch (e) { /* ignore */ } }
    };
    tabs.forEach((t, i) => {
      t.addEventListener("click", () => select(t));
      t.addEventListener("keydown", (e) => {
        const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (d) { const n = tabs[(i + d + tabs.length) % tabs.length]; n.focus(); select(n); }
      });
    });
    // Onglet visé par l'adresse (#admin-logs…, après une action), sinon le dernier ouvert, sinon le premier.
    const wanted = location.hash.slice(1);
    let saved = null;
    try { saved = sessionStorage.getItem(key); } catch (e) { /* ignore */ }
    const byHash = tabs.find((t) => t.getAttribute("aria-controls") === wanted);
    select(byHash || tabs.find((t) => t.getAttribute("aria-controls") === saved) || tabs[0], !!byHash);
    if (byHash) list.closest("section").scrollIntoView({ block: "start" });
    window.addEventListener("hashchange", () => {
      const t = tabs.find((x) => x.getAttribute("aria-controls") === location.hash.slice(1));
      if (t) { select(t); list.closest("section").scrollIntoView({ block: "start" }); }
    });
  });
})();
