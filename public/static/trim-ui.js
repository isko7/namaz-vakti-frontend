// Bibliothèque MP3 : boutons ✂ (un fichier) et « Analyser toute la bibliothèque » (en lot).
import { analyse, cutMp3, envelope } from "./trim.js";
import { uploadToBlob } from "./upload.js";

const root = document.getElementById("trim-config");
if (root) {
  const cfg = root.dataset;
  const csrf = () => document.querySelector('meta[name="csrf-token"]').content;
  const LOCALE = { ar: "ar-u-nu-latn" }[document.documentElement.lang] || document.documentElement.lang;
  const fmt = (s) => `${s.toLocaleString(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${document.documentElement.lang === "ar" ? "ث" : "s"}`;
  /** 303.92 → « 5:03,9 » */
  const clock = (s) => {
    const r = Math.round(s * 10) / 10;
    return `${Math.floor(r / 60)}:${(r % 60).toLocaleString(LOCALE, { minimumIntegerDigits: 2, minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
  };

  /** Remplace le MP3 (même nom, même catégorie) par sa version coupée. */
  async function replace(file, blob, onStatus) {
    const upload = new File([blob], file.name, { type: "audio/mpeg" });
    if (cfg.backend === "vercel") {
      await uploadToBlob({
        file: upload, folder: `audio/${file.category}`, fileName: file.name, extra: { category: file.category },
        tokenUrl: cfg.tokenUrl, registerUrl: cfg.registerUrl, onStatus,
      });
    } else {
      const form = new FormData();
      form.append("csrf_token", csrf());
      form.append("category", file.category);
      form.append("file", upload);
      onStatus(t("envoi…"));
      const res = await fetch(cfg.localUploadUrl, { method: "POST", body: form, credentials: "same-origin" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    }
  }

  const fileOf = (btn) => ({ id: btn.dataset.id, url: btn.dataset.url, name: btn.dataset.name, category: btn.dataset.category });

  // ------------------------------------------------------------ un fichier : une forme d'onde pour chaque bout
  const dlg = document.getElementById("trim-dialog");
  const status = dlg.querySelector(".trim-status");
  const result = dlg.querySelector(".trim-result");
  const apply = dlg.querySelector(".trim-apply");
  const cancel = dlg.querySelector(".trim-cancel");
  const view = dlg.querySelector(".trim-view");
  const startLabel = dlg.querySelector('[data-side="start"] .trim-head .muted');
  // Aperçu joué avec la Web Audio API à partir des données déjà décodées (celles de la forme d'onde) :
  // départ exact à l'échantillon près, contrairement à <audio> qui se positionne approximativement
  // dans les MP3 à débit variable (d'où des décalages entre le son et la tête de lecture).
  const player = {
    ctx: null, node: null, startedAt: 0, offset: 0,
    get paused() { return !this.node; },
    get currentTime() {
      if (!this.node) return this.offset;
      // Instant réellement entendu (tient compte de la latence de sortie, ex. casque Bluetooth).
      const heard = this.ctx.getOutputTimestamp ? this.ctx.getOutputTimestamp().contextTime : this.ctx.currentTime;
      return this.offset + Math.max(0, (heard ?? this.ctx.currentTime) - this.startedAt);
    },
    play(buffer, t, until, onEnd) {
      this.stop();
      this.ctx ||= new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === "suspended") this.ctx.resume();
      const node = this.ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(this.ctx.destination);
      node.onended = () => { if (this.node === node) { this.node = null; onEnd(); } };
      this.offset = t;
      this.startedAt = this.ctx.currentTime;
      node.start(0, t, until - t);
      this.node = node;
    },
    stop() {
      if (!this.node) return;
      const node = this.node;
      this.offset = this.currentTime;
      this.node = null;
      node.onended = null;
      node.stop();
    },
  };
  const START_VIEW = 20;   // secondes affichées au début
  const END_LISTEN = 5;    // secondes écoutées avant le point de fin
  const MIN_KEPT = 0.5;    // durée minimale gardée
  const SLACK = 0.05;      // un bout déplacé de moins que ça n'est pas coupé
  let current = null;      // fichier ouvert : { file, buffer, audio, duration, head, tail, start, end }
  let playing = null;      // bout en cours d'écoute : "start" ou "end"
  let raf = 0;

  /** Un bout du fichier : sa forme d'onde, son curseur et son bouton d'écoute. */
  function lane(side) {
    const root = dlg.querySelector(`[data-side="${side}"]`);
    const canvas = root.querySelector("canvas");
    const slider = root.querySelector("input[type=range]");
    const info = root.querySelector(".trim-info");
    const play = root.querySelector(".play-btn");
    const atEnd = side === "end";
    let from = 0;
    let to = 1;
    let env = [];

    function show(a, b) {
      from = a;
      to = b;
      env = envelope(current.audio, from, to, 400);
      slider.min = from;
      slider.max = to;
      draw();
    }

    function clear() {
      canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
      info.textContent = "";
    }

    function paint() {
      const { start, end, head, tail } = current;
      const dpr = devicePixelRatio;
      const w = (canvas.width = canvas.clientWidth * dpr);
      const h = (canvas.height = canvas.clientHeight * dpr);
      const g = canvas.getContext("2d");
      const css = getComputedStyle(document.documentElement);
      const x = (s) => ((s - from) / (to - from)) * w;
      g.fillStyle = css.getPropertyValue("--secondary");         // parties retirées
      g.fillRect(0, 0, x(start), h);
      g.fillRect(x(end), 0, w, h);
      g.fillStyle = css.getPropertyValue("--accent");
      const peak = Math.max(...env, 0.01);
      const step = w / env.length;
      env.forEach((v, i) => {
        const s = from + (i / env.length) * (to - from);
        const bh = Math.max(1, (v / peak) * (h * 0.9));
        g.globalAlpha = s < start || s >= end ? 0.35 : 1;
        g.fillRect(i * step, (h - bh) / 2, Math.max(1, step - 1), bh);
      });
      g.globalAlpha = 1;
      const cut = current[side];
      if (cut >= from && cut <= to) {                            // point de coupe
        g.fillStyle = css.getPropertyValue("--bad");
        g.fillRect(Math.min(w - 2 * dpr, Math.max(0, x(cut) - dpr)), 0, 2 * dpr, h);
      }
      const now = player.currentTime;
      if (playing && now >= from && now <= to) {                 // tête de lecture : suit le son pendant l'écoute
        g.fillStyle = css.getPropertyValue("--text");
        g.fillRect(x(now) - dpr / 2, 0, dpr * 1.5, h);
        g.beginPath();
        g.moveTo(x(now) - 5 * dpr, 0);
        g.lineTo(x(now) + 5 * dpr, 0);
        g.lineTo(x(now), 7 * dpr);
        g.fill();
      }
      slider.value = cut;
      play.classList.toggle("playing", playing === side);
      info.textContent = (atEnd
        ? t("Silence détecté : {silence} — le fichier finira à {cut}", { silence: fmt(tail), cut: clock(end) })
        : t("Silence détecté : {silence} — le fichier commencera à {cut}", { silence: fmt(head), cut: fmt(start) }))
        + (playing === side ? ` · ${t("lecture : {time}", { time: clock(now) })}` : "");
    }

    function move(s) {
      if (!current) return;
      const { start, end, duration } = current;
      if (atEnd) current.end = s > duration - SLACK ? duration : Math.max(start + MIN_KEPT, s);
      else current.start = s < SLACK ? 0 : Math.min(end - MIN_KEPT, s);
      draw();
    }

    slider.addEventListener("input", () => move(+slider.value));
    canvas.addEventListener("click", (e) => {
      const r = canvas.getBoundingClientRect();
      move(from + ((e.clientX - r.left) / r.width) * (to - from));
    });
    play.addEventListener("click", () => {
      if (!current) return;
      const again = playing === side;
      stopPreview();
      if (again) return;
      const { audio, start, end } = current;
      playing = side;
      player.play(audio, atEnd ? Math.max(start, end - END_LISTEN) : start, end, stopPreview);
      follow();
    });
    return { show, clear, paint };
  }
  const lanes = { start: lane("start"), end: lane("end") };

  function draw() {
    if (!current) return;
    const { start, end, duration } = current;
    lanes.start.paint();
    lanes.end.paint();
    const cut = start > 0 || end < duration;
    result.textContent = cut ? t("Nouvelle durée : {new} (au lieu de {old})", { new: clock(end - start), old: clock(duration) }) : "";
    apply.disabled = !cut;
  }

  // Redessine à chaque image pendant l'écoute : la tête de lecture avance en même temps que le son.
  function follow() {
    draw();
    if (playing) raf = requestAnimationFrame(follow);
  }

  function stopPreview() {
    player.stop();
    cancelAnimationFrame(raf);
    playing = null;
    draw();
  }

  const showEnd = () => lanes.end.show(Math.max(0, current.duration - (+view.value || current.duration)), current.duration);
  view.addEventListener("change", () => current && showEnd());

  let opened = null;
  document.querySelectorAll(".trim-btn").forEach((btn) => btn.addEventListener("click", async () => {
    const file = (opened = fileOf(btn));
    dlg.querySelector("h2").textContent = t("Couper — {name}", { name: file.name });
    status.textContent = t("Analyse du fichier…");
    result.textContent = "";
    current = null;
    apply.disabled = true;
    lanes.start.clear();
    lanes.end.clear();
    document.getElementById("player-audio").pause();   // le lecteur de la page n'est plus accessible derrière la fenêtre
    dlg.showModal();
    try {
      const a = await analyse(file.url);
      if (opened !== file) return;   // fenêtre fermée, ou autre fichier ouvert entre-temps
      current = { file, ...a };
      status.textContent = t("En grisé, la partie qui sera retirée. Clique sur la forme d'onde ou déplace le curseur pour ajuster.");
      startLabel.hidden = a.duration <= START_VIEW;   // fichier court : affiché en entier
      // Fin : la plus courte partie qui montre le silence final et au moins 15 s de son avant lui.
      const parts = [...view.options];
      parts.forEach((o) => { o.hidden = o.disabled = +o.value >= a.duration; });
      parts.find((o) => !o.disabled && (o.value === "0" || +o.value >= a.tail + 15)).selected = true;
      lanes.start.show(0, Math.min(START_VIEW, a.duration));
      showEnd();
    } catch (e) {
      if (opened === file) status.textContent = t("Analyse impossible : {err}", { err: e.message });
    }
  }));
  dlg.addEventListener("close", () => { opened = null; stopPreview(); });
  cancel.addEventListener("click", () => dlg.close());

  apply.addEventListener("click", async () => {
    if (!current) return;
    const job = current;
    stopPreview();
    current = null;   // plus rien à régler pendant l'envoi
    apply.disabled = cancel.disabled = true;
    try {
      await replace(job.file, cutMp3(job.buffer, job.start, job.end).blob, (m) => { result.textContent = t("Remplacement : {status}", { status: m }); });
      location.reload();
    } catch (e) {
      cancel.disabled = false;
      if (opened !== job.file) return;
      current = job;
      draw();
      result.textContent = t("Échec : {err}", { err: e.message });
    }
  });

  // ------------------------------------------------------------ toute la bibliothèque
  const scanBtn = document.getElementById("trim-scan");
  const results = document.getElementById("trim-results");
  scanBtn?.addEventListener("click", async () => {
    scanBtn.disabled = true;
    const files = [...document.querySelectorAll(".trim-btn")].map(fileOf);
    results.innerHTML = `<p class="muted" id="trim-progress"></p><div class="table-wrap"><table class="compact"><thead>
      <tr><th></th><th>${t("Fichier")}</th><th>${t("Silence au début")}</th><th>${t("Silence à la fin")}</th><th>${t("État")}</th></tr></thead><tbody></tbody></table></div>`;
    const tbody = results.querySelector("tbody");
    const progress = document.getElementById("trim-progress");
    const found = [];
    for (const [i, f] of files.entries()) {
      progress.textContent = t("Analyse {i} / {n} : {name}", { i: i + 1, n: files.length, name: f.name });
      const tr = document.createElement("tr");
      tr.innerHTML = "<td></td><td></td><td></td><td></td><td></td>";
      const [check, name, head, tail, state] = tr.children;
      name.append(Object.assign(document.createElement("bdi"), { textContent: f.name, dir: "ltr" }));
      tbody.appendChild(tr);
      try {
        const { audio: _, ...a } = await analyse(f.url);   // sans garder le son décodé : ≈ 100 Mo par ezan
        head.textContent = fmt(a.head);
        tail.textContent = fmt(a.tail);
        head.classList.toggle("trim-hit", a.start > 0);
        tail.classList.toggle("trim-hit", a.end < a.duration);
        if (a.start > 0 || a.end < a.duration) {
          const cb = Object.assign(document.createElement("input"), { type: "checkbox", checked: true });
          check.appendChild(cb);
          state.textContent = t("à couper");
          found.push({ f, a, cb, state });
        } else {
          state.textContent = t("ok");
          tr.classList.add("muted");
        }
      } catch (e) {
        state.textContent = t("analyse impossible : {err}", { err: e.message });
      }
    }
    progress.textContent = found.length ? t("{n} fichier(s) avec un silence à couper.", { n: found.length }) : t("Aucun silence à couper.");
    if (found.length) {
      const go = Object.assign(document.createElement("button"), { textContent: t("✂ Couper la sélection") });
      results.appendChild(go);
      go.addEventListener("click", async () => {
        go.disabled = true;
        for (const { f, a, cb, state } of found.filter((x) => x.cb.checked)) {
          cb.disabled = true;
          try {
            const { blob, duration } = cutMp3(a.buffer, a.start, a.end);
            await replace(f, blob, (m) => { state.textContent = m; });
            state.textContent = t("coupé ✔ : {new} au lieu de {old}", { new: clock(duration), old: clock(a.duration) });
          } catch (e) {
            state.textContent = t("échec : {err}", { err: e.message });
          }
        }
        progress.textContent = t("Terminé : les Raspis téléchargeront les nouvelles versions au prochain passage.");
        const reload = Object.assign(document.createElement("button"), { textContent: t("Recharger la page"), className: "secondary" });
        reload.addEventListener("click", () => location.reload());
        go.replaceWith(reload);
      });
    }
    scanBtn.disabled = false;
  });
}
