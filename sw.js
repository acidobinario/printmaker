const CACHE_NAME = "printmaker-web-v12";
const APP_SHELL = [
  "./",
  "./index.html",
  "./css/style.css",
  "./css/studio.css",
  "./js/app.js",
  "./js/studio.js",
  "./js/hplpp-client.js",
  "./LICENSE",
  "./licenses/print_tool/LICENSE",
  "./licenses/print_tool/NOTICE",
  "./manifest.webmanifest",
  "./icons/printmaker-32.png",
  "./icons/printmaker-192.png",
  "./icons/printmaker-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request)
        .then((response) => {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          return response;
        })
        .catch(() => cached);
    })
  );
});
