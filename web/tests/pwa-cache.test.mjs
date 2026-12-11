import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const serviceWorker = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
const runtime = await readFile(new URL("../src/app/pwa-runtime.tsx", import.meta.url), "utf8");
const globals = await readFile(new URL("../src/app/globals.css", import.meta.url), "utf8");
const layout = await readFile(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
const logout = await readFile(new URL("../src/app/space/page.tsx", import.meta.url), "utf8");

test("service worker caches only public immutable assets and never private API or navigation responses", () => {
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

test("application follows the operating system light and dark appearance", () => {
  assert.match(globals, /@media \(prefers-color-scheme: dark\)/u);
  assert.match(globals, /--ivory: #191d19/u);
  assert.match(globals, /--paper: #232923/u);
  assert.match(layout, /prefers-color-scheme: light/u);
  assert.match(layout, /prefers-color-scheme: dark/u);
});
