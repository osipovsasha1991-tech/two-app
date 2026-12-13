import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { isLocalIntegrationMode } from "../scripts/local-integration.mjs";
import { waitForLocalApp } from "../scripts/local-readiness.mjs";
import { summarizeLogs } from "../scripts/local-ci-diagnostics.mjs";
import {
  assertLocalIntegrationAppConfig,
  assertLocalIntegrationTestTarget,
  LOCAL_INTEGRATION_CONFIRMATION,
  LOCAL_INTEGRATION_APP_URL,
  LOCAL_INTEGRATION_DB,
  LOCAL_INTEGRATION_S3,
  LOCAL_INTEGRATION_SMTP,
  LOCAL_INTEGRATION_PG_CA_FILE,
} from "../src/lib/local-integration-config-core.mjs";

const production = [
  { host: "b2ab9b1dbde9d9c638ae785a.twc1.net", port: 5432, database: "default_db" },
  { host: "104.171.139.181", port: 5432, database: "default_db" },
];

test("readiness waits for the proxied HTTPS health endpoint, only accepting 204", async () => {
  const statuses = [502, 200, 204];
  const urls = [];
  await waitForLocalApp({ pause: async () => {}, request: async (url, options) => {
    urls.push([url, options.redirect, options.signal instanceof AbortSignal]);
    return new Response(null, { status: statuses.shift() });
  } });
  assert.deepEqual(urls, Array(3).fill(["https://two.test:13443/api/health", "error", true]));
});

test("readiness has a hard deadline and container diagnostics never echo raw input", async () => {
  let time = 0;
  await assert.rejects(waitForLocalApp({
    now: () => time, timeout: 1500, pause: async (ms) => { time += ms; },
    request: async () => { throw new Error("sensitive-example", { cause: { code: "ENOTFOUND" } }); },
  }), (error) => !error.message.includes("sensitive-example") && /attempts=2, last=ENOTFOUND/.test(error.message));
  assert.equal(time, 1500);
  const summary = summarizeLogs('{"status":502,"msg":"lookup app","header":"sensitive-example"}');
  assert.match(summary, /upstreamDns=1.*badGateway=1/);
  assert.doesNotMatch(summary, /sensitive-example|header/);
});

test("the fixed local release gate is an accepted orchestration mode", () => {
  assert.equal(isLocalIntegrationMode("release-gate"), true);
  assert.equal(isLocalIntegrationMode("e2e"), true);
  assert.equal(isLocalIntegrationMode("unknown"), false);
});

function appConfig(overrides = {}) {
  return {
    TWO_DEPLOYMENT_ENV: "local-integration",
    TWO_LOCAL_INTEGRATION_CONFIRM: LOCAL_INTEGRATION_CONFIRMATION,
    TWO_LOCAL_PUSH_TRANSPORT: "1",
    NODE_ENV: "production",
    APP_URL: LOCAL_INTEGRATION_APP_URL,
    DB_HOST: LOCAL_INTEGRATION_DB.host,
    DB_PORT: String(LOCAL_INTEGRATION_DB.port),
    DB_NAME: LOCAL_INTEGRATION_DB.database,
    DB_USER: LOCAL_INTEGRATION_DB.runtimeRole,
    DB_PASSWORD: "local-only-runtime-password-value",
    DB_SSL_MODE: "verify-full",
    TWO_LOCAL_PG_CA_FILE: LOCAL_INTEGRATION_PG_CA_FILE,
    S3_ENDPOINT: LOCAL_INTEGRATION_S3.endpoint,
    S3_REGION: LOCAL_INTEGRATION_S3.region,
    S3_BUCKET: LOCAL_INTEGRATION_S3.bucket,
    S3_ACCESS_KEY_ID: "0123456789ABCDEF0123",
    S3_SECRET_ACCESS_KEY: "local-only-s3-secret-value-0123456789abcdef",
    SMTP_HOST: LOCAL_INTEGRATION_SMTP.host,
    SMTP_PORT: String(LOCAL_INTEGRATION_SMTP.port),
    SMTP_USER: LOCAL_INTEGRATION_SMTP.user,
    SMTP_PASSWORD: "local-only-smtp-password",
    SMTP_SECURE: "0",
    STORAGE_CLEANUP_SECRET: "local-only-storage-cleanup-secret-value",
    NOTIFICATION_WORKER_SECRET: "local-only-notification-worker-secret-value",
    NOTIFICATION_SUBSCRIPTION_SECRET: Buffer.alloc(32, 4).toString("base64url"),
    WEB_PUSH_VAPID_PUBLIC_KEY: Buffer.alloc(65, 1).toString("base64url"),
    WEB_PUSH_VAPID_PRIVATE_KEY: Buffer.alloc(32, 2).toString("base64url"),
    WEB_PUSH_CONTACT: "mailto:two-local-integration@example.invalid",
    ...overrides,
  };
}

