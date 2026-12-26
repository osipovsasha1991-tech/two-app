import { Client } from "pg";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { test } from "node:test";
import { assertLocalIntegrationTestTarget, LOCAL_INTEGRATION_APP_URL, LOCAL_INTEGRATION_CONFIRMATION } from "../../src/lib/local-integration-config-core.mjs";

const enabled = process.env.TWO_ENABLE_API_SMOKE_TESTS === "1";

export function resolveLocalSmokeBaseUrl(env = process.env) {
  if (!env.TWO_TEST_APP_URL) throw new Error("TWO_TEST_APP_URL is required when API smoke tests are explicitly enabled.");
  let url;
  try { url = new URL(env.TWO_TEST_APP_URL); } catch { throw new Error("TWO_TEST_APP_URL must be a valid local URL."); }
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(url.hostname) && ["http:", "https:"].includes(url.protocol);
  const fixedComposeTarget = env.TWO_DEPLOYMENT_ENV === "local-integration" &&
    env.TWO_LOCAL_INTEGRATION_CONFIRM === LOCAL_INTEGRATION_CONFIRMATION &&
    url.origin === LOCAL_INTEGRATION_APP_URL;
  if (!(loopback || fixedComposeTarget) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("API smoke tests may target localhost only and cannot include credentials.");
  }
  return url.origin;
}

test("API smoke target accepts only loopback or the explicitly confirmed fixed local Compose origin", () => {
  assert.equal(resolveLocalSmokeBaseUrl({ TWO_TEST_APP_URL: "http://127.0.0.1:13000" }), "http://127.0.0.1:13000");
  assert.equal(resolveLocalSmokeBaseUrl({
    TWO_TEST_APP_URL: LOCAL_INTEGRATION_APP_URL,
    TWO_DEPLOYMENT_ENV: "local-integration",
    TWO_LOCAL_INTEGRATION_CONFIRM: LOCAL_INTEGRATION_CONFIRMATION,
  }), LOCAL_INTEGRATION_APP_URL);
  assert.throws(() => resolveLocalSmokeBaseUrl({ TWO_TEST_APP_URL: "https://only-two.ru" }));
  assert.throws(() => resolveLocalSmokeBaseUrl({
    TWO_TEST_APP_URL: LOCAL_INTEGRATION_APP_URL,
    TWO_DEPLOYMENT_ENV: "local-integration",
  }));
});

test("API smoke: auth, couple and photo endpoints enforce origin and session boundaries", { skip: !enabled && "Set TWO_ENABLE_API_SMOKE_TESTS=1 only for a locally running test app." }, async () => {
  const base = resolveLocalSmokeBaseUrl();
  const auth = await fetch(`${base}/api/auth/me`, { cache: "no-store" });
  assert.equal(auth.status, 401);
  assert.equal((await fetch(base + "/api/vehicles", { cache: "no-store" })).status, 401);
  assert.equal((await fetch(base + "/api/vehicles?count=1", { cache: "no-store" })).status, 401);
  assert.equal((await fetch(base + "/api/vehicles/files")).status, 401);
  assert.equal((await fetch(base + "/api/vehicles/catalog-photo?make=Toyota&model=Camry")).status, 410);
  if (base === LOCAL_INTEGRATION_APP_URL) {
    const url = base + "/api/internal/storage-cleanup";
    const headers = { Authorization: "Bearer " + process.env.STORAGE_CLEANUP_SECRET };
    assert.equal((await fetch(url, { method: "POST" })).status, 401);
    assert.equal((await fetch(url, { method: "POST", headers, body: "{}" })).status, 400);
    assert.equal((await fetch(url, {method:"POST",headers:{Authorization:"Bearer wrong"}})).status,401);
    const env = process.env;
    const client = new Client({...assertLocalIntegrationTestTarget(env),user:env.TWO_TEST_DB_RUNTIME_USER,
      password:env.TWO_TEST_DB_RUNTIME_PASSWORD,ssl:{ca:await readFile(env.TWO_TEST_DB_CA_FILE),rejectUnauthorized:true}});
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(341,300)");
      const blocked = await Promise.all([1,2].map(()=>fetch(url,{method:"POST",headers})));
      assert.deepEqual(blocked.map(r=>r.status),[409,409]);
      await client.query("ROLLBACK");
    } finally { await client.end(); }
    const cleanup = await fetch(url, { method: "POST", headers });
    assert.equal(cleanup.status, 200);
    assert.equal((await cleanup.json()).success, true);
  }

  const stateChanging = [
    ["/api/couples/create", "POST"],
    ["/api/couples/join", "POST"],
    ["/api/couples/leave", "POST"],
    ["/api/couples/invite", "POST"],
    ["/api/couples/photos", "POST"],
    ["/api/vehicles", "POST"],
    ["/api/vehicles/files", "POST"],
    ["/api/vehicles", "PATCH"],
    ["/api/vehicles", "DELETE"],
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
