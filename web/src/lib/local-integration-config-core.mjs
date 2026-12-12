export const LOCAL_INTEGRATION_CONFIRMATION = "I_UNDERSTAND_THIS_IS_LOCAL_ONLY";
export const LOCAL_INTEGRATION_APP_URL = "https://two.test:13443";
export const LOCAL_INTEGRATION_DB = Object.freeze({ host: "postgres", port: 5432, database: "two_local_test", runtimeRole: "two_test_runtime", migratorRole: "two_test_migrator" });
// Presigned URLs are consumed by the browser, so local uploads and private reads
// must use the same host-visible origin as the app. Caddy routes this bucket path
// to RustFS while preserving the signed path and Host header.
export const LOCAL_INTEGRATION_S3 = Object.freeze({ endpoint: LOCAL_INTEGRATION_APP_URL, region: "us-east-1", bucket: "two-local-integration" });
export const LOCAL_INTEGRATION_SMTP = Object.freeze({ host: "mailpit", port: 1025, user: "two-local-integration@example.invalid" });
export const LOCAL_INTEGRATION_PG_CA_FILE = "/run/postgres-public-ca/ca.crt";
export const LOCAL_INTEGRATION_HOST_PG_CA_FILE = ".local-integration/postgres-ca.crt";

const PRODUCTION_DATABASE_TARGETS = Object.freeze([
  { host: "b2ab9b1dbde9d9c638ae785a.twc1.net", port: 5432, database: "default_db" },
  { host: "104.171.139.181", port: 5432, database: "default_db" },
]);
const FORBIDDEN_ONE_SHOT_FLAGS = [
  "ALLOW_PRODUCTION_MIGRATION_ONCE", "ALLOW_PRODUCTION_MIGRATIONS",
  "ALLOW_STAGING_DATABASE_OPERATION", "ALLOW_STAGING_S3_PREFLIGHT", "ALLOW_STAGING_S3_WRITE",
  "ALLOW_PRODUCTION_READONLY_PREFLIGHT", "STAGING_DATABASE_CONFIRM", "STAGING_S3_WRITE_CONFIRM",
];

function exact(value, expected, name) {
  if (value !== expected) throw new Error(`${name} must match the fixed local integration target.`);
}

function hasSecret(value, name, minBytes = 32) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") < minBytes) throw new Error(`${name} must be a local test value of at least ${minBytes} bytes.`);
}

