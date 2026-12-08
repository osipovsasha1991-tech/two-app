const CACHE_NAME = "two-public-static-v1";
const OFFLINE_URL = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.add(OFFLINE_URL)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith("two-public-static-") && name !== CACHE_NAME).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data === "TWO_SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  // Never cache API, navigation, RSC or personalized responses.
  if (url.pathname.startsWith("/api/") || request.mode === "navigate" || url.searchParams.has("_rsc") || request.headers.has("RSC")) {
    if (request.mode === "navigate") {
      event.respondWith(fetch(request).catch(async () => (await caches.match(OFFLINE_URL)) || Response.error()));
    }
    return;
  }

  const isImmutableAsset = url.pathname.startsWith("/_next/static/");
  const isPublicIcon = url.pathname === "/two-app-icon.svg" || url.pathname === "/manifest.webmanifest";
  if (!isImmutableAsset && !isPublicIcon) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    if (isImmutableAsset) {
      const cached = await cache.match(request);
      if (cached) return cached;
    }
    try {
      const response = await fetch(request);
      const cacheControl = response.headers.get("Cache-Control") || "";
      if (response.ok && response.type === "basic" && !/private|no-store/i.test(cacheControl)) await cache.put(request, response.clone());
      return response;
    } catch (error) {
      return (await cache.match(request)) || Promise.reject(error);
    }
  })());
});
