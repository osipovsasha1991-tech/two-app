import assert from "node:assert/strict";
import test from "node:test";
import { createIsolatedE2eEnvironment, getE2eServerConfig } from "../scripts/e2e-server.mjs";

test("E2E app server accepts only explicit local HTTP origins", () => {
  assert.deepEqual(getE2eServerConfig({ TWO_E2E_APP_URL: "http://127.0.0.1:3456" }), { origin: "http://127.0.0.1:3456", port: 3456 });
  assert.deepEqual(getE2eServerConfig({ TWO_E2E_APP_URL: "http://127.0.0.1" }), { origin: "http://127.0.0.1", port: 3000 });
  assert.throws(() => getE2eServerConfig({ TWO_E2E_APP_URL: "https://only-two.ru" }), /restricted/u);
  assert.throws(() => getE2eServerConfig({ TWO_E2E_APP_URL: "http://localhost:3000" }), /restricted/u);
});

test("E2E child environment replaces database, mail, storage, and worker settings with inert local values", () => {
  const env = createIsolatedE2eEnvironment("http://127.0.0.1:3456", {
    PATH: "test-path",
    DB_HOST: "production-secret-host",
    DB_PASSWORD: "production-db-secret",
    SMTP_PASSWORD: "production-mail-secret",
    S3_SECRET_ACCESS_KEY: "production-s3-secret",
    TWO_DEPLOYMENT_ENV: "staging",
    NOTIFICATION_WORKER_SECRET: "production-worker-secret",
  });
  assert.equal(env.DB_HOST, "127.0.0.1");
  assert.equal(env.DB_PORT, "1");
  assert.equal(env.TWO_DEPLOYMENT_ENV, "local-e2e");
  assert.equal(env.PORT, "3456");
  assert.equal(env.APP_URL, "http://127.0.0.1:3456");
  assert.equal(env.SMTP_HOST, "127.0.0.1");
  assert.equal(env.S3_ENDPOINT, "https://127.0.0.1:1");
  assert.doesNotMatch(JSON.stringify(env), /production-secret|production-db|production-mail|production-s3|production-worker/u);
});
