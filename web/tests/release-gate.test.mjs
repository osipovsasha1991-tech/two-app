import assert from "node:assert/strict";
import test from "node:test";
import { validateFullReleaseGate } from "../scripts/release-gate-core.mjs";
import { runReleaseGate } from "../scripts/release-gate.mjs";

function validEnv() {
  const pg = { host: "127.0.0.1", port: 55432, database: "two_test" };
  return {
    TWO_RELEASE_GATE_FULL: "1",
    TWO_ENABLE_PG_INTEGRATION_TESTS: "1",
    TWO_ENABLE_S3_INTEGRATION_TESTS: "1",
    TWO_ENABLE_API_SMOKE_TESTS: "1",
    TWO_TEST_DB_DISPOSABLE: "I_UNDERSTAND_THIS_DATABASE_IS_FOR_TESTS_ONLY",
    TWO_TEST_DB_HOST: pg.host,
    TWO_TEST_DB_PORT: String(pg.port),
    TWO_TEST_DB_NAME: pg.database,
    TWO_TEST_DB_USER: "two_test_migrator",
    TWO_TEST_DB_PASSWORD: "unit-only-migrator-password",
    TWO_TEST_DB_RUNTIME_USER: "two_test_runtime",
    TWO_TEST_DB_RUNTIME_PASSWORD: "unit-only-runtime-password",
    TWO_TEST_DB_RUNTIME_ROLE: "two_test_runtime",
    TWO_TEST_DB_ALLOWLIST: JSON.stringify([pg]),
    PRODUCTION_DB_TARGETS: JSON.stringify([{ host: "production.invalid", port: 5432, database: "production" }]),
    TWO_TEST_S3_ENDPOINT: "https://s3.twcstorage.ru",
    TWO_TEST_S3_REGION: "ru-1",
    TWO_TEST_S3_BUCKET: "two-test-integration",
    TWO_TEST_S3_ACCESS_KEY_ID: "unit-only-key",
    TWO_TEST_S3_SECRET_ACCESS_KEY: "unit-only-secret",
    TWO_TEST_S3_ALLOWLIST: JSON.stringify([{ endpoint: "https://s3.twcstorage.ru", region: "ru-1", bucket: "two-test-integration" }]),
    TWO_TEST_APP_URL: "http://127.0.0.1:3000",
    TWO_E2E_APP_URL: "http://127.0.0.1:3001",
  };
}

test("full release gate requires isolated PostgreSQL, S3, API, and local browser targets", () => {
  assert.deepEqual(validateFullReleaseGate(validEnv()), { ok: true, problems: [] });
  const env = validEnv();
  env.TWO_TEST_DB_HOST = "production.invalid";
  env.TWO_TEST_DB_PORT = "5432";
  env.TWO_TEST_DB_NAME = "production";
  assert.equal(validateFullReleaseGate(env).ok, false);
});

test("full release gate rejects S3 and browser targets outside dedicated local/test boundaries", () => {
  const env = validEnv();
  env.TWO_TEST_S3_BUCKET = "two-photos";
  env.TWO_E2E_APP_URL = "https://only-two.ru";
  const result = validateFullReleaseGate(env);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((item) => item.includes("S3 integration target")));
  assert.ok(result.problems.some((item) => item.includes("TWO_E2E_APP_URL")));
});

test("blocked release gate exits before spawning commands and prints no environment values", () => {
  const logs = [];
  let calls = 0;
  const status = runReleaseGate({
    env: { TWO_TEST_DB_PASSWORD: "secret-test-value" },
    run: () => { calls += 1; return { status: 0 }; },
    log: { info: (message) => logs.push(String(message)), error: (message) => logs.push(String(message)) },
  });
  assert.equal(status, 2);
  assert.equal(calls, 0);
  assert.doesNotMatch(logs.join("\n"), /secret-test-value/u);
});
