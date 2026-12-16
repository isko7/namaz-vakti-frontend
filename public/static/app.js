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
