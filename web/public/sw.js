const CACHE_NAME = "two-public-static-v4";
const OFFLINE_URL = "/offline.html";
const SHOPPING_URL = "/offline-shopping";

// Only the public document shared by all offline sections can be used as the app
// shell. Publish it last, after its complete versioned JS/CSS is available.
async function prepareShopping(cache, build) {
  const previous = await cache.match(SHOPPING_URL);
  if (previous && build && (await previous.text()).includes('data-two-build="' + build + '"')) return;
  const response = await fetch(SHOPPING_URL, {cache:"no-store",redirect:"error",credentials:"omit"});
  if (!response.ok || !response.headers.get("content-type")?.includes("text/html") ||
      /private|no-store/i.test(response.headers.get("cache-control") || "")) return;
  const html = await response.clone().text();
  if (!html.includes('data-shopping-shell="1"')) return;
  const assets = new Set();
  for (const match of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+?\.(?:js|css)(?:\?[^"]*)?)"/g)) {
    assets.add(match[1].replaceAll("&amp;", "&"));
  }
  if (!assets.size) return;
  await Promise.all([...assets].map(async path => {
    if (await cache.match(path)) return;
    const asset = await fetch(path,{redirect:"error",credentials:"omit"});
    if (!asset.ok || !/javascript|text\/css/i.test(asset.headers.get("content-type") || "") ||
        /private|no-store/i.test(asset.headers.get("cache-control") || "")) throw Error("shopping asset");
    await cache.put(path,asset);
  }));
  await cache.put(SHOPPING_URL,response);
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const response = await fetch(OFFLINE_URL, {cache:"no-store"});
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) throw Error("offline shell");
    await cache.put(OFFLINE_URL, response);
    await prepareShopping(cache).catch(()=>{}); // Keep the generic offline page during a partial rollout.
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  // Keep old, versioned Next assets for other windows. Never navigate a
  // client on activation: it can still have drafts or unfinished uploads.
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  if (event.data === "TWO_SKIP_WAITING") self.skipWaiting();
  if (event.data?.type === "TWO_PREPARE_SHOPPING" && /^[a-f0-9-]{36}$/.test(event.data.build)) {
    event.waitUntil(caches.open(CACHE_NAME).then(cache=>prepareShopping(cache,event.data.build)).catch(()=>{}));
  }
});

self.addEventListener("pushsubscriptionchange",event=>{
  event.waitUntil(self.clients.matchAll({type:"window"}).then(windows=>{
    for(const client of windows)client.postMessage("TWO_PUSH_REFRESH");
  }));
});

self.addEventListener("push", (event) => {
  let tag, hint, partnerBody, partnerTitle, test=false;
  try {
    const data = event.data?.json();
    if(data?.type==="message" && typeof data.hint==="string" && /^[a-f0-9]{32}$/.test(data.hint)) hint=data.hint;
    test=data?.type==="push_test";
    if (typeof data?.tag === "string" && /^two-[a-f0-9]{24}$/.test(data.tag)) tag = data.tag;
    if (tag && data?.type==="partner_reminder") {
      partnerBody="У вас новое напоминание.";
      if (data.title==="TWO · Напоминание о событии" && typeof data.body==="string" &&
        data.body.length<=280 && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(data.body)) {
        partnerTitle=data.title;
        partnerBody=data.body;
      }
    }
  } catch { /* Notification content and destinations stay fixed in the worker. */ }
  if(hint)event.waitUntil((async()=>{
    try{
      const response=await fetch("/api/messaging/unread",{cache:"no-store",credentials:"same-origin",signal:AbortSignal.timeout(5000)});
      if(response.status===401)return self.navigator.clearAppBadge?.();
      if(!response.ok)return;
      const n=(await response.json()).data?.unread;
      if(Number.isSafeInteger(n)&&n>=0)await self.navigator.setAppBadge?.(n);
    }catch{/* Foreground sync reconciles badges. */}
  })());
  event.waitUntil((async()=>{
    const options = {
    body: hint?"У вас новое сообщение в TWO":test?"Проверка уведомлений TWO":partnerBody||"В TWO есть новое напоминание.",
    icon: "/icon1",
    badge: "/icon1",
    ...(tag ? { tag } : {}),
    renotify: false,
    data: hint?{hint}:!test && tag?{reminder:tag}:{ path: "/space" },
    };
    try { await self.registration.showNotification(partnerTitle || "TWO", options); }
    catch {
      try { await self.registration.showNotification("TWO", {body:options.body,data:options.data}); }
      catch {
        console.error("[push] notification_display_failed");
        throw new Error("notification_display_failed");
      }
    }
  })());
});

function canNavigate(client) {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const finish = ready => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(ready);
    };
    const timer = setTimeout(() => finish(false), 600);
    channel.port1.onmessage = event => finish(event.data === true);
    try { client.postMessage("TWO_NAVIGATION_CHECK", [channel.port2]); }
    catch { finish(false); }
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const hint=event.notification.data?.hint;
    const url=new URL("/space", self.location.origin);
    if(typeof hint==="string" && /^[a-f0-9]{32}$/.test(hint))url.search="?tab=chats&push="+hint;
    else if (/^two-[a-f0-9]{24}$/.test(event.notification.data?.reminder)) {
      url.search="?tab=calendar&reminder="+event.notification.data.reminder;
    }
    const target=url.href;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      if (!await canNavigate(client)) continue;
      const navigated = await client.navigate(target).catch(()=>null);
      if (navigated) return navigated.focus();
    }
    return self.clients.openWindow(target);
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  // Never cache API, navigation, RSC or personalized responses.
  if (url.pathname.startsWith("/api/") || request.mode === "navigate" || url.searchParams.has("_rsc") || request.headers.has("RSC")) {
    if (request.mode === "navigate") {
      event.respondWith(fetch(request).catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        if (["/", "/space", SHOPPING_URL].includes(url.pathname)) {
          const shell = await cache.match(SHOPPING_URL);
          if (shell) return shell;
        }
        return (await cache.match(OFFLINE_URL)) || Response.error();
      }));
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
      if (response.ok && response.type === "basic" && !/private|no-store/i.test(cacheControl)) await cache.put(request, response.clone()).catch(()=>{});
      return response;
    } catch (error) {
      return (await cache.match(request)) || Promise.reject(error);
    }
  })());
});
