import assert from "node:assert/strict";
import { test } from "node:test";

const enabled = process.env.TWO_ENABLE_API_SMOKE_TESTS === "1";

function localBaseUrl() {
  if (!process.env.TWO_TEST_APP_URL) throw new Error("TWO_TEST_APP_URL is required when API smoke tests are explicitly enabled.");
  let url;
  try { url = new URL(process.env.TWO_TEST_APP_URL); } catch { throw new Error("TWO_TEST_APP_URL must be a valid local URL."); }
  if (!(["localhost", "127.0.0.1", "::1"].includes(url.hostname)) || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("API smoke tests may target localhost only and cannot include credentials.");
  }
  return url.origin;
}

test("API smoke: auth, couple and photo endpoints enforce origin and session boundaries", { skip: !enabled && "Set TWO_ENABLE_API_SMOKE_TESTS=1 only for a locally running test app." }, async () => {
  const base = localBaseUrl();
  const auth = await fetch(`${base}/api/auth/me`, { cache: "no-store" });
  assert.equal(auth.status, 401);

  const stateChanging = [
    ["/api/couples/create", "POST"],
    ["/api/couples/join", "POST"],
    ["/api/couples/leave", "POST"],
    ["/api/couples/invite", "POST"],
    ["/api/couples/photos", "POST"],
    ["/api/profile", "PATCH"],
    ["/api/profile/avatar", "POST"],
  ];
  for (const [path, method] of stateChanging) {
    const denied = await fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(denied.status, 403, `${method} ${path} should reject a missing browser Origin before work`);
    const unauthenticated = await fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json", Origin: base }, body: "{}" });
    assert.equal(unauthenticated.status, 401, `${method} ${path} should reject an unauthenticated session`);
  }
});
