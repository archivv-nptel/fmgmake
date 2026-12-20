/* FMGMake Offline-First PWA Service Worker (R22-F34 / PR #75) */
const SW_CACHE_VERSION = "fmgmake-shell-v1";
const SHELL_ASSETS = ["/", "/fmgmake-manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SW_CACHE_VERSION)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== SW_CACHE_VERSION).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") {
    return;
  }
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(JSON.stringify({ offline: true, queued: true }), {
            status: 503,
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
          })
      )
    );
    return;
  }
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) {
        return cached;
      }
      return fetch(request).then((response) => {
        if (response.ok) {
          const clone = response.clone();
          void caches.open(SW_CACHE_VERSION).then((cache) => cache.put(request, clone));
        }
        return response;
      });
    })
  );
});

self.addEventListener("push", (event) => {
  const payload = event.data ? event.data.json() : { title: "FMGMake Alert", body: "New workspace update" };
  event.waitUntil(
    self.registration.showNotification(payload.title || "FMGMake Alert", {
      body: payload.body || "Open workspace to sync",
      tag: payload.tag || "fmgmake-push",
    })
  );
});

self.addEventListener("sync", (event) => {
  if (event.tag === "fmgmake-mutation-sync") {
    event.waitUntil(
      self.clients.matchAll({ type: "window" }).then((clients) => {
        for (const client of clients) {
          client.postMessage({ type: "FMGMAKE_FLUSH_OFFLINE_QUEUE" });
        }
      })
    );
  }
});
