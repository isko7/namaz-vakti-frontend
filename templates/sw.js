// Service worker de Namaz Vakti, servi à la racine (/sw.js) pour couvrir tout le site. Version {{ version }}.
//
// L'appli s'ouvre tout de suite, même sans réseau : les dernières pages vues (accueil et appareils) sont gardées sur le téléphone et
// affichées aussitôt, puis vérifiées auprès du site (namaz/pages.py) ; app.js les met à jour (« page gardée »).
// - Après l'envoi d'un formulaire, la page suivante vient toujours du site. À la connexion et à la déconnexion, tout est effacé.
// - Les fichiers (style, scripts, icônes) ont une adresse qui change avec leur contenu : une fois reçus, ils ne sont plus redemandés.
// - Sans réseau ni page gardée : page « Pas de connexion ».
const CACHE = "namaz-vakti-{{ version }}", OFFLINE = "/offline";
const PAGES = "pages-1", FILES = "files-1";
const KEPT = /^\/(devices\/\d+)?$/;                               // pages gardées
const VERSION = "X-Page-Version", UNTIL = "X-Page-Until", LIVE = "X-Page-Live", TIME = "X-Page-Time";
const LIVE_BLOCK = /<!--live:([\w-]+)-->([\s\S]*?)<!--\/live-->/g;     // état des Raspis, journal
const JUST_NOW = 10000;                                           // ms : une page reçue il y a moins longtemps est affichée sans vérification

self.addEventListener("install", (event) => {
  // Sans cette règle, Chrome demande la page au site pendant qu'il démarre ce service worker : la base s'ouvrirait à chaque fois.
  if (event.addRoutes) {
    event.addRoutes(["/", "/devices/:id"].map((pathname) => ({ condition: { urlPattern: new URLPattern({ pathname }) }, source: "fetch-event" })))
      .catch(() => { /* simple gain de temps : l'installation continue */ });
  }
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.add(new Request(OFFLINE, { cache: "reload" })))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (![CACHE, PAGES, FILES].includes(name)) await caches.delete(name);   // anciennes versions
    const pages = await caches.open(PAGES), files = await caches.open(FILES), used = new Set();
    for (const req of await pages.keys()) filesOf(await (await pages.match(req)).text()).forEach((path) => used.add(path));
    for (const req of await files.keys()) {
      const { pathname, search } = new URL(req.url);
      if (!used.has(pathname + search)) await files.delete(req);
    }
    await self.clients.claim();
    prepareOpen().catch(() => { /* ce sera pour la prochaine fois */ });   // sans attendre : aucune page ne s'ouvre avant la fin d'« activate »
  })());
});

// ---------------------------------------------------------------- pages gardées
let work = new AbortController();         // ce qui est demandé en arrière-plan ; interrompu quand un formulaire part
let changed = 0;                          // moment du dernier formulaire envoyé
let clearing = Promise.resolve();
const checks = new Map();                 // vérifications en cours ou tout juste finies : chemin → { version, answer }

const filesOf = (html) => new Set(html.match(/\/static\/[\w.-]+\?v=[\w-]+/g));
const bare = (html) => html.replace(LIVE_BLOCK, "").replace(/ data-version="[^"]*"/, "");
const liveOf = (html) => [...html.matchAll(LIVE_BLOCK)].map(([, id, block]) => `<template data-live="${id}">${block}</template>`).join("");

async function read(path) {
  await clearing;
  const res = await (await caches.open(PAGES)).match(path);
  if (!res) return null;
  const { headers } = res;
  return { html: await res.text(), headers, version: headers.get(VERSION), until: headers.get(UNTIL), time: Number(headers.get(TIME)) };
}

/** Garde une page reçue du site, après ses fichiers : elle s'affichera bien même sans réseau. Retourne son texte, ou null si elle ne se garde pas. */
async function keep(path, res, signal) {
  if (res.status >= 500) return null;                              // panne du site : la page gardée reste
  const version = res.headers.get(VERSION);
  if (!res.ok || res.redirected || !version) {                     // déconnexion, accès retiré, « Rester connecté » décoché…
    if (!signal.aborted) await (await caches.open(PAGES)).delete(path);
    return null;
  }
  const html = (await res.text()).replace(/<!--flash-->[\s\S]*?<!--\/flash-->/g, "");
  await Promise.all([...filesOf(html)].map(file));
  if (signal.aborted) return null;
  const headers = new Headers({ [TIME]: Date.now() });
  for (const name of ["Content-Type", "X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy", VERSION, UNTIL]) {
    if (res.headers.has(name)) headers.set(name, res.headers.get(name));
  }
  await (await caches.open(PAGES)).put(path, new Response(html, { headers }));
  return html;
}

/** Va chercher une page en arrière-plan : elle s'ouvrira tout de suite la prochaine fois. */
async function prepare(path) {
  const { signal } = work;
  await keep(path, await fetch(path, { cache: "no-store", signal }), signal);
}

