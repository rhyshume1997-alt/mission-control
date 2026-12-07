/*
 * Mission Control kiosk service worker. Deliberately small.
 *
 * It does two things only:
 *   1. Keeps one static "not reachable" page (kiosk-offline.html) so the installed app shows something calm instead of
 *      the browser's error when the server or network is down. That page holds no data.
 *   2. Caches content-hashed build files under /assets/ (names like kiosk-CYSOIZSm.js). A hash changes with every
 *      release, so a new release never serves an old file.
 *
 * It never touches /api/, never caches a page, a redirect, an error or a response marked private or no-store, and
 * ignores anything that is not a same-origin GET. A 401 sign-in page passes straight through uncached. When the server
 * answers 502, 503 or 504 (which a reverse proxy such as Tailscale Serve does while Mission Control is down), the
 * offline page is shown instead of the proxy's error.
 *
 * Updating: change VERSION whenever this file or kiosk-offline.html changes. The browser re-reads this file on each
 * visit and about hourly while the kiosk stays open; the new worker takes over at once and removes older caches.
 */
const VERSION = "2026-12-07.1";
const SHELL_CACHE = `mc-kiosk-shell-${VERSION}`;
const ASSET_CACHE = "mc-kiosk-assets";
const OFFLINE_URL = "/kiosk-offline.html";
const MAX_ASSETS = 150;
const HASHED_ASSET = /^\/assets\/[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8}\.(?:js|css|woff2?|png|webp|svg)$/;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.add(new Request(OFFLINE_URL, { cache: "reload" }))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("mc-kiosk-") && k !== SHELL_CACHE && k !== ASSET_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const cacheable = (response) =>
  response.ok && response.status === 200 && !response.redirected && response.type === "basic" && !/no-store|private/i.test(response.headers.get("cache-control") || "");

async function trim(cache) {
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ASSETS))) await cache.delete(key);
}

const offline = () => caches.match(OFFLINE_URL).then((hit) => hit || new Response("Mission Control is not reachable.", { status: 503, headers: { "content-type": "text/plain" } }));

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).then((response) => (response.status === 502 || response.status === 503 || response.status === 504 ? offline() : response), () => offline()),
    );
    return;
  }

  if (HASHED_ASSET.test(url.pathname)) {
    event.respondWith(
      caches.open(ASSET_CACHE).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (cacheable(response)) {
          await cache.put(request, response.clone());
          await trim(cache);
        }
        return response;
      }),
    );
  }
});
