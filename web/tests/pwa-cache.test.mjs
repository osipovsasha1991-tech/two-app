import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const serviceWorker = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
const runtime = await readFile(new URL("../src/app/pwa-runtime.tsx", import.meta.url), "utf8");
const globals = await readFile(new URL("../src/app/globals.css", import.meta.url), "utf8");
const layout = await readFile(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
const manifest = await readFile(new URL("../src/app/manifest.ts", import.meta.url), "utf8");
const offline = await readFile(new URL("../public/offline.html", import.meta.url), "utf8");
const logout = await readFile(new URL("../src/app/space/page.tsx", import.meta.url), "utf8");

test("service worker caches only public immutable assets and never private API or navigation responses", () => {
  assert.match(serviceWorker, /const CACHE_NAME = "two-public-static-v3"/u);
  assert.match(serviceWorker, /url\.pathname\.startsWith\("\/api\/"\) \|\| request\.mode === "navigate"/u);
  assert.match(serviceWorker, /const isImmutableAsset = url\.pathname\.startsWith\("\/_next\/static\/"\)/u);
  assert.match(serviceWorker, /const isPublicIcon = .*manifest\.webmanifest/u);
  assert.doesNotMatch(serviceWorker, /caches\.open\([^)]*api/u);
  assert.match(serviceWorker, /two-public-static-/u);
  assert.match(serviceWorker, /names\.filter\(\(name\) => name\.startsWith\("two-public-static-"\)/u);
});

test("offline UI warns that personal data is not saved and update activation is user initiated", () => {
  assert.match(runtime, /Личные данные не сохраняются на устройстве/u);
  assert.match(runtime, /waitingWorker\.postMessage\("TWO_SKIP_WAITING"\)/u);
  assert.match(runtime, /Доступно обновление приложения/u);
});

test("push notifications stay neutral and clicks open the authenticated space", () => {
  assert.match(serviceWorker, /showNotification\("TWO"/u);
  assert.match(serviceWorker, /В TWO есть новое напоминание/u);
  assert.match(serviceWorker, /two-\[a-f0-9\]\{24\}/u);
  assert.match(serviceWorker, /new URL\("\/space", self\.location\.origin\)/u);
  assert.match(logout, /api\/notifications\/push-subscription[\s\S]*?method: "DELETE"[\s\S]*?subscription\.unsubscribe\(\)/u);
});

test("application and PWA force light appearance and retain an explicit future dark-theme hook", () => {
  assert.match(globals, /:root\s*\{[^}]*color-scheme:\s*only light;/su);
  assert.match(globals, /html\s*\{[^}]*color-scheme:\s*only light;/su);
  assert.doesNotMatch(globals, /prefers-color-scheme/u);
  assert.match(globals, /html\[data-theme="dark"\]\s*\{/u);
  assert.match(globals, /html\[data-theme="dark"\][\s\S]*?--color-background:\s*#191d19/u);
  assert.doesNotMatch(layout, /prefers-color-scheme/u);
  assert.match(layout, /themeColor:\s*"#f8f6f0"/u);
  assert.match(layout, /colorScheme:\s*"only light"/u);
  assert.match(layout, /viewportFit:\s*"cover"/u);
  assert.match(layout, /statusBarStyle:\s*"default"/u);
  assert.match(manifest, /background_color:\s*"#f8f6f0"/u);
  assert.match(manifest, /theme_color:\s*"#f8f6f0"/u);
  assert.match(offline, /<meta name="color-scheme" content="light">/u);
  assert.match(offline, /viewport-fit=cover/u);
  assert.match(offline, /<meta name="theme-color" content="#f8f6f0">/u);
  assert.match(offline, /html\s*\{\s*color-scheme:\s*only light;/u);
});