/** Première installation : la page déjà ouverte servira dès la prochaine fois. */
async function prepareOpen() {
  for (const client of await self.clients.matchAll()) {
    const { pathname } = new URL(client.url);
    if (KEPT.test(pathname) && !(await read(pathname))) await prepare(pathname);
  }
}

/** Un formulaire part : ce qui a été demandé avant ne vaut plus rien, et sa réponse remettrait l'ancien cookie de session. */
function halt() {
  work.abort();
  work = new AbortController();
  checks.clear();
}

function forget() {
  halt();
  clearing = caches.delete(PAGES);
  return clearing;
}

/** Demande au site si la page gardée est toujours la bonne. Réponse pour app.js : les blocs « en direct », rien si la page a changé,
    ou 204 si un formulaire est parti entre-temps. */
function verify(path, kept) {
  const running = checks.get(path);
  if (running && running.version === kept.version) return running.answer;
  const { signal } = work, stop = new AbortController(), timer = setTimeout(() => stop.abort(), 20000);
  signal.addEventListener("abort", () => stop.abort());
  const answer = (async () => {
    const res = await fetch(path, { headers: { [VERSION]: kept.version }, cache: "no-store", signal: stop.signal });
    if (res.headers.has(LIVE) || res.status >= 500) return res;
    const html = await keep(path, res, signal);
    if (signal.aborted) throw new Error("interrompu");
    const same = html !== null && bare(html) === bare(kept.html);
    return new Response(same ? liveOf(html) : "", { headers: same ? { [LIVE]: "1" } : {} });
  })().catch((e) => { if (signal.aborted) return new Response(null, { status: 204 }); throw e; });
  const check = { version: kept.version, answer };
  const end = (delay) => { clearTimeout(timer); setTimeout(() => { if (checks.get(path) === check) checks.delete(path); }, delay); };
  answer.then((res) => end(res.ok ? JUST_NOW : 0), () => end(0));
  checks.set(path, check);
  return answer;
}

// ---------------------------------------------------------------- réponses
/** Fichier de /static dont l'adresse contient la version. */
async function file(path) {
  const cache = await caches.open(FILES), kept = await cache.match(path, { ignoreVary: true });
  if (kept) return kept;
  const res = await fetch(path);
  if (res.ok) await cache.put(path, res.clone()).catch(() => { /* plus de place : le fichier sera redemandé */ });
  return res;
}

const show = (kept, unsure) => new Response(unsure ? kept.html.replace("<html", "<html data-kept") : kept.html, { headers: kept.headers });

async function openPage(event, path, search) {
  const req = event.request, keepable = KEPT.test(path) && !search, sent = changed;
  const kept = keepable ? await read(path).catch(() => null) : null;
  const usable = kept && kept.until > new Date().toISOString().slice(0, 10);   // connaît encore les horaires d'aujourd'hui et de demain
  if (usable && kept.time > sent && Date.now() - kept.time < JUST_NOW) return show(kept);
  // Formulaire tout juste envoyé, ou page rechargée exprès : on attend le site.
  if (usable && Date.now() - sent > 60000 && !["reload", "no-cache", "no-store"].includes(req.cache)) {
    event.waitUntil(verify(path, kept).catch(() => { /* sans réseau : app.js le signale et réessaie */ }));
    return show(kept, true);
  }
  const { signal } = work;
  try {
    const res = await fetch(req), copy = keepable ? res.clone() : null;
    if (sent === changed) changed = 0;
    event.waitUntil((async () => {
      const stored = copy && await keep(path, copy, signal) !== null;
      // La page d'ouverture de l'appli reste prête : refaite après un changement, demandée si elle manque.
      if (path !== "/" && (sent ? await read("/") : stored && !(await read("/")))) await prepare("/");
    })().catch(() => { /* ce sera pour la prochaine fois */ }));
    return res;
  } catch (e) {
    return usable ? show(kept, true) : (await caches.match(OFFLINE)) || Response.error();
  }
}

/** Question de app.js : la page affichée (sa version est dans l'en-tête) est-elle toujours la bonne ? */
async function checkPage(req, path) {
  const version = req.headers.get(VERSION), running = checks.get(path);
  if (running && running.version === version) return (await running.answer).clone();
  const kept = await read(path);
  return kept && kept.version === version ? (await verify(path, kept)).clone() : fetch(req);
}

self.addEventListener("fetch", (event) => {
  const req = event.request, url = new URL(req.url), path = url.pathname;
  if (url.origin !== location.origin) return;
  if (path === "/login" || path === "/logout") event.waitUntil(forget());        // jamais la page d'un autre compte
  if (req.method !== "GET") { changed = Date.now(); halt(); return; }            // un formulaire part : le site répond lui-même
  if (req.mode === "navigate") event.respondWith(openPage(event, path, url.search));
  else if (path.startsWith("/static/") && url.searchParams.has("v")) event.respondWith(file(path + url.search).catch(() => fetch(req)));
  else if (req.headers.has(VERSION) && KEPT.test(path)) event.respondWith(checkPage(req, path));
});

self.addEventListener("message", (event) => { if (event.data === "forget") event.waitUntil(forget()); });   // changement de langue
