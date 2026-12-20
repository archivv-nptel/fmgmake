/* FMGMake Offline-First PWA Service Worker (R22-F34 / PR #75) */
const CACHE_PREFIX = "fmgmake-shell-";
const SW_CACHE_VERSION = CACHE_PREFIX + "v2";
const MANIFEST = "/fmgmake-manifest.webmanifest";

// The root URL can resolve to a signed-in workspace. Only pre-cache public assets.
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SW_CACHE_VERSION)
      .then((cache) => cache.add(MANIFEST))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== SW_CACHE_VERSION)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function publicAsset(request) {
  const cache = await caches.open(SW_CACHE_VERSION);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  const policy = response.headers.get("cache-control") ?? "";
  if (response.status === 200 && !response.redirected && !/private|no-store/i.test(policy)) {
    try {
      await cache.put(request, response.clone());
    } catch {
      // Quota or Vary restrictions must not turn a successful download into a failure.
      return response;
    }
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(
      fetch(request).catch(() =>
        Response.json(
          { offline: true, queued: false },
          {
            status: 503,
            headers: { "Cache-Control": "no-store" },
          }
        )
      )
    );
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response("FmgMake is offline. Reconnect and reload this page.", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
          })
      )
    );
    return;
  }
  if (url.pathname === MANIFEST || url.pathname.startsWith("/_next/static/")) {
    event.respondWith(publicAsset(request));
  }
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
