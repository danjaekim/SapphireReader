// Sapphire service worker.
// - Chapters saved "on this device" (Cache Storage "sapphire-offline-v1") are served from there,
//   so they open with no connection and without using data (their page lists are read from the device first).
// - Everything else goes to the network first; if that fails (offline), a saved copy is used.
// - The app itself is kept so it can open offline. The page is always checked for a new version first.
const OFFLINE = "sapphire-offline-v1";
const SHELL = "sapphire-shell-v1";
// Answers given without the NAS carry this header, so the app knows it's offline.
const markOffline = (res) => {
  const headers = new Headers(res.headers);
  headers.set("x-sapphire-offline", "1");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

// Keeps the page and its built files, so the app can open with no connection even as the very first thing
// after being installed or updated (it used to rely on having been opened online under this worker once,
// and showed a blank page and "Turn off Airplane Mode" otherwise).
async function precacheShell() {
  const cache = await caches.open(SHELL);
  const res = await fetch("/", { cache: "reload" });
  if (!res.ok) return;
  const html = await res.clone().text();
  await cache.put("/", res);
  const files = [...new Set([...html.matchAll(/["'(](\/(?:assets\/[^"')\s]+|icon\.svg|manifest\.webmanifest|icon-192\.png|apple-touch-icon\.png))/g)].map((m) => m[1]))];
  await Promise.all(
    files.map(async (f) => {
      try {
        if (await cache.match(f)) return;
        const r = await fetch(f);
        if (r.ok) await cache.put(f, r);
      } catch {
        // Not essential.
      }
    }),
  );
}

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(precacheShell().catch(() => {}));
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Page images: a saved copy first (saves data), the network otherwise.
  if (/^\/api\/(read|dl)\//.test(url.pathname) || /\/thumbnail$/.test(url.pathname)) {
    // Covers are asked for with ?w=<width>, and ?v=<n> after a cover change, and pages with ?retry=<n> after a failed load;
    // the saved copy has neither, so match without it when the network can't answer.
    event.respondWith(
      caches
        .match(req, { cacheName: OFFLINE })
        .then((hit) => hit || fetch(req))
        .catch(() => caches.match(req, { cacheName: OFFLINE, ignoreSearch: true }).then((hit) => hit || Response.error())),
    );
    return;
  }

  // A saved chapter's page list never changes, so it opens straight from this device without waiting on a
  // connection that may be absent or slow (the reader used to sit on "Loading pages…" until the request gave up).
  if (/^\/api\/chapters\/\d+\/pages$/.test(url.pathname)) {
    event.respondWith(caches.match(req, { cacheName: OFFLINE }).then((hit) => hit || fetch(req)));
    return;
  }

  // API: network first, saved copy when offline.
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(
      fetch(req).catch(() =>
        caches
          .match(req, { cacheName: OFFLINE })
          .then((hit) => markOffline(hit || new Response(JSON.stringify({ error: "You're offline." }), { status: 503, headers: { "content-type": "application/json" } }))),
      ),
    );
    return;
  }

  // Built files have content hashes in their names, so a cached copy is always right.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.open(SHELL).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  // The page and icons: network first (so updates arrive), last good copy when offline.
  if (req.mode === "navigate" || /\.(svg|webmanifest)$/.test(url.pathname)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) caches.open(SHELL).then((c) => c.put(req.mode === "navigate" ? "/" : req, res.clone()));
          return res;
        })
        .catch(() =>
          caches
            .match(req.mode === "navigate" ? "/" : req, { cacheName: SHELL, ignoreSearch: true })
            .then((hit) => hit || caches.match("/", { ignoreSearch: true }))
            .then((hit) => hit || Response.error()),
        ),
    );
  }
});