function testConfig(overrides = {}) {
  const allowed = [{ host: "postgres", port: 5432, database: "two_local_test" }];
  return {
    TWO_LOCAL_INTEGRATION_CONFIRM: LOCAL_INTEGRATION_CONFIRMATION,
    TWO_LOCAL_INTEGRATION_EXECUTION: "container",
    TWO_TEST_DB_DISPOSABLE: "I_UNDERSTAND_THIS_DATABASE_IS_FOR_TESTS_ONLY",
    TWO_TEST_DB_HOST: "postgres",
    TWO_TEST_DB_PORT: "5432",
    TWO_TEST_DB_NAME: "two_local_test",
    TWO_TEST_DB_USER: "two_test_migrator",
    TWO_TEST_DB_PASSWORD: "local-only-migrator-password",
    TWO_TEST_DB_RUNTIME_USER: "two_test_runtime",
    TWO_TEST_DB_RUNTIME_PASSWORD: "local-only-runtime-password",
    TWO_TEST_DB_RUNTIME_ROLE: "two_test_runtime",
    TWO_TEST_DB_SSL: "1",
    TWO_TEST_DB_CA_FILE: LOCAL_INTEGRATION_PG_CA_FILE,
    TWO_TEST_DB_ALLOWLIST: JSON.stringify(allowed),
    PRODUCTION_DB_TARGETS: JSON.stringify(production),
    TWO_TEST_S3_ENDPOINT: LOCAL_INTEGRATION_S3.endpoint,
    TWO_TEST_S3_REGION: LOCAL_INTEGRATION_S3.region,
    TWO_TEST_S3_BUCKET: LOCAL_INTEGRATION_S3.bucket,
    TWO_TEST_S3_ACCESS_KEY_ID: "0123456789ABCDEF0123",
    TWO_TEST_S3_SECRET_ACCESS_KEY: "local-only-s3-secret-value",
    TWO_TEST_S3_ALLOWLIST: JSON.stringify([{ ...LOCAL_INTEGRATION_S3 }]),
    S3_ACCESS_KEY_ID: "0123456789ABCDEF0123",
    S3_SECRET_ACCESS_KEY: "local-only-s3-secret-value",
    ...overrides,
  };
}

test("local integration application accepts only fixed TLS-verified local services", () => {
  assert.equal(assertLocalIntegrationAppConfig(appConfig()), true);
});

test("local integration rejects production, staging, missing confirmation and insecure substitutions", () => {
  for (const overrides of [
    { TWO_LOCAL_INTEGRATION_CONFIRM: undefined },
    { APP_URL: "https://only-two.ru" },
    { DB_HOST: "104.171.139.181", DB_NAME: "default_db" },
    { DB_NAME: "default_db" },
    { DB_SSL_MODE: "disable" },
    { TWO_LOCAL_PG_CA_FILE: "certs/root.crt" },
    { S3_ENDPOINT: "https://s3.twcstorage.ru" },
    { S3_ENDPOINT: "https://s3.two.test:13444" },
    { S3_BUCKET: "two-photos" },
    { SMTP_HOST: "sandbox.smtp.mailtrap.io" },
    { SMTP_SECURE: "1" },
    { TWO_DEPLOYMENT_ENV: "staging", STAGING_DB_HOST: "example.invalid" },
    { ALLOW_PRODUCTION_MIGRATIONS: "1" },
  ]) assert.throws(() => assertLocalIntegrationAppConfig(appConfig(overrides)));
});

test("local test target requires one exact isolated database, protected production denylist, and one local S3 bucket", () => {
  assert.deepEqual(assertLocalIntegrationTestTarget(testConfig()), { host: "postgres", port: 5432, database: "two_local_test" });
  for (const overrides of [
    { TWO_TEST_DB_HOST: "104.171.139.181" },
    { TWO_TEST_DB_PORT: "5432", TWO_TEST_DB_HOST: "127.0.0.1" },
    { TWO_TEST_DB_NAME: "default_db" },
    { TWO_TEST_DB_SSL: "0" },
    { TWO_TEST_DB_DISPOSABLE: undefined },
    { TWO_TEST_DB_ALLOWLIST: "[]" },
    { TWO_TEST_S3_BUCKET: "two-photos" },
    { TWO_TEST_S3_ENDPOINT: "https://s3.twcstorage.ru" },
    { TWO_TEST_S3_ALLOWLIST: "[]" },
    { PRODUCTION_DB_TARGETS: "[]" },
    { TWO_TEST_DB_USER: "two_test_runtime" },
    { TWO_TEST_DB_RUNTIME_USER: "two_test_migrator" },
  ]) assert.throws(() => assertLocalIntegrationTestTarget(testConfig(overrides)));
});

test("local Caddy S3 proxy preserves the signed Host authority including the published HTTPS port", async () => {
  const caddy = await readFile(new URL("../docker/local/Caddyfile", import.meta.url), "utf8");
  assert.match(caddy, /reverse_proxy rustfs:9000\s*\{[\s\S]*?header_up Host \{http\.request\.hostport\}/u);
  assert.doesNotMatch(caddy, /header_up Host \{http\.request\.host\}/u);
  assert.match(caddy, /@local_s3 path \/two-local-integration \/two-local-integration\//u);
});
