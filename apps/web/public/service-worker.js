const CACHE_NAME = "hearalong-shell-v20";
const SHELL_ASSETS = new Set([
  "/theme.css",
  "/appearance.js",
  "/manifest.webmanifest",
  "/hearalong-180.png",
  "/hearalong-192.png",
  "/hearalong-512.png",
]);
const versioned = /^\/assets\/[\w-]+-[\w-]{8,}\.(?:js|css|woff2|png|svg)$/;

function publicResponse(response) {
  return (
    response.ok &&
    !response.redirected &&
    !/(?:^|,)\s*(?:private|no-store)\b/i.test(response.headers.get("Cache-Control") ?? "") &&
    !/(?:^|,)\s*(?:cookie|authorization|\*)(?:\s*,|$)/i.test(response.headers.get("Vary") ?? "")
  );
}

async function cacheApplicationShell() {
  const cache = await caches.open(CACHE_NAME);
  const publicFetch = path => fetch(path, { cache: "no-store", credentials: "omit", redirect: "error" });
  const page = await publicFetch("/");
  if (!publicResponse(page) || !page.headers.get("Content-Type")?.includes("text/html")) return;
  const html = await page.clone().text();
  const assets = new Set(
    [...html.matchAll(/\b(?:src|href)="(\/assets\/[^"]+)"/g)]
      .map(match => match[1])
      .filter(path => versioned.test(path)),
  );
  if (assets.size === 0 || assets.size > 32) return;
  for (const path of [...SHELL_ASSETS, ...assets]) {
    const response = await publicFetch(path);
    if (!publicResponse(response)) {
      if (assets.has(path)) return;
      continue;
    }
    await cache.put(path, response);
  }
  await cache.put("/", page);
}

self.addEventListener("install", event => {
  event.waitUntil(
    (async () => {
      await cacheApplicationShell();
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("message", event => {
  if (event.data === "hearalong-shell-cache") event.ports[0]?.postMessage(CACHE_NAME);
});

self.addEventListener("activate", event => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter(name => name.startsWith("hearalong-shell-") && name !== CACHE_NAME)
          .map(name => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  const shell = request.mode === "navigate" && (url.pathname === "/" || url.pathname === "/index.html");
  const asset = !url.search && (SHELL_ASSETS.has(url.pathname) || versioned.test(url.pathname));
  if (!shell && !asset) return;
  event.respondWith(
    fetch(request).catch(async () => {
      const cache = await caches.open(CACHE_NAME);
      return (
        (await cache.match(shell ? "/" : url.pathname)) ??
        new Response("HearAlong is offline.", { status: 503, headers: { "Content-Type": "text/plain" } })
      );
    }),
  );
});
