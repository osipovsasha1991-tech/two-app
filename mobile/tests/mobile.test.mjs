import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { apiPath, nativeFetch } from "../src/api.ts";
import { incomingRoute, localRoute } from "../src/routes.ts";

const base = "capacitor://localhost/auth";

test("TWO routes preserve supported event, trip and invitation parameters", () => {
  const id = "526cf3ba-6d3e-4d86-b0f4-f1691b7df503";
  const path = "/space?tab=collection&trip=" + id;
  assert.equal(incomingRoute("https://only-two.ru" + path), path);
  assert.equal(incomingRoute("two://space?tab=calendar"), "/space?tab=calendar");
  const join = "/join/" + "a".repeat(64);
  assert.equal(incomingRoute("https://only-two.ru" + join), join);
  assert.equal(incomingRoute("https://only-two.ru" + join, "https://stage.only-two.ru"), null);
  assert.equal(incomingRoute("https://stage.only-two.ru" + join, "https://stage.only-two.ru"), join);
  assert.equal(localRoute("/auth?next=" + join), "/auth?next=" + encodeURIComponent(join));
});

test("reject lookalike domains, custom-scheme secrets and open redirects", () => {
  for (const raw of ["http://only-two.ru/space", "https://only-two.ru.invalid/space", "https://user@only-two.ru/space",
    "two://join/" + "a".repeat(64), "two://space?token=test", "https://only-two.ru/api/auth/logout",
    "https://only-two.ru/auth/reset-password?token=bad", "https://only-two.ru/space?tab=home&tab=calendar",
    "https://only-two.ru/space?trip=oops", "two://space?tab=unknown", "broken"]) {
    assert.equal(incomingRoute(raw), null);
  }
  assert.equal(localRoute("/auth?next=%2F%2Fexample.invalid"), null);
  assert.equal(localRoute("//example.invalid/space"), null);
});

test("native path mapping rejects remote, internal, malformed and non-API destinations", () => {
  assert.equal(apiPath("/api/auth/me", base), "/api/auth/me");
  assert.equal(apiPath("capacitor://localhost/api/auth/register?next=%2Fsetup", base), "/api/auth/register?next=%2Fsetup");
  for (const path of ["https://only-two.ru/api/auth/me", "//example.invalid/api/profile", "capacitor://invalid/api/profile",
    "/api/internal/storage-cleanup", "/api/health", "/api/couples/%2F..", "/api/profile#bad", "/setup"]) {
    assert.throws(() => apiPath(path, base));
  }
});

test("bridge contract preserves HTTP status and JSON, ignores arbitrary headers, blocks Web Push", async () => {
  const calls = [];
  const send = nativeFetch(async options => {
    calls.push(options);
    return { status: 403, json: JSON.stringify({ error: "Запрос отклонён." }) };
  }, base);
  const response = await send("/api/couples/mine", {
    method: "PATCH", body: "{}", headers: { "X-Two-Time-Zone": "Europe/Moscow", "X-Untrusted": "ignored" },
  });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "Запрос отклонён." });
  assert.equal((await send("/api/notifications/push-subscription")).status, 501);
  await assert.rejects(send("/api/auth/me", { signal: AbortSignal.abort() }));
  assert.deepEqual(calls, [{ path: "/api/couples/mine", method: "PATCH", body: "{}", timeZone: "Europe/Moscow" }]);
});

test("network failure never replays mutations or displays raw native errors", async () => {
  let count = 0;
  const send = nativeFetch(async () => { count++; throw new Error("transport details"); }, base);
  await assert.rejects(send("/api/couples/create", { method: "POST" }), /Не удалось связаться/);
  assert.equal(count, 1);
});

test("local build excludes PWA runtime, maps, server settings and credential markers", () => {
  const files = readdirSync("dist", { recursive: true, withFileTypes: true }).filter(file => file.isFile());
  assert.ok(files.some(file => file.name.endsWith(".css")));
  for (const file of files) {
    const source = readFileSync(file.parentPath + "/" + file.name, "utf8");
    assert.ok(/^(index\.html|[\w-]+\.(js|css))$/.test(file.name));
    assert.ok(!/DB_PASSWORD|SMTP_PASSWORD|S3_SECRET|BEGIN [\w ]*PRIVATE KEY|postgres(ql)?:\/\/|two_session|serviceWorker\.register\(|__next_f|\/_next\/|SQLSTATE/.test(source),
      "Unexpected marker in " + file.name);
  }
  const html = readFileSync("dist/index.html", "utf8");
  assert.match(html, /lang="ru"/);
  assert.match(html, /viewport-fit=cover/);
  assert.doesNotMatch(html, /(?:src|href)="https?:/);
});

test("Capacitor and both Xcode configurations package the same local-only application", () => {
  const config = JSON.parse(readFileSync("capacitor.config.json", "utf8"));
  assert.equal(config.appId, "ru.only-two.app");
  assert.equal(config.webDir, "dist");
  assert.equal(config.server, undefined);
  assert.equal(config.plugins.CapacitorCookies.disabled, true);
  assert.equal(config.plugins.CapacitorHttp.disabled, true);
  assert.equal(config.loggingBehavior, "none");
  const project = readFileSync("ios/App/App.xcodeproj/project.pbxproj", "utf8");
  for (const key of ["PRODUCT_BUNDLE_IDENTIFIER = ru.only-two.app;", "PRODUCT_BUNDLE_IDENTIFIER = ru.only-two.app.widgets;"]) {
    assert.equal(project.split(key).length - 1, 2);
  }
  for (const key of ["MARKETING_VERSION = 1.0.0;", "CURRENT_PROJECT_VERSION = 1;"]) {
    assert.equal(project.split(key).length - 1, 4);
  }
  assert.equal(project.split("IPHONEOS_DEPLOYMENT_TARGET = 17.0;").length - 1, 6);
  assert.ok(project.includes("PrivacyInfo.xcprivacy in Resources"));
  assert.ok(project.includes("TwoAPI.swift in Sources"));
  assert.ok(project.includes("SessionStore.swift in Sources"));
  const swift = readFileSync("ios/App/CapApp-SPM/Package.swift", "utf8");
  assert.ok(swift.includes("platforms: [.iOS(.v17)]"));
  for (const plugin of ["App", "Calendar", "Camera", "Haptics", "Network", "Keyboard", "Share", "PushNotifications"]) {
    assert.ok(swift.includes('.product(name: "Capacitor' + plugin + '"'));
  }
});
