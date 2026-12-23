// Bibliothèque MP3 : boutons ✂ (un fichier) et « Analyser toute la bibliothèque » (en lot).
import { analyse, cutMp3, envelope, MIN_SILENCE } from "./trim.js";
import { uploadToBlob } from "./upload.js";

const root = document.getElementById("trim-config");
if (root) {
  const cfg = root.dataset;
  const csrf = () => document.querySelector('meta[name="csrf-token"]').content;
  const LOCALE = { ar: "ar-u-nu-latn" }[document.documentElement.lang] || document.documentElement.lang;
  const fmt = (s) => `${s.toLocaleString(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${document.documentElement.lang === "ar" ? "ث" : "s"}`;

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

  // ------------------------------------------------------------ un fichier : fenêtre avec forme d'onde
  const dlg = document.getElementById("trim-dialog");
  const canvas = dlg.querySelector("canvas");
  const slider = dlg.querySelector("input[type=range]");
  const info = dlg.querySelector(".trim-info");
  const status = dlg.querySelector(".trim-status");
  const apply = dlg.querySelector(".trim-apply");
  const preview = dlg.querySelector(".trim-preview");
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
    playFrom(buffer, t, onEnd) {
      this.stop();
      this.ctx ||= new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === "suspended") this.ctx.resume();
      const node = this.ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(this.ctx.destination);
      node.onended = () => { if (this.node === node) { this.node = null; onEnd(); } };
      this.offset = t;
      this.startedAt = this.ctx.currentTime;
      node.start(0, t);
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
  const VIEW = 20;   // secondes affichées
  let current = null;
  // Redessine à chaque image pendant la lecture : la tête de lecture avance en même temps que le son.
  let raf = 0;
  const follow = () => { draw(); if (!player.paused) raf = requestAnimationFrame(follow); };

  function draw() {
    if (!current) return;
    const { env, cut, silence } = current;
    const w = (canvas.width = canvas.clientWidth * devicePixelRatio);
    const h = (canvas.height = canvas.clientHeight * devicePixelRatio);
    const g = canvas.getContext("2d");
    const css = getComputedStyle(document.documentElement);
    g.clearRect(0, 0, w, h);
    const x = (t) => (t / VIEW) * w;
    g.fillStyle = css.getPropertyValue("--secondary");
    g.fillRect(0, 0, x(cut), h);                               // partie retirée
    g.fillStyle = css.getPropertyValue("--accent");
    const peak = Math.max(...env, 0.01);
    env.forEach((v, i) => {
      const bh = Math.max(1, (v / peak) * (h * 0.9));
      g.globalAlpha = (i / env.length) * VIEW < cut ? 0.35 : 1;
      g.fillRect((i / env.length) * w, (h - bh) / 2, Math.max(1, w / env.length - 1), bh);
    });
    g.globalAlpha = 1;
    g.fillStyle = css.getPropertyValue("--bad");
    g.fillRect(x(cut) - devicePixelRatio, 0, 2 * devicePixelRatio, h);   // point de coupe
    // Tête de lecture : suit le son pendant l'écoute.
    if (!player.paused && player.currentTime <= VIEW) {
      g.fillStyle = css.getPropertyValue("--text");
      g.fillRect(x(player.currentTime) - devicePixelRatio / 2, 0, devicePixelRatio * 1.5, h);
      g.beginPath();
      g.moveTo(x(player.currentTime) - 5 * devicePixelRatio, 0);
      g.lineTo(x(player.currentTime) + 5 * devicePixelRatio, 0);
      g.lineTo(x(player.currentTime), 7 * devicePixelRatio);
      g.fill();
    }
    info.textContent = t("Silence détecté : {silence} — le fichier commencera à {cut}", { silence: fmt(silence), cut: fmt(cut) })
      + (!player.paused ? ` · ${t("lecture : {time}", { time: fmt(player.currentTime) })}` : "");
    apply.disabled = cut < 0.05;
  }

  document.querySelectorAll(".trim-btn").forEach((btn) => btn.addEventListener("click", async () => {
    const file = fileOf(btn);
    dlg.querySelector("h2").textContent = t("Couper le silence — {name}", { name: file.name });
    status.textContent = t("Analyse du fichier…");
    info.textContent = "";
    current = null;
    apply.disabled = true;
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    dlg.showModal();
    try {
      const a = await analyse(file.url);
      current = { file, ...a, env: envelope(a.audio, VIEW, 400) };
      slider.max = Math.min(VIEW, a.audio.duration).toFixed(2);
      slider.value = a.cut;
      status.textContent = a.silence < MIN_SILENCE ? t("Pas de silence notable au début : rien à couper.") : "";
      draw();
    } catch (e) {
      status.textContent = t("Analyse impossible : {err}", { err: e.message });
    }
  }));

  slider.addEventListener("input", () => { if (current) { current.cut = +slider.value; draw(); } });
  canvas.addEventListener("click", (e) => {
    if (!current) return;
    const r = canvas.getBoundingClientRect();
    current.cut = Math.max(0, Math.min(+slider.max, ((e.clientX - r.left) / r.width) * VIEW));
    slider.value = current.cut;
    draw();
  });
  preview.addEventListener("click", () => {
    if (!current) return;
    if (!player.paused) { stopPreview(); return; }
    player.playFrom(current.audio, current.cut, stopPreview);
    preview.textContent = t("⏸ Pause");
    cancelAnimationFrame(raf);
    follow();
  });
  function stopPreview() {
    player.stop();
    cancelAnimationFrame(raf);
    preview.textContent = t("▶ Écouter à partir du point de coupe");
    draw();
  }
  dlg.addEventListener("close", stopPreview);
  dlg.querySelector(".trim-cancel").addEventListener("click", () => dlg.close());

  apply.addEventListener("click", async () => {
    if (!current) return;
    apply.disabled = true;
    try {
      const { blob, cutAt } = cutMp3(current.buffer, current.cut);
      status.textContent = t("Coupé à {time}…", { time: fmt(cutAt) });
      await replace(current.file, blob, (m) => { status.textContent = t("Remplacement : {status}", { status: m }); });
      location.reload();
    } catch (e) {
      status.textContent = t("Échec : {err}", { err: e.message });
      apply.disabled = false;
    }
  });

  // ------------------------------------------------------------ toute la bibliothèque
  const scanBtn = document.getElementById("trim-scan");
  const results = document.getElementById("trim-results");
  scanBtn?.addEventListener("click", async () => {
    scanBtn.disabled = true;
    const files = [...document.querySelectorAll(".trim-btn")].map(fileOf);
    results.innerHTML = `<p class="muted" id="trim-progress"></p><div class="table-wrap"><table class="compact"><thead>
      <tr><th></th><th>${t("Fichier")}</th><th>${t("Silence au début")}</th><th>${t("État")}</th></tr></thead><tbody></tbody></table></div>`;
    const tbody = results.querySelector("tbody");
    const progress = document.getElementById("trim-progress");
    const found = [];
    for (const [i, f] of files.entries()) {
      progress.textContent = t("Analyse {i} / {n} : {name}", { i: i + 1, n: files.length, name: f.name });
      const tr = document.createElement("tr");
      tr.innerHTML = "<td></td><td></td><td></td><td></td>";
      tr.children[1].append(Object.assign(document.createElement("bdi"), { textContent: f.name, dir: "ltr" }));
      tbody.appendChild(tr);
      try {
        const a = await analyse(f.url);
        tr.children[2].textContent = fmt(a.silence);
        if (a.silence >= MIN_SILENCE) {
          const cb = Object.assign(document.createElement("input"), { type: "checkbox", checked: true });
          tr.children[0].appendChild(cb);
          tr.children[3].textContent = t("à couper");
          found.push({ f, a, cb, tr });
        } else {
          tr.children[3].textContent = t("ok");
          tr.classList.add("muted");
        }
      } catch (e) {
        tr.children[3].textContent = t("analyse impossible : {err}", { err: e.message });
      }
    }
    progress.textContent = found.length
      ? t("{n} fichier(s) avec plus de {time} de silence au début.", { n: found.length, time: fmt(MIN_SILENCE) })
      : t("Aucun fichier n'a de silence notable au début.");
    if (found.length) {
      const go = Object.assign(document.createElement("button"), { textContent: t("✂ Couper la sélection") });
      results.appendChild(go);
      go.addEventListener("click", async () => {
        go.disabled = true;
        for (const { f, a, cb, tr } of found.filter((x) => x.cb.checked)) {
          cb.disabled = true;
          try {
            const { blob, cutAt } = cutMp3(a.buffer, a.cut);
            await replace(f, blob, (m) => { tr.children[3].textContent = m; });
            tr.children[3].textContent = t("coupé à {time} ✔", { time: fmt(cutAt) });
          } catch (e) {
            tr.children[3].textContent = t("échec : {err}", { err: e.message });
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