export function assertLocalIntegrationAppConfig(env) {
  exact(env.TWO_DEPLOYMENT_ENV, "local-integration", "TWO_DEPLOYMENT_ENV");
  exact(env.TWO_LOCAL_INTEGRATION_CONFIRM, LOCAL_INTEGRATION_CONFIRMATION, "TWO_LOCAL_INTEGRATION_CONFIRM");
  exact(env.TWO_LOCAL_PUSH_TRANSPORT, "1", "TWO_LOCAL_PUSH_TRANSPORT");
  exact(env.NODE_ENV, "production", "NODE_ENV");
  exact(env.APP_URL, LOCAL_INTEGRATION_APP_URL, "APP_URL");
  if (env.DATABASE_URL) throw new Error("DATABASE_URL is forbidden in local integration mode.");
  for (const name of FORBIDDEN_ONE_SHOT_FLAGS) if (env[name]) throw new Error(`${name} is forbidden in local integration mode.`);
  if (Object.keys(env).some((name) => name.startsWith("STAGING_DB_") || name.startsWith("STAGING_S3_") || name.startsWith("STAGING_SMTP_"))) {
    throw new Error("Staging service variables are forbidden in local integration mode.");
  }

  exact(env.DB_HOST, LOCAL_INTEGRATION_DB.host, "DB_HOST");
  exact(String(env.DB_PORT), String(LOCAL_INTEGRATION_DB.port), "DB_PORT");
  exact(env.DB_NAME, LOCAL_INTEGRATION_DB.database, "DB_NAME");
  exact(env.DB_USER, LOCAL_INTEGRATION_DB.runtimeRole, "DB_USER");
  hasSecret(env.DB_PASSWORD, "DB_PASSWORD");
  exact(env.DB_SSL_MODE, "verify-full", "DB_SSL_MODE");
  exact(env.TWO_LOCAL_PG_CA_FILE, LOCAL_INTEGRATION_PG_CA_FILE, "TWO_LOCAL_PG_CA_FILE");

  exact(env.S3_ENDPOINT, LOCAL_INTEGRATION_S3.endpoint, "S3_ENDPOINT");
  exact(env.S3_REGION, LOCAL_INTEGRATION_S3.region, "S3_REGION");
  exact(env.S3_BUCKET, LOCAL_INTEGRATION_S3.bucket, "S3_BUCKET");
  if (env.S3_ENDPOINT.includes("s3.twcstorage.ru") || env.S3_BUCKET === "two-photos") throw new Error("Production S3 targets are forbidden in local integration mode.");
  if (!/^[A-Za-z0-9]{16,64}$/u.test(env.S3_ACCESS_KEY_ID ?? "")) throw new Error("S3_ACCESS_KEY_ID must be a synthetic local key.");
  hasSecret(env.S3_SECRET_ACCESS_KEY, "S3_SECRET_ACCESS_KEY", 32);

  exact(env.SMTP_HOST, LOCAL_INTEGRATION_SMTP.host, "SMTP_HOST");
  exact(String(env.SMTP_PORT), String(LOCAL_INTEGRATION_SMTP.port), "SMTP_PORT");
  exact(env.SMTP_USER, LOCAL_INTEGRATION_SMTP.user, "SMTP_USER");
  hasSecret(env.SMTP_PASSWORD, "SMTP_PASSWORD", 16);
  exact(env.SMTP_SECURE, "0", "SMTP_SECURE");

  hasSecret(env.STORAGE_CLEANUP_SECRET, "STORAGE_CLEANUP_SECRET");
  hasSecret(env.NOTIFICATION_WORKER_SECRET, "NOTIFICATION_WORKER_SECRET");
  if (!/^[A-Za-z0-9_-]{43}$/u.test(env.NOTIFICATION_SUBSCRIPTION_SECRET ?? "")) throw new Error("NOTIFICATION_SUBSCRIPTION_SECRET must be a base64url 32-byte local key.");
  if (!/^[A-Za-z0-9_-]{87}$/u.test(env.WEB_PUSH_VAPID_PUBLIC_KEY ?? "") || !/^[A-Za-z0-9_-]{43}$/u.test(env.WEB_PUSH_VAPID_PRIVATE_KEY ?? "")) {
    throw new Error("Local Web Push test keys are missing or malformed.");
  }
  if (typeof env.WEB_PUSH_CONTACT !== "string" || !/^mailto:[^\s@]+@[^\s@]+$/u.test(env.WEB_PUSH_CONTACT)) throw new Error("WEB_PUSH_CONTACT must be a local test mailto address.");
  return true;
}

function parseTargetList(raw, name) {
  let targets;
  try { targets = JSON.parse(raw ?? ""); } catch { throw new Error(`${name} must be a JSON array.`); }
  if (!Array.isArray(targets) || !targets.length) throw new Error(`${name} must be a non-empty JSON array.`);
  return targets.map((item) => {
    if (!item || typeof item.host !== "string" || !item.host || item.host !== item.host.trim() ||
        typeof item.database !== "string" || !item.database || item.database !== item.database.trim() ||
        !/^[1-9]\d{0,4}$/u.test(String(item.port)) || Number(item.port) > 65535) throw new Error(`${name} contains a malformed database target.`);
    return { host: item.host, port: Number(item.port), database: item.database };
  });
}

function sameTarget(left, right) {
  return left.host === right.host && left.port === right.port && left.database === right.database;
}

