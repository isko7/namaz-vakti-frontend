// Service worker de Namaz Vakti, servi à la racine (/sw.js) pour couvrir tout le site. Version {{ version }}.
// Il rend le site installable comme une appli et affiche une page « Pas de connexion » quand le réseau manque.
// Rien d'autre n'est mis en cache : en ligne, chaque page et chaque fichier viennent du serveur, comme avant.
const CACHE = "namaz-vakti-{{ version }}";
const OFFLINE = "/offline";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.add(new Request(OFFLINE, { cache: "reload" })))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);   // anciennes versions
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  // Seulement l'ouverture des pages (GET) : formulaires, appels de données, MP3 et fichiers passent tels quels.
  if (req.mode !== "navigate" || req.method !== "GET") return;
  event.respondWith(
    fetch(req).catch(async () => (await caches.match(OFFLINE)) || Response.error()),
  );
});
