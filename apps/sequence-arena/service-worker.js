const CACHE_NAME = "sequence-arena-github-pages-v136";
// Cache Storage is shared by every app on the origin (github.io user sites host several), so
// cleanup only ever touches caches this app created.
const CACHE_PREFIX = "sequence-arena-";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./client/i18n.js",
  "./client/icons.js",
  "./client/board-paint.js",
  "./client/board-render.js",
  "./client/net-client.js",
  "./client/replay-controller.js",
  "./client/sound-bank.js",
  "./client/tutorial.js",
  "./client/stats-view.js",
  "./client/touch-aim.js",
  "./client/engine-text.js",
  "./client/boot-guard.js",
  "./client/bot-worker-client.js",
  "./client/bot-worker.js",
  "./shared/game-core.js",
  "./shared/bot-ai.js",
  "./shared/local-solo.js",
  "./shared/rng.js",
  "./shared/validation.js",
  "./shared/daily.js",
  "./shared/replay.js",
  "./shared/progression.js",
  "./shared/solo-modes.js",
  "./shared/analysis.js",
  "./manifest.webmanifest",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/apple-touch-icon.png",
  "./assets/icon.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      // "no-cache" revalidates each file, so a new worker never precaches the last deploy's
      // copies (a mixed-version app); unchanged files are a cheap 304, not a re-download.
      .then((cache) => cache.addAll(APP_SHELL.map((url) => new Request(url, { cache: "no-cache" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map((key) => caches.delete(key)));
      // Navigation Preload: lets the browser kick off the network request for a navigation
      // (page load) in parallel with SW startup, instead of serialising "wait for SW boot →
      // SW issues fetch". Real-world impact: an extra ~80–250ms cut from LCP on returning
      // visits when the SW had been suspended. Feature-detected because not every UA ships it.
      if (self.registration && self.registration.navigationPreload) {
        try {
          await self.registration.navigationPreload.enable();
        } catch {
          // Older browsers throw on enable(); cache cleanup must still proceed.
        }
      }
      await self.clients.claim();
    })()
  );
});

const NETWORK_TIMEOUT_MS = 3500;
// After one timeout the network is treated as stalled for a while, so the rest of the page
// load (several waves of module imports) answers from cache at once instead of each request
// waiting out its own timeout.
const NETWORK_STALL_MS = 30000;
let networkStalledUntil = 0;

const NON_CACHEABLE_PATHS = new Set([
  "/healthz",
  "/metrics",
  "/ws",
  "/client-error",
  "/csp-report",
  "/sitemap.xml",
  "/robots.txt",
  "/favicon.ico",
]);

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") {
    return;
  }

  // Never intercept WebSocket upgrades or cross-origin fetches.
  if (request.headers.get("upgrade") === "websocket") {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || NON_CACHEABLE_PATHS.has(url.pathname)) {
    return;
  }

  // Network first, so a deploy shows up on the next load. The response streams to the page;
  // the cache copy is written in the background (awaiting cache.put held it back).
  const network = (async () => {
    // For a navigation, the browser may have a preload already in flight. Use it instead
    // of issuing a duplicate request — this is the optimisation Navigation Preload exists
    // for. preloadResponse is undefined when the feature is unsupported or not preloaded.
    const preload = event.preloadResponse ? await event.preloadResponse : null;
    const response = preload || (await fetch(request));
    networkStalledUntil = 0;
    if (response && response.ok && response.type !== "opaque") {
      const copy = response.clone();
      // Navigations are stored under one key: keying by full URL kept a separate copy of
      // index.html for every distinct query string (?room=, ?mode=, ?source=).
      const cacheKey = request.mode === "navigate" ? "./index.html" : request;
      event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy)).catch(() => {}));
    }
    return response;
  })();
  event.waitUntil(network.catch(() => {}));

  event.respondWith(
    (async () => {
      // A connection that accepts but never answers (captive portal, one bar of signal) used
      // to keep an installed, fully cached app from opening at all. Past the timeout the
      // cached copy answers; the network request still finishes in the background.
      const wait = Date.now() < networkStalledUntil ? 0 : NETWORK_TIMEOUT_MS;
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve("timeout"), wait);
      });
      const first = await Promise.race([network.catch(() => "error"), timeout]);
      clearTimeout(timer);
      if (first !== "timeout" && first !== "error") return first;
      // /index.html fallback only on navigations — handing an HTML body to a
      // sub-resource request paints an unstyled page (2026-05-13 dark "all black").
      const cached =
        request.mode === "navigate" ? await caches.match("./index.html") : await caches.match(request);
      if (cached) {
        if (first === "timeout") networkStalledUntil = Date.now() + NETWORK_STALL_MS;
        return cached;
      }
      try {
        return await network;
      } catch {
        return Response.error();
      }
    })()
  );
});