/** Host-side integration clients may use only the fixed loopback-published disposable stack. */
export function assertLocalIntegrationTestTarget(env) {
  exact(env.TWO_LOCAL_INTEGRATION_CONFIRM, LOCAL_INTEGRATION_CONFIRMATION, "TWO_LOCAL_INTEGRATION_CONFIRM");
  exact(env.TWO_TEST_DB_DISPOSABLE, "I_UNDERSTAND_THIS_DATABASE_IS_FOR_TESTS_ONLY", "TWO_TEST_DB_DISPOSABLE");
  const expectedDb = env.TWO_LOCAL_INTEGRATION_EXECUTION === "container"
    ? { host: "postgres", port: 5432, portText: "5432" }
    : env.TWO_LOCAL_INTEGRATION_EXECUTION === "host"
      ? { host: "127.0.0.1", port: 55432, portText: "55432" }
      : null;
  if (!expectedDb) throw new Error("TWO_LOCAL_INTEGRATION_EXECUTION must be the fixed host or container runner.");
  exact(env.TWO_TEST_DB_HOST, expectedDb.host, "TWO_TEST_DB_HOST");
  exact(env.TWO_TEST_DB_PORT, expectedDb.portText, "TWO_TEST_DB_PORT");
  exact(env.TWO_TEST_DB_NAME, LOCAL_INTEGRATION_DB.database, "TWO_TEST_DB_NAME");
  exact(env.TWO_TEST_DB_SSL, "1", "TWO_TEST_DB_SSL");
  exact(env.TWO_TEST_DB_CA_FILE, env.TWO_LOCAL_INTEGRATION_EXECUTION === "container" ? LOCAL_INTEGRATION_PG_CA_FILE : LOCAL_INTEGRATION_HOST_PG_CA_FILE, "TWO_TEST_DB_CA_FILE");
  exact(env.TWO_TEST_S3_ENDPOINT, LOCAL_INTEGRATION_S3.endpoint, "TWO_TEST_S3_ENDPOINT");
  exact(env.TWO_TEST_S3_REGION, LOCAL_INTEGRATION_S3.region, "TWO_TEST_S3_REGION");
  exact(env.TWO_TEST_S3_BUCKET, LOCAL_INTEGRATION_S3.bucket, "TWO_TEST_S3_BUCKET");

  const testTarget = { host: env.TWO_TEST_DB_HOST, port: Number(env.TWO_TEST_DB_PORT), database: env.TWO_TEST_DB_NAME };
  const allowed = parseTargetList(env.TWO_TEST_DB_ALLOWLIST, "TWO_TEST_DB_ALLOWLIST");
  const denied = parseTargetList(env.PRODUCTION_DB_TARGETS, "PRODUCTION_DB_TARGETS");
  if (!allowed.some((item) => sameTarget(item, testTarget))) throw new Error("Local PostgreSQL target is not exactly allowlisted.");
  if (denied.some((item) => sameTarget(item, testTarget))) throw new Error("Local PostgreSQL target overlaps a production target.");
  if (!sameTarget(testTarget, { host: expectedDb.host, port: expectedDb.port, database: "two_local_test" })) throw new Error("Only the fixed local disposable database target is permitted.");

  if (PRODUCTION_DATABASE_TARGETS.some((required) => !denied.some((candidate) => sameTarget(required, candidate)))) {
    throw new Error("PRODUCTION_DB_TARGETS must retain both known production deny targets.");
  }

  const s3Targets = (() => {
    try { return JSON.parse(env.TWO_TEST_S3_ALLOWLIST ?? ""); } catch { return null; }
  })();
  if (!Array.isArray(s3Targets) || s3Targets.length !== 1 ||
      s3Targets[0]?.endpoint !== LOCAL_INTEGRATION_S3.endpoint || s3Targets[0]?.region !== LOCAL_INTEGRATION_S3.region ||
      s3Targets[0]?.bucket !== LOCAL_INTEGRATION_S3.bucket) throw new Error("The exact local S3 target must be the only test bucket allowlisted.");
  if (env.TWO_TEST_DB_USER !== LOCAL_INTEGRATION_DB.migratorRole || env.TWO_TEST_DB_RUNTIME_USER !== LOCAL_INTEGRATION_DB.runtimeRole ||
      env.TWO_TEST_DB_RUNTIME_ROLE !== LOCAL_INTEGRATION_DB.runtimeRole || env.TWO_TEST_DB_RUNTIME_USER === env.TWO_TEST_DB_USER) {
    throw new Error("Local integration requires separate fixed migration and runtime roles.");
  }
  for (const name of ["TWO_TEST_DB_PASSWORD", "TWO_TEST_DB_RUNTIME_PASSWORD", "TWO_TEST_S3_ACCESS_KEY_ID", "TWO_TEST_S3_SECRET_ACCESS_KEY"]) {
    hasSecret(env[name], name, name.includes("ACCESS_KEY_ID") ? 16 : 16);
  }
  if (env.TWO_TEST_S3_ACCESS_KEY_ID !== env.S3_ACCESS_KEY_ID || env.TWO_TEST_S3_SECRET_ACCESS_KEY !== env.S3_SECRET_ACCESS_KEY) {
    throw new Error("S3 integration tests must use the dedicated local RustFS test credentials.");
  }
  return testTarget;
}
