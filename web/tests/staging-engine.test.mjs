import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as pushCore from "../src/lib/notification-push-core.mjs";
import {
  assertAllowedStagingObjectKey,
  assertStagingApplicationConfig,
  assertStagingS3Config,
  assertStagingTarget,
  isStagingBasicAuthorizationAllowed,
  isStagingCleanupRequestAuthorized,
  isStagingHealthCheckRequest,
  isStagingRecipientAllowed,
  parseStagingEmailAllowlist,
} from "../src/lib/staging-config-core.mjs";
import { createMailSender } from "../src/lib/staging-mail-core.mjs";
import { STAGING_BASELINE_SHA256 } from "../scripts/staging-ledger.mjs";
import { compareLedgerExport } from "../scripts/staging-preflight-core.mjs";
import { verifyStagingCandidate, applyStagingMigrationQueue, checkStagingDatabaseState, checkStagingPermissions, formatStagingDatabaseDiagnostic, initializeStagingDatabase, stagingBaselineDigest, STAGING_BASELINE_SQL_FILE } from "../scripts/staging-db-core.mjs";
import { appendBaselineOnlyPreflight, appendDatabasePreflight, appendEmptyDatabasePreflight, buildStagingPreflight, classifyStagingDatabaseState, compareMigrationLedger, renderStagingPreflight, stagingPreflightExitCode } from "../scripts/staging-preflight-core.mjs";

const stageHost = "stage-db.example.invalid";
const production = [{ host: "wise-dunnock.example.invalid", port: 5432, database: "default_db" }];

function appConfig() {
  return {
    TWO_DEPLOYMENT_ENV: "staging",
    APP_URL: "https://stage.only-two.ru",
    DB_HOST: stageHost,
    DB_PORT: "5432",
    DB_NAME: "two_stage",
    DB_USER: "two_stage_runtime",
    DB_PASSWORD: "runtime-test-password",
    STAGING_DB_HOST: stageHost,
    STAGING_DB_PORT: "5432",
    STAGING_DB_NAME: "two_stage",
    STAGING_DB_TARGETS: JSON.stringify([{ host: stageHost, port: 5432, database: "two_stage" }]),
    PRODUCTION_DB_TARGETS: JSON.stringify(production),
    STAGING_DB_SSL: "verify-full",
    STAGING_DB_CA_FILE: "certs/two-test-ca.crt",
    STAGING_DB_RUNTIME_ROLE: "two_stage_runtime",
    STAGING_DB_MIGRATOR_ROLE: "two_stage_migrator",
    STAGING_S3_ENDPOINT: "https://s3.twcstorage.ru",
    STAGING_S3_REGION: "ru-1",
    STAGING_S3_BUCKET: "two-test-integration",
    STAGING_S3_ACCESS_KEY_ID: "test-key",
    STAGING_S3_SECRET_ACCESS_KEY: "test-secret",
    STAGING_SMTP_HOST: "sandbox.smtp.mailtrap.io",
    STAGING_SMTP_PORT: "465",
    STAGING_SMTP_USER: "two-stage@example.invalid",
    STAGING_SMTP_PASSWORD: "test-smtp-secret",
    STAGING_SMTP_SANDBOX: "1",
    STAGING_SMTP_ALLOWED_RECIPIENTS: JSON.stringify(["tester@example.invalid"]),
    STAGING_ACCESS_USER: "stage-reviewer",
    STAGING_ACCESS_PASSWORD: "a-long-staging-only-password-123",
    STORAGE_CLEANUP_SECRET: "staging-cleanup-secret-that-is-long-enough-123456",
  };
}

function stagingDbEnv() {
  return {
    TWO_DEPLOYMENT_ENV: "staging",
    ALLOW_STAGING_DATABASE_OPERATION: "1",
    STAGING_DATABASE_CONFIRM: "I_UNDERSTAND_THIS_IS_STAGING_ONLY",
    STAGING_DB_SSL: "verify-full",
    STAGING_DB_CA_FILE: "certs/two-test-ca.crt",
    STAGING_DB_HOST: stageHost,
    STAGING_DB_PORT: "5432",
    STAGING_DB_NAME: "two_stage",
    STAGING_DB_TARGETS: JSON.stringify([{ host: stageHost, port: 5432, database: "two_stage" }]),
    PRODUCTION_DB_TARGETS: JSON.stringify(production),
  };
}

test("staging database guard requires explicit confirmation, exact two_stage target, SSL, and production separation", () => {
  const env = stagingDbEnv();
  assert.deepEqual(assertStagingTarget(env, { requireOperation: true }), { host: stageHost, port: 5432, database: "two_stage" });
  assert.throws(() => assertStagingTarget({ ...env, ALLOW_STAGING_DATABASE_OPERATION: undefined }, { requireOperation: true }), /explicit staging database operation flag/iu);
  assert.throws(() => assertStagingTarget({ ...env, STAGING_DATABASE_CONFIRM: undefined }), /explicit staging database confirmation/iu);
  assert.throws(() => assertStagingTarget({ ...env, STAGING_DB_NAME: "default_db" }), /exactly two_stage/u);
  assert.throws(() => assertStagingTarget({ ...env, STAGING_DB_HOST: production[0].host, STAGING_DB_TARGETS: JSON.stringify([{ ...production[0], database: "two_stage" }]) }), /production host/u);
  assert.throws(() => assertStagingTarget({ ...env, STAGING_DB_SSL: undefined }), /verify-full/u);
  assert.throws(() => assertStagingTarget({ ...env, STAGING_DB_HOST: "109.73.199.107", STAGING_DB_TARGETS: JSON.stringify([{ host: "109.73.199.107", port: 5432, database: "two_stage" }]) }), /DNS hostname/u);
  assert.throws(() => assertStagingTarget({ ...env, STAGING_DB_PORT: "05432" }), /STAGING_DB_PORT is invalid/u);
});

test("staging app fails closed on production origin, generic production S3/SMTP variables, or missing sandbox", () => {
  const env = appConfig();
  assert.equal(assertStagingApplicationConfig(env), true);
  assert.throws(() => assertStagingApplicationConfig({ ...env, APP_URL: "https://only-two.ru" }), /exact stage.only-two.ru/u);
  assert.throws(() => assertStagingApplicationConfig({ ...env, S3_BUCKET: "two-photos" }), /Generic S3/u);
  assert.throws(() => assertStagingApplicationConfig({ ...env, STAGING_S3_BUCKET: "two-photos" }), /fixed private test bucket/u);
  assert.throws(() => assertStagingApplicationConfig({ ...env, SMTP_HOST: "smtp.production.example" }), /Generic SMTP/u);
  assert.throws(() => assertStagingApplicationConfig({ ...env, STAGING_SMTP_SANDBOX: undefined }), /sandbox configuration/u);
  assert.throws(() => assertStagingApplicationConfig({ ...env, DB_USER: "two_stage_migrator" }), /dedicated staging runtime role/u);
  assert.throws(() => assertStagingApplicationConfig({ ...env, DB_PORT: undefined }), /PostgreSQL target/u);
  assert.throws(() => assertStagingApplicationConfig({ ...env, STORAGE_CLEANUP_SECRET: "short" }), /STORAGE_CLEANUP_SECRET/u);
  assert.throws(() => assertStagingApplicationConfig({ ...env, TWO_STAGING_PREFLIGHT_DB_READONLY: "1" }), /one-time staging operator/iu);
  assert.throws(() => assertStagingApplicationConfig({ ...env, ALLOW_STAGING_S3_WRITE: "1" }), /one-time staging operator/iu);
  assert.throws(() => assertStagingApplicationConfig({ ...env, STAGING_S3_BUCKET_SCOPE_CONFIRM: "I_CONFIRMED_NO_READ_WRITE_ON_OTHER_BUCKETS" }), /one-time staging operator/iu);
});

test("staging cannot fall back to generic services with missing marker, CA mode or credentials", () => {
  const env = appConfig();
  for (const key of ["TWO_DEPLOYMENT_ENV", "STAGING_DB_SSL", "STAGING_S3_ACCESS_KEY_ID", "STAGING_S3_SECRET_ACCESS_KEY",
    "STAGING_SMTP_HOST", "STAGING_SMTP_PASSWORD", "STAGING_SMTP_ALLOWED_RECIPIENTS"]) {
    assert.throws(() => assertStagingApplicationConfig({ ...env, [key]: undefined }));
  }
  assert.throws(() => assertStagingApplicationConfig({ ...env, TWO_DEPLOYMENT_ENV: "production" }), /marker/u);
  assert.equal(assertStagingApplicationConfig({ TWO_DEPLOYMENT_ENV: "local-integration" }), true);
});

test("staging rejects Web Push and blocks both worker modes and transport even with full configuration", async () => {
  const env = appConfig();
  assert.equal(assertStagingApplicationConfig(env), true);
  const partial = { ...env, WEB_PUSH_VAPID_PUBLIC_KEY: Buffer.alloc(65, 1).toString("base64url") };
  assert.throws(() => assertStagingApplicationConfig(partial), /Web Push must remain disabled/u);
  const complete = {
    ...env,
    WEB_PUSH_VAPID_PUBLIC_KEY: Buffer.alloc(65, 1).toString("base64url"),
    WEB_PUSH_VAPID_PRIVATE_KEY: Buffer.alloc(32, 2).toString("base64url"),
    WEB_PUSH_CONTACT: "mailto:ops@example.org",
    NOTIFICATION_WORKER_SECRET: "a-worker-secret-with-at-least-thirty-two-bytes",
    NOTIFICATION_SUBSCRIPTION_SECRET: Buffer.alloc(32, 3).toString("base64url"),
  };
  assert.throws(() => assertStagingApplicationConfig(complete), /Web Push must remain disabled/u);
  assert.throws(() => assertStagingApplicationConfig({ ...env, TWO_MESSENGER_PUSH_ENABLED: "1" }), /Web Push/u);
  assert.equal(pushCore.isValidVapidConfig(complete), false);
  assert.equal(pushCore.isValidVapidConfig({ ...complete, TWO_DEPLOYMENT_ENV: "local-integration" }), true);

  const ts = (await import("typescript")).default;
  const source = await readFile(new URL("../src/lib/notification-worker.ts", import.meta.url), "utf8");
  const js = ts.transpileModule(source + "\nexport { dispatchPush };", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const worker = {};
  let sends = 0, claims = 0;
  const modules = {
    "web-push": { async sendNotification() { sends++; return { statusCode: 201 }; } },
    "@/lib/notification-push-core.mjs": pushCore,
    "@/lib/messaging/push": { messengerPushEnabled: () => true },
    "@/lib/db": { db: { connect() { claims++; throw Error("Unexpected claim"); } } },
  };
  runInNewContext(js, {
    exports: worker, Buffer, process: { env: complete }, require: (id) => modules[id] ?? {},
  });
  for (const fast of [true, false]) {
    await assert.rejects(worker.runNotificationWorker(new Date(), fast), /not configured/u);
  }
  const subscription = { endpoint: "https://push.example.invalid" };
  for (const key of ["chat:1", "test:1", "reminder:1"]) {
    await assert.rejects(worker.dispatchPush(subscription, "test", key, {}), /disabled in staging/u);
  }
  assert.equal(claims, 0);
  assert.equal(sends, 0);
  complete.TWO_DEPLOYMENT_ENV = "test";
  await worker.dispatchPush(subscription, "test", "reminder:1", {});
  assert.equal(sends, 1);
});

test("staging SMTP allowlist normalizes addresses and prevents delivery to outsiders", async () => {
  const recipients = parseStagingEmailAllowlist(JSON.stringify(["tester@example.invalid"]));
  const sent = [];
  const send = createMailSender({ sender: "stage@example.invalid", staging: true, recipients, transporter: { async sendMail(mail) { sent.push(mail); return { accepted: [mail.to] }; } } });
  await send({ to: "Tester@Example.Invalid", subject: "test", html: "hello" });
  await assert.rejects(send({ to: "someone@example.com", subject: "test", html: "hello" }), /not allowlisted/u);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].from.address, "stage@example.invalid");
  assert.throws(() => parseStagingEmailAllowlist("[]"), /non-empty/u);
});

test("Mailtrap staging rejects wildcards, non-test domains and extra recipients before transport", async () => {
  const env = appConfig();
  assert.throws(() => assertStagingApplicationConfig({ ...env, STAGING_SMTP_HOST: "smtp.example.com" }), /sandbox configuration/u);
  for (const list of [["*"], ["*", "tester@example.invalid"], ["tester@external.ru"], ["a,b@example.com"],
    ["a@example.invalid", "a@example.invalid"], ["Test@example.invalid"], ["a@example.invalid.evil.org"]]) {
    assert.throws(() => assertStagingApplicationConfig({ ...env, STAGING_SMTP_ALLOWED_RECIPIENTS: JSON.stringify(list) }));
  }
  const recipients = new Set(["*", "tester@external.ru"]);
  assert.equal(isStagingRecipientAllowed("tester@example.invalid", recipients), false);
  let sends = 0;
  const send = createMailSender({ sender: "stage@example.invalid", staging: true, recipients, transporter: { async sendMail() { sends++; } } });
  for (const to of ["tester@external.ru", "tester@example.invalid", "a,b@example.com"]) {
    await assert.rejects(send({ to, subject: "test", html: "hello" }), /not allowlisted/u);
  }
  assert.equal(sends, 0);
});

test("staging access gate accepts only exact Basic credentials and protects crawler metadata", () => {
  const valid = `Basic ${Buffer.from("stage-reviewer:a-long-staging-only-password-123").toString("base64")}`;
  assert.equal(isStagingBasicAuthorizationAllowed(valid, "stage-reviewer", "a-long-staging-only-password-123"), true);
  assert.equal(isStagingBasicAuthorizationAllowed(valid, "stage-reviewer", "other-password"), false);
  assert.equal(isStagingBasicAuthorizationAllowed("Bearer value", "stage-reviewer", "a-long-staging-only-password-123"), false);
  assert.equal(isStagingBasicAuthorizationAllowed("Basic !!!", "stage-reviewer", "a-long-staging-only-password-123"), false);
  assert.equal(isStagingBasicAuthorizationAllowed(`Basic ${Buffer.from([0xff, 0xfe]).toString("base64")}`, "stage-reviewer", "a-long-staging-only-password-123"), false);
  assert.equal(isStagingBasicAuthorizationAllowed(`Basic ${"A".repeat(5000)}`, "stage-reviewer", "a-long-staging-only-password-123"), false);
});

test("staging health and cleanup exceptions are narrow and disclose no diagnostics", async () => {
  const secret = "staging-cleanup-secret-that-is-long-enough-123456";
  assert.equal(isStagingHealthCheckRequest("GET", "/api/health"), true);
  assert.equal(isStagingHealthCheckRequest("POST", "/api/health"), false);
  assert.equal(isStagingHealthCheckRequest("GET", "/api/health/extra"), false);
  assert.equal(isStagingCleanupRequestAuthorized("POST", "/api/internal/storage-cleanup", `Bearer ${secret}`, secret), true);
  assert.equal(isStagingCleanupRequestAuthorized("GET", "/api/internal/storage-cleanup", `Bearer ${secret}`, secret), false);
  assert.equal(isStagingCleanupRequestAuthorized("POST", "/api/internal/other", `Bearer ${secret}`, secret), false);
  assert.equal(isStagingCleanupRequestAuthorized("POST", "/api/internal/storage-cleanup", "Bearer wrong", secret), false);
  const health = await readFile(new URL("../src/app/api/health/route.ts", import.meta.url), "utf8");
  assert.match(health, /status: 204/u);
  assert.doesNotMatch(health, /database|process\.env|current_database|current_user|\bip\b|\bhost\b/iu);
});

test("staging proxy protects every route and robots metadata prevents indexing", async () => {
  const proxy = await readFile(new URL("../src/proxy.ts", import.meta.url), "utf8");
  const robots = await readFile(new URL("../src/app/robots.ts", import.meta.url), "utf8");
  const matcher = new RegExp("^" + proxy.match(/matcher: \["([^"]+)"\]/u)[1] + "$");
  const booking = "/api/couples/trips/bookings/123e4567-e89b-12d3-a456-426614174000/attachments";
  assert.equal(matcher.test(booking), false);
  for (const path of ["/", "/space", "/api/messaging", booking+"/anything", booking+"-other", "/api/couples/trips/attachments/id"]) {
    assert.equal(matcher.test(path), true);
  }
  const route = await readFile(new URL("../src/app/api/couples/trips/bookings/[bookingId]/attachments/route.ts", import.meta.url), "utf8");
  assert.match(route, /if \(process.env.TWO_DEPLOYMENT_ENV !== "staging"\) return;/);
  assert.match(route, /!isStagingBasicAuthorizationAllowed\(request.headers.get\("authorization"\)/);
  assert.match(route, /status: 401/);
  assert.match(route, /X-Robots-Tag/);
  for (const method of ["GET","POST","OPTIONS"]) {
    assert.match(route.split("function "+method+"(")[1].split("\n}")[0].split("getContext()")[0], /stagingChallenge\(request\)/);
  }
  assert.match(proxy, /status: 401/u);
  assert.match(proxy, /Cache-Control", "no-store"/u);
  assert.match(proxy, /X-Robots-Tag/u);
  assert.match(proxy, /isStagingCleanupRequestAuthorized/u);
  assert.match(proxy, /isStagingHealthCheckRequest/u);
  assert.match(robots, /disallow: "\/"/u);
});

test("staging S3 object operations accept only generated avatar/couple keys and never a production bucket", () => {
  assert.throws(() => assertStagingS3Config({ ...appConfig(), S3_BUCKET: "two-photos" }), /Generic S3/u);
  assert.throws(() => assertStagingS3Config({ ...appConfig(), STAGING_S3_BUCKET: "two-photos" }), /fixed private test bucket/u);
  const uuid = "123e4567-e89b-12d3-a456-426614174000";
  assert.equal(assertAllowedStagingObjectKey(`pending/avatars/${uuid}/${uuid}`), true);
  assert.equal(assertAllowedStagingObjectKey(`couples/${uuid}/${uuid}`), true);
  assert.equal(assertAllowedStagingObjectKey(`pending/wishlists/${uuid}/${uuid}`), true);
  assert.equal(assertAllowedStagingObjectKey(`wishlists/${uuid}/${uuid}`), true);
  assert.equal(assertAllowedStagingObjectKey("wishlists/someone-else/image.png"), false);
  assert.equal(assertAllowedStagingObjectKey("couples/../../two-photos"), false);
});

test("S3 preflight pins object operations to staging and uses only production HeadBucket", async () => {
  const source = await readFile(new URL("../scripts/staging-s3-preflight-core.mjs", import.meta.url), "utf8");
  assert.match(source, /assertStagingS3Config\(env\)/u);
  assert.match(source, /Bucket: STAGING_BUCKET, Key: key, Body/u);
  assert.match(source, /HeadBucketCommand\(\{ Bucket: PRODUCTION_BUCKET \}\)/u);
  assert.doesNotMatch(source, /PutObjectCommand\(\{ Bucket: PRODUCTION_BUCKET|GetObjectCommand\(\{ Bucket: PRODUCTION_BUCKET|DeleteObjectCommand\(\{ Bucket: PRODUCTION_BUCKET/u);
});

test("runtime role cannot bypass or own tables and migration role owns the schema tables", async () => {
  const target = { host: stageHost, port: 5432, database: "two_stage" };
  const safeClient = { async query(sql) {
    if (sql.includes("current_database()")) return { rows: [{ database: "two_stage", role: "two_stage_runtime", one: 1 }] };
    if (sql.includes("FROM pg_roles r")) return { rows: [{ rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false, has_memberships: false, owns_tables: false }] };
    if (sql.includes("FROM pg_roles WHERE")) return { rows: [{ rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false }] };
    if (sql.includes("AS owned_table_count")) return { rows: [{ table_count: 12, owned_table_count: 12 }] };
    if (sql.includes("has_schema_privilege")) return { rows: [{ can_create: false, can_assume_migrator: false }] };
    if (sql.includes("marker_owned_by_migrator")) return { rows: [{ marker_exists: false, marker_owned_by_migrator: false, migrator_can_read_marker: false, migrator_can_write_marker: false }] };
    throw new Error("Unexpected test query");
  } };
  assert.equal((await checkStagingPermissions(safeClient, target, "two_stage_runtime", "two_stage_migrator")).runtimeSafe, true);
  const markerNotOwned = { ...safeClient, async query(sql, params) {
    if (sql.includes("marker_owned_by_migrator")) return { rows: [{ marker_exists: true, marker_owned_by_migrator: false, migrator_can_read_marker: true, migrator_can_write_marker: true }] };
    return safeClient.query(sql, params);
  } };
  await assert.rejects(checkStagingPermissions(markerNotOwned, target, "two_stage_runtime", "two_stage_migrator"), /baseline marker is not owned and writable/u);
  const unsafeClient = { ...safeClient, async query(sql, params) {
    if (sql.includes("FROM pg_roles r")) return { rows: [{ rolsuper: false, rolbypassrls: true, rolcreatedb: false, rolcreaterole: false, has_memberships: false, owns_tables: false }] };
    return safeClient.query(sql, params);
  } };
  await assert.rejects(checkStagingPermissions(unsafeClient, target, "two_stage_runtime", "two_stage_migrator"), /unsafe attributes/u);
  const nonOwnerMigrator = { ...safeClient, async query(sql, params) {
    if (sql.includes("AS owned_table_count")) return { rows: [{ table_count: 12, owned_table_count: 11 }] };
    return safeClient.query(sql, params);
  } };
  await assert.rejects(checkStagingPermissions(nonOwnerMigrator, target, "two_stage_runtime", "two_stage_migrator"), /migration role must own every table/u);
});

const ledgerRole = "two_stage_migrator";
const ledgerRuntime = "two_stage_runtime";
const ledgerTarget = { database: "two_stage" };
const ledgerQueue = ["2026120701_first.sql", "2026120801_second.sql", "2026120901_third.sql"];
const table = { kind: "r", owned: true, readable: true, filtered: false };

function ledgerQuery(sql, { role = ledgerRole, journal = table, marker = table, objects = true,
  digest = STAGING_BASELINE_SHA256, versions = ledgerQueue, total = versions.length, login = role, readOnly = "on" } = {}) {
  assert.match(sql, /^\s*SELECT\b/iu);
  if (sql.includes("transaction_read_only")) return { rows: [{ ...ledgerTarget, role, login, one: 1, read_only: readOnly }] };
  if (sql.includes("AS has_public_objects")) {
    assert.match(sql, /pg_catalog\.pg_class/u);
    assert.doesNotMatch(sql, /information_schema/u);
    return { rows: [{ has_public_objects: objects, has_aux_schema: !!marker, objects: { public: journal, two_staging_meta: marker } }] };
  }
  if (sql.includes("FROM two_staging_meta.baseline_install")) return { rowCount: 1, rows: [{ id: 1, schema_sha256: digest }] };
  assert.match(sql, /FROM public\.schema_migrations ORDER BY version/u);
  return { rowCount: versions.length, rows: versions.map(version => ({ version, total })) };
}

test("state distinguishes an empty database from missing, hidden, inconsistent and unreadable ledgers", async () => {
  const cases = [
    [{ objects: false, journal: null, marker: null }, "empty"],
    [{ objects: false, journal: null }, "journal-missing"],
    [{ journal: null }, "journal-missing"],
    [{ marker: null }, "inconsistent"],
    [{ journal: { ...table, kind: "v" } }, "wrong-object-type"],
    [{ marker: { ...table, owned: false } }, "owner-mismatch"],
    [{ journal: { ...table, owned: false } }, "owner-mismatch"],
    [{ journal: { ...table, filtered: true } }, "possibly-filtered"],
    [{ journal: { ...table, readable: false }, role: ledgerRuntime }, "access-denied"],
    [{ marker: { ...table, readable: false } }, "marker-unreadable"],
    [{ digest: "a".repeat(64) }, "invalid-marker"],
    [{ total: 4 }, "incomplete"],
    [{ versions: [] }, "incomplete"],
    [{ versions: ["invalid"] }, "inspection-error"],
    [{ versions: [ledgerQueue[0], "2026999999_unexpected.sql"] }, "divergent"],
    [{ versions: [ledgerQueue[0], ledgerQueue[2]] }, "divergent"],
    [{ versions: [ledgerQueue[0]] }, "pending"],
    [{}, "current"],
  ];
  for (const [options, expected] of cases) {
    const statements = [];
    const client = { query(sql) { statements.push(sql); return ledgerQuery(sql, options); } };
    const state = await checkStagingDatabaseState(client, ledgerTarget, options.role ?? ledgerRole, ledgerQueue, ledgerRole);
    assert.equal(state.migrationLedgerStatus, expected);
    assert.equal(state.canInitialize, expected === "empty");
    if (expected === "access-denied") {
      assert.equal(state.migrationJournalExists, true);
      assert.equal(state.versionsKnown, false);
      assert.equal(statements.length, 2);
    }
    if (expected === "journal-missing") assert.equal(state.schemaState, options.objects === false ? "inconsistent" : "baseline-only");
    if (expected === "pending") assert.deepEqual(state.pendingMigrationVersions, ledgerQueue.slice(1));
    if (expected === "current") assert.equal(state.migrationLedgerConsistent, true);
    if (!["current", "pending"].includes(expected)) assert.equal("pendingMigrationVersions" in state, false);
  }
  for (const options of [{ role: ledgerRuntime }, { login: ledgerRuntime }, { readOnly: "off" }]) {
    const client = { query: sql => ledgerQuery(sql, options) };
    await assert.rejects(checkStagingDatabaseState(client, ledgerTarget, ledgerRole, ledgerQueue, ledgerRole), /identity/);
  }
  for (const fragment of ["AS has_public_objects", "SELECT id, schema_sha256", "SELECT version,"]) {
    const client = { query(sql) { if (sql.includes(fragment)) throw new Error("not for output"); return ledgerQuery(sql); } };
    const state = await checkStagingDatabaseState(client, ledgerTarget, ledgerRole, ledgerQueue, ledgerRole);
    assert.equal(state.migrationLedgerStatus, "inspection-error");
    assert.equal(state.canInitialize, false);
    assert.doesNotMatch(JSON.stringify(state), /not for output/u);
  }
});

test("owner export is accepted only as a complete, unchanged and ordered prefix", () => {
  const data = { versions: ledgerQueue.slice(0, 2), registered: 2, read_only: true, target_ok: true, duplicates: false };
  assert.deepEqual(compareLedgerExport(ledgerQueue, data).pending, ledgerQueue.slice(2));
  for (const invalid of [{ registered: 1 }, { read_only: false }, { target_ok: false }, { duplicates: true }]) {
    assert.throws(() => compareLedgerExport(ledgerQueue, { ...data, ...invalid }));
  }
  const [a, b, c] = ledgerQueue;
  for (const versions of [[a, c], [a, a], [b, a], [a, "2026120801_renamed.sql"], [a, "2031010101_unknown.sql"]]) {
    assert.equal(compareLedgerExport(ledgerQueue, { ...data, versions }).pending, null);
  }
  assert.throws(() => compareMigrationLedger([a, a], [a]));
  assert.throws(() => compareMigrationLedger([a, "2026120701_other.sql"], [a]));
});

test("5.2C pins baseline, ordered names and all candidate SQL bytes after LF normalization", async () => {
  const file = path => readFile(new URL("../" + path, import.meta.url), "utf8");
  const baseline = await file(STAGING_BASELINE_SQL_FILE);
  const manifest = JSON.parse(await file("database/staging-5-2c.json"));
  const names = (await readdir(new URL("../database/migrations", import.meta.url))).filter(name => name.endsWith(".sql")).sort();
  const migrations = await Promise.all(names.map(async version => ({ version, sql: await file("database/migrations/" + version) })));
  assert.deepEqual(verifyStagingCandidate(manifest, baseline, migrations), names);
  assert.throws(() => verifyStagingCandidate(manifest, baseline + " ", migrations));
  assert.throws(() => verifyStagingCandidate(manifest, baseline, migrations.slice(1)));
  assert.throws(() => verifyStagingCandidate(manifest, baseline, [...migrations].reverse()));
  migrations[16].sql += " ";
  assert.throws(() => verifyStagingCandidate(manifest, baseline, migrations));
});

test("the immutable staging bootstrap matches the recorded d21d734 baseline across LF and CRLF", async () => {
  const baseline = await readFile(new URL(`../${STAGING_BASELINE_SQL_FILE}`, import.meta.url), "utf8");
  const currentSchema = await readFile(new URL("../database/schema.sql", import.meta.url), "utf8");
  const storedDigest = "7b9dc1ff4248c093ee8b02c9ab8434ed286fec92686466b66770c5002c12f486";
  const canonicalBaseline = baseline.replace(/\r\n?/gu, "\n");
  assert.equal(stagingBaselineDigest(canonicalBaseline), storedDigest);
  assert.equal(stagingBaselineDigest(canonicalBaseline.replace(/\n/gu, "\r\n")), storedDigest);
  assert.notEqual(stagingBaselineDigest(currentSchema), storedDigest);
  const commandSource = await readFile(new URL("../scripts/staging-db.mjs", import.meta.url), "utf8");
  assert.match(commandSource, /STAGING_BASELINE_SQL_FILE/u);
  assert.doesNotMatch(commandSource, /database", "schema\.sql/u);
});

function makeInitHarness({ failMigration = false, failAdminSql = null, failSql = null, existingPublicObjects = false, markerOwned = true, adminNoMetadataUsage = false, initialMarker = null } = {}) {
  const state = { marker: initialMarker, applied: new Set(), baselineRuns: 0, events: [], existingPublicObjects, failMigration, markerOwned, adminNoMetadataUsage };
  function client(role) {
    return {
      async query(sql, params = []) {
        state.events.push({ role, sql, params });
        if (role === "stage_admin" && sql === failAdminSql) throw Object.assign(new Error("secret-bearing host and SQL details"), { code: "42501" });
        if (role === "stage_admin" && state.adminNoMetadataUsage && sql.includes("to_regclass('two_staging_meta.baseline_install')")) throw Object.assign(new Error("permission denied for schema two_staging_meta"), { code: "42501" });
        if (sql === failSql) throw Object.assign(new Error("secret-bearing SQL, hostname, and credentials"), { code: "42501" });
        if (sql.includes("current_database()")) return { rows: [{ database: "two_stage", role }] };
        if (sql.includes("FROM pg_roles WHERE")) return { rowCount: 1, rows: [{ rolcanlogin: true, rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false }] };
        if (sql.includes("FROM pg_auth_members")) return { rowCount: 0, rows: [] };
        if (role === "stage_admin" && sql.includes("AS marker_exists") && sql.includes("pg_catalog.pg_class")) return { rows: [{ marker_exists: Boolean(state.marker) }] };
        if (sql.includes("to_regclass('two_staging_meta.baseline_install')")) return { rows: [{ marker: state.marker ? "two_staging_meta.baseline_install" : null }] };
        if (sql.includes("SELECT schema_sha256 FROM two_staging_meta.baseline_install")) return state.marker ? { rowCount: 1, rows: [{ schema_sha256: state.marker }] } : { rowCount: 0, rows: [] };
        if (sql.includes("AS owned_by_migrator")) return { rowCount: 1, rows: [{ owned_by_migrator: state.markerOwned, can_select: true, can_insert: true }] };
        if (!sql.includes("AS journal_owned") && sql.includes("SELECT EXISTS") && sql.includes("pg_class")) return { rows: [{ has_objects: state.existingPublicObjects }] };
        if (sql === "SELECT 1 FROM schema_migrations WHERE version = $1") return { rowCount: state.applied.has(params[0]) ? 1 : 0, rows: [] };
        if (sql.startsWith("CREATE TABLE IF NOT EXISTS schema_migrations")) state.journal = true;
        if (sql.includes("AS journal_owned")) return { rows: [{ journal_owned: !!state.journal }] };
        if (sql === "BASELINE SQL") state.baselineRuns += 1;
        if (sql === "MIGRATION SQL" && state.failMigration) throw new Error("test migration failure");
        if (sql.startsWith("INSERT INTO two_staging_meta.baseline_install")) state.marker = params[0];
        if (sql === "INSERT INTO schema_migrations (version) VALUES ($1)") state.applied.add(params[0]);
        return { rowCount: 1, rows: [] };
      },
      release(destroy) { state.events.push({ role, release: true, destroy: Boolean(destroy) }); },
    };
  }
  return {
    state,
    adminPool: { async connect() { return client("stage_admin"); } },
    migrationPool: { async connect() { return client("two_stage_migrator"); } },
  };
}

test("staging initializer uses one locked migrator client, resumes completed versions, and rolls back a failed migration", async () => {
  const env = { ...stagingDbEnv(), STAGING_DB_ADMIN_USER: "stage_admin", STAGING_DB_MIGRATOR_ROLE: "two_stage_migrator", STAGING_DB_RUNTIME_ROLE: "two_stage_runtime", STAGING_DB_MIGRATOR_PASSWORD: "migrator-secret", STAGING_DB_RUNTIME_PASSWORD: "runtime-secret" };
  const success = makeInitHarness();
  const input = { adminPool: success.adminPool, migrationPool: success.migrationPool, env, schemaSql: "BASELINE SQL", migrations: [{ version: "2026120701_first.sql", sql: "MIGRATION SQL" }] };
  const first = await initializeStagingDatabase(input);
  const second = await initializeStagingDatabase(input);
  assert.equal(first.outcomes[0].status, "applied");
  assert.equal(second.outcomes[0].status, "skipped");
  assert.equal(success.state.baselineRuns, 1);
  const migrationEvents = success.state.events.filter((event) => event.role === "two_stage_migrator");
  assert.ok(migrationEvents.every((event) => event.role === "two_stage_migrator"));
  assert.ok(migrationEvents.some((event) => event.sql.includes("pg_advisory_lock")));
  assert.ok(migrationEvents.some((event) => event.sql === "BEGIN"));
  assert.ok(migrationEvents.some((event) => event.sql.startsWith("CREATE SCHEMA IF NOT EXISTS two_staging_meta")));
  assert.ok(!success.state.events.some((event) => event.sql === "ALTER SCHEMA public OWNER TO \"two_stage_migrator\""));
  assert.ok(!success.state.events.some((event) => event.sql === "CREATE EXTENSION IF NOT EXISTS pgcrypto" && event.role === "stage_admin"));

  const failure = makeInitHarness({ failMigration: true });
  await assert.rejects(initializeStagingDatabase({ ...input, adminPool: failure.adminPool, migrationPool: failure.migrationPool }), /queue was stopped/u);
  assert.equal(failure.state.applied.size, 0);
  assert.ok(failure.state.events.some((event) => event.sql === "ROLLBACK"));
  assert.ok(!failure.state.events.some((event) => event.sql === "MIGRATION SQL" && event.role === "two_stage_migrator" && failure.state.applied.size > 0));
  failure.state.failMigration = false;
  const resumed = await initializeStagingDatabase({ ...input, adminPool: failure.adminPool, migrationPool: failure.migrationPool });
  assert.equal(resumed.outcomes[0].status, "applied");
  assert.equal(failure.state.baselineRuns, 1, "resume reuses the committed baseline marker instead of re-running schema.sql");

  const populated = makeInitHarness({ existingPublicObjects: true });
  await assert.rejects(initializeStagingDatabase({ ...input, adminPool: populated.adminPool, migrationPool: populated.migrationPool }), /non-empty public schema/u);
  assert.ok(!populated.state.events.some((event) => event.sql === "CREATE EXTENSION IF NOT EXISTS pgcrypto"));
});

test("init refuses to recreate a missing journal on an existing baseline", async () => {
  const env = { ...stagingDbEnv(), STAGING_DB_ADMIN_USER: "stage_admin", STAGING_DB_MIGRATOR_ROLE: "two_stage_migrator", STAGING_DB_RUNTIME_ROLE: "two_stage_runtime", STAGING_DB_MIGRATOR_PASSWORD: "migrator-secret", STAGING_DB_RUNTIME_PASSWORD: "runtime-secret" };
  const baselineSql = await readFile(new URL(`../${STAGING_BASELINE_SQL_FILE}`, import.meta.url), "utf8");
  const baselineHash = "7b9dc1ff4248c093ee8b02c9ab8434ed286fec92686466b66770c5002c12f486";
  const harness = makeInitHarness({ initialMarker: baselineHash, existingPublicObjects: true });
  await assert.rejects(initializeStagingDatabase({
    adminPool: harness.adminPool, migrationPool: harness.migrationPool, env, schemaSql: baselineSql,
    migrations: [{ version: "2026120701_invites_rate_limits.sql", sql: "MIGRATION SQL" }],
  }), /no verified migration journal/u);
  assert.equal(harness.state.baselineRuns, 0);
  assert.equal(harness.state.applied.size, 0);
  assert.equal(harness.state.journal, undefined);
  assert.ok(!harness.state.events.some(({ sql }) => sql === baselineSql));
});

test("init still rejects an unknown or mismatched baseline hash without applying schema or migrations", async () => {
  const env = { ...stagingDbEnv(), STAGING_DB_ADMIN_USER: "stage_admin", STAGING_DB_MIGRATOR_ROLE: "two_stage_migrator", STAGING_DB_RUNTIME_ROLE: "two_stage_runtime", STAGING_DB_MIGRATOR_PASSWORD: "migrator-secret", STAGING_DB_RUNTIME_PASSWORD: "runtime-secret" };
  const harness = makeInitHarness({ initialMarker: "f".repeat(64), existingPublicObjects: true });
  let diagnostic;
  try {
    await initializeStagingDatabase({
      adminPool: harness.adminPool,
      migrationPool: harness.migrationPool,
      env,
      schemaSql: "BASELINE SQL",
      migrations: [{ version: "2026120701_invites_rate_limits.sql", sql: "MIGRATION SQL" }],
    });
  } catch (error) {
    diagnostic = formatStagingDatabaseDiagnostic(error, "connection");
  }
  assert.equal(diagnostic, "[STAGING_INIT] role=migration stage=read_baseline_marker failed; database details suppressed.");
  assert.equal(harness.state.baselineRuns, 0);
  assert.equal(harness.state.applied.size, 0);
  assert.ok(!harness.state.events.some(({ sql }) => sql === "MIGRATION SQL"));
});

test("administrative staging role can inspect marker existence through pg_catalog without private-schema USAGE", async () => {
  const env = { ...stagingDbEnv(), STAGING_DB_ADMIN_USER: "stage_admin", STAGING_DB_MIGRATOR_ROLE: "two_stage_migrator", STAGING_DB_RUNTIME_ROLE: "two_stage_runtime", STAGING_DB_MIGRATOR_PASSWORD: "migrator-secret", STAGING_DB_RUNTIME_PASSWORD: "runtime-secret" };
  const harness = makeInitHarness({ adminNoMetadataUsage: true });
  const result = await initializeStagingDatabase({
    adminPool: harness.adminPool,
    migrationPool: harness.migrationPool,
    env,
    schemaSql: "BASELINE SQL",
    migrations: [{ version: "2026120701_invites_rate_limits.sql", sql: "MIGRATION SQL" }],
  });
  assert.equal(result.outcomes[0].status, "applied");
  const adminMarkerQuery = harness.state.events.find(({ role, sql }) => role === "stage_admin" && sql.includes("AS marker_exists"));
  assert.match(adminMarkerQuery.sql, /pg_catalog\.pg_class/u);
  assert.match(adminMarkerQuery.sql, /pg_catalog\.pg_namespace/u);
  assert.doesNotMatch(adminMarkerQuery.sql, /to_regclass/u);
});

test("staging initializer reports the safe admin SQL step for a 42501 denial", async () => {
  const env = { ...stagingDbEnv(), STAGING_DB_ADMIN_USER: "stage_admin", STAGING_DB_MIGRATOR_ROLE: "two_stage_migrator", STAGING_DB_RUNTIME_ROLE: "two_stage_runtime", STAGING_DB_MIGRATOR_PASSWORD: "migrator-secret", STAGING_DB_RUNTIME_PASSWORD: "runtime-secret" };
  const failure = makeInitHarness({ failAdminSql: "GRANT USAGE, CREATE ON SCHEMA public TO \"two_stage_migrator\"" });
  let diagnostic;
  try {
    await initializeStagingDatabase({ adminPool: failure.adminPool, migrationPool: failure.migrationPool, env, schemaSql: "BASELINE SQL", migrations: [] });
  } catch (error) {
    diagnostic = formatStagingDatabaseDiagnostic(error, "connection");
  }
  assert.equal(diagnostic, "[PERMISSIONS] role=administrative stage=grant_migrator_schema_create SQLSTATE=42501; database details suppressed.");
  assert.doesNotMatch(diagnostic, /secret-bearing|stage_admin|two_stage_migrator/iu);
  assert.ok(failure.state.events.some((event) => event.sql === "ROLLBACK"));
});

test("staging initialization reports safe role, stage, and migration for a marker permission failure", async () => {
  const env = { ...stagingDbEnv(), STAGING_DB_ADMIN_USER: "stage_admin", STAGING_DB_MIGRATOR_ROLE: "two_stage_migrator", STAGING_DB_RUNTIME_ROLE: "two_stage_runtime", STAGING_DB_MIGRATOR_PASSWORD: "migrator-secret", STAGING_DB_RUNTIME_PASSWORD: "runtime-secret" };
  const markerRead = "SELECT schema_sha256 FROM two_staging_meta.baseline_install WHERE id = 1";
  const failure = makeInitHarness({ failSql: markerRead });
  const progress = [];
  let diagnostic;
  try {
    await initializeStagingDatabase({
      adminPool: failure.adminPool,
      migrationPool: failure.migrationPool,
      env,
      schemaSql: "BASELINE SQL",
      migrations: [{ version: "2026120701_invites_rate_limits.sql", sql: "MIGRATION SQL" }],
      onProgress: (entry) => progress.push(entry),
    });
  } catch (error) {
    diagnostic = formatStagingDatabaseDiagnostic(error, "connection");
  }
  assert.equal(diagnostic, "[PERMISSIONS] role=migration stage=read_baseline_marker SQLSTATE=42501; database details suppressed.");
  assert.ok(progress.some(({ status, role, stage }) => status === "FAIL" && role === "migration" && stage === "read_baseline_marker"));
  assert.doesNotMatch(diagnostic, /secret-bearing|stage_admin|two_stage_migrator|runtime-secret|migrator-secret/iu);
});

test("staging initializer identifies the exact migration stage for SQLSTATE 42501 without leaking the SQL error", async () => {
  const env = { ...stagingDbEnv(), STAGING_DB_ADMIN_USER: "stage_admin", STAGING_DB_MIGRATOR_ROLE: "two_stage_migrator", STAGING_DB_RUNTIME_ROLE: "two_stage_runtime", STAGING_DB_MIGRATOR_PASSWORD: "migrator-secret", STAGING_DB_RUNTIME_PASSWORD: "runtime-secret" };
  const failure = makeInitHarness({ failSql: "MIGRATION SQL" });
  let diagnostic;
  try {
    await initializeStagingDatabase({
      adminPool: failure.adminPool,
      migrationPool: failure.migrationPool,
      env,
      schemaSql: "BASELINE SQL",
      migrations: [{ version: "2026120701_invites_rate_limits.sql", sql: "MIGRATION SQL" }],
    });
  } catch (error) {
    diagnostic = formatStagingDatabaseDiagnostic(error, "connection");
  }
  assert.equal(diagnostic, "[PERMISSIONS] role=migration stage=apply_migration_sql migration=2026120701_invites_rate_limits.sql SQLSTATE=42501; database details suppressed.");
  assert.doesNotMatch(diagnostic, /secret-bearing|hostname|credentials|MIGRATION SQL|stage_admin|runtime-secret/iu);
  assert.ok(failure.state.events.some((event) => event.sql === "ROLLBACK"));
  assert.equal(failure.state.applied.size, 0);
});

test("staging initializer refuses a pre-existing marker owned by another role without reapplying baseline", async () => {
  const env = { ...stagingDbEnv(), STAGING_DB_ADMIN_USER: "stage_admin", STAGING_DB_MIGRATOR_ROLE: "two_stage_migrator", STAGING_DB_RUNTIME_ROLE: "two_stage_runtime", STAGING_DB_MIGRATOR_PASSWORD: "migrator-secret", STAGING_DB_RUNTIME_PASSWORD: "runtime-secret" };
  const harness = makeInitHarness({ markerOwned: false });
  let diagnostic;
  try {
    await initializeStagingDatabase({
      adminPool: harness.adminPool,
      migrationPool: harness.migrationPool,
      env,
      schemaSql: "BASELINE SQL",
      migrations: [{ version: "2026120701_invites_rate_limits.sql", sql: "MIGRATION SQL" }],
    });
  } catch (error) {
    diagnostic = formatStagingDatabaseDiagnostic(error, "connection");
  }
  assert.equal(diagnostic, "[PERMISSIONS] role=migration stage=verify_baseline_marker_owner; baseline marker must be owned and writable by the migration role.");
  assert.equal(harness.state.baselineRuns, 0);
  assert.equal(harness.state.applied.size, 0);
});

test("initialization progress includes fixed migration names and safe stage labels", async () => {
  const env = { ...stagingDbEnv(), STAGING_DB_ADMIN_USER: "stage_admin", STAGING_DB_MIGRATOR_ROLE: "two_stage_migrator", STAGING_DB_RUNTIME_ROLE: "two_stage_runtime", STAGING_DB_MIGRATOR_PASSWORD: "migrator-secret", STAGING_DB_RUNTIME_PASSWORD: "runtime-secret" };
  const harness = makeInitHarness();
  const progress = [];
  await initializeStagingDatabase({
    adminPool: harness.adminPool,
    migrationPool: harness.migrationPool,
    env,
    schemaSql: "BASELINE SQL",
    migrations: [{ version: "2026120701_invites_rate_limits.sql", sql: "MIGRATION SQL" }],
    onProgress: (entry) => progress.push(entry),
  });
  assert.ok(progress.some((entry) => entry.role === "migration" && entry.stage === "create_baseline_marker" && entry.status === "PASS"));
  assert.ok(progress.some((entry) => entry.role === "migration" && entry.stage === "apply_migration_sql" && entry.migration === "2026120701_invites_rate_limits.sql" && entry.status === "PASS"));
  assert.doesNotMatch(JSON.stringify(progress), /stage_admin|two_stage_migrator|runtime-secret|migrator-secret/iu);
});

function makeQueueHarness({ baselineMarker = true, migrationJournal = true, failVersion = null } = {}) {
  const state = {
    events: [],
    applied: new Set([
      "2026120701_invites_rate_limits.sql",
      "2026120801_couple_entries.sql",
      "2026120802_couple_photos.sql",
      "2026120803_storage_deletion_outbox.sql",
      "2026120804_couple_rls.sql",
    ]),
    baselineMarker,
    migrationJournal,
  };
  let connectionCount = 0;
  const clientId = "migration-client";
  const client = {
    async query(sql, params = []) {
      state.events.push({ clientId, sql, params });
      if (sql.includes("has_database_privilege($1, current_database()")) return { rows: [{ migrator_can_connect: true, migrator_can_use: true, migrator_can_create: true, runtime_can_connect: true, runtime_can_use: true, runtime_can_create: false, runtime_can_assume_migrator: false, migrator_owns_all_tables: true, runtime_owns_tables: false }] };
      if (sql.includes("FROM pg_roles WHERE")) return { rowCount: 1, rows: [{ rolcanlogin: true, rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false }] };
      if (sql.includes("FROM pg_auth_members")) return { rowCount: 0, rows: [] };
      if (sql.includes("transaction_read_only") || sql.includes("AS has_public_objects") ||
          sql.includes("SELECT id, schema_sha256") || sql.includes("SELECT version,")) {
        return ledgerQuery(sql, {
          journal: state.migrationJournal ? table : null, marker: state.baselineMarker ? table : null,
          versions: [...state.applied].sort(), digest: state.digest,
        });
      }
      if (sql.includes("AS verified")) return { rows: [{ verified: true }] };
      if (sql.includes("current_database()")) return { rows: [{ database: "two_stage", role: "two_stage_migrator" }] };
      if (sql === "SELECT 1 FROM schema_migrations WHERE version = $1") return { rowCount: state.applied.has(params[0]) ? 1 : 0, rows: [] };
      if (sql === "-- new staging migration" && params.length === 0 && failVersion) throw new Error("simulated migration error");
      if (sql.startsWith("INSERT INTO schema_migrations (version) VALUES ($1)")) state.applied.add(params[0]);
      return { rowCount: 1, rows: [] };
    },
    release(destroy) { state.events.push({ clientId, release: true, destroy: Boolean(destroy) }); },
  };
  return {
    state,
    pool: { async connect() { connectionCount += 1; return client; }, get connectionCount() { return connectionCount; } },
  };
}

test("queue-only staging migration resumes an initialized database only with the frozen digest and a complete prefix", async () => {
  const env = { ...stagingDbEnv(), STAGING_DB_MIGRATOR_ROLE: "two_stage_migrator", STAGING_DB_RUNTIME_ROLE: "two_stage_runtime" };
  const harness = makeQueueHarness();
  const versions = [
    "2026120701_invites_rate_limits.sql",
    "2026120801_couple_entries.sql",
    "2026120802_couple_photos.sql",
    "2026120803_storage_deletion_outbox.sql",
    "2026120804_couple_rls.sql",
    "2026120901_profile_calendar_wishlist.sql",
    "2026120902_calendar_event_occurrences.sql",
  ];
  const migrations = versions.map((version, index) => ({ version, sql: index < 5 ? "-- already applied" : "-- new staging migration" }));
  const result = await applyStagingMigrationQueue({ migrationPool: harness.pool, env, migrations });

  assert.equal(result.target, "two_stage");
  assert.deepEqual(result.outcomes.filter(({ status }) => status === "applied").map(({ version }) => version), versions.slice(5));
  assert.deepEqual(result.outcomes.filter(({ status }) => status === "skipped").map(({ version }) => version), versions.slice(0, 5));
  assert.equal(harness.pool.connectionCount, 1);
  assert.ok(harness.state.events.every(({ clientId }) => clientId === "migration-client"));
  assert.ok(harness.state.events.some(({ sql }) => sql.includes("pg_advisory_lock")));
  assert.ok(harness.state.events.some(({ sql }) => sql.includes("pg_advisory_unlock")));
  assert.ok(!harness.state.events.some(({ sql }) => sql?.includes("CREATE SCHEMA IF NOT EXISTS two_staging_meta")));
  assert.ok(!harness.state.events.some(({ sql }) => sql === "-- already applied"));
  assert.ok(!harness.state.events.some(({ sql }) => /GRANT .*ALL TABLES|CREATE TABLE IF NOT EXISTS schema_migrations/u.test(sql)));
  for (const breakState of [state => { state.digest = "a".repeat(64); }, state => state.applied.delete(versions[1])]) {
    const broken = makeQueueHarness();
    breakState(broken.state);
    await assert.rejects(applyStagingMigrationQueue({ migrationPool: broken.pool, env, migrations }), /inconsistent/u);
    assert.ok(!broken.state.events.some(({ sql }) => sql === "-- new staging migration"));
  }
});

test("queue-only migration is exposed as a fixed staging command with no SQL or file arguments", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const runner = await readFile(new URL("../scripts/staging-db.mjs", import.meta.url), "utf8");
  assert.equal(packageJson.scripts["db:staging:migrate"], "node scripts/staging-db.mjs migrate");
  assert.match(runner, /new Set\(\[.*"migrate"/u);
  assert.match(runner, /extra\.length/u);
  assert.match(runner, /applyStagingMigrationQueue\(\{ migrationPool, env, migrations \}\)/u);
});

test("queue-only staging migration refuses an uninitialized schema before running migration SQL", async () => {
  const env = { ...stagingDbEnv(), STAGING_DB_MIGRATOR_ROLE: "two_stage_migrator", STAGING_DB_RUNTIME_ROLE: "two_stage_runtime" };
  for (const options of [{ baselineMarker: false }, { migrationJournal: false }]) {
    const harness = makeQueueHarness(options);
    await assert.rejects(applyStagingMigrationQueue({ migrationPool: harness.pool, env, migrations: [{ version: "2026120901_profile_calendar_wishlist.sql", sql: "-- new staging migration" }] }), /baseline marker or migration journal is missing/u);
    assert.ok(!harness.state.events.some(({ sql }) => sql === "-- new staging migration"));
    assert.ok(harness.state.events.some(({ sql }) => sql.includes("pg_advisory_unlock")));
  }
});

test("staging schema and RLS verification include notification tables and owner policies", async () => {
  const source = await readFile(new URL("../scripts/staging-db-core.mjs", import.meta.url), "utf8");
  assert.match(source, /"user_notification_settings", "user_notifications"/u);
  assert.match(source, /user_notification_settings: \["user_id", "events_enabled"/u);
  assert.match(source, /user_notifications: \["id", "owner_user_id", "dedupe_key"/u);
  assert.match(source, /couple_entries: \["id", "couple_id", "kind", "title", "created_by", "collection_category", "calendar_event_id", "sort_order", "details", "shopping_list_id", "task_list_id", "trip_id"\]/u);
  assert.match(source, /couple_shopping_lists: \["id", "couple_id", "name", "created_by", "created_at", "updated_at"\]/u);
  assert.match(source, /couple_task_lists: \["id", "couple_id", "name", "created_by", "created_at", "updated_at"\]/u);
  assert.match(source, /couple_habit_completions: \["id", "couple_id", "habit_id", "user_id", "completion_date", "created_at"\]/u);
  assert.ok(source.includes('calendar_events: ["id", "owner_user_id", "couple_id", "title", "description", "category", "starts_at", "ends_at", "all_day", "location", "url", "recurrence", "reminders", "visibility", "time_zone", "trip_id"]'));
  assert.ok(source.includes('calendar_event_exceptions: ["event_id", "occurrence_start", "created_by", "override"]'));
  assert.ok(source.includes('wishlist_items: ["id", "owner_user_id", "title", "url", "description", "image_key", "price", "currency", "priority", "category", "status", "visibility"]'));
  assert.ok(source.includes('couple_albums: ["id", "couple_id", "title", "description", "starts_on", "ends_on", "cover_photo_id", "calendar_event_id", "trip_id", "visibility", "owner_user_id", "created_by"]'));
  assert.match(source, /couple_photos: \["id", "couple_id", "entry_id", "calendar_event_id", "album_id", "sort_order", "object_key", "thumbnail_key", "visibility", "owner_user_id"/u);
  assert.match(source, /couple_photo_uploads: \["id", "couple_id", "user_id", "pending_key", "declared_type", "visibility"/u);
  assert.ok(source.includes('couples: ["id", "name", "cover_photo_id"]'));
  assert.match(source, /couples_cover_photo_scope_fk/u);
  assert.match(source, /user_notification_settings\.two_notification_settings_owner/u);
  assert.match(source, /user_notifications\.two_user_notifications_owner/u);
  assert.match(source, /couple_task_lists\.two_couple_task_lists_access/u);
});

test("unified staging preflight reports missing variables, blocks unverified infrastructure, and compares migration ledger", () => {
  const checks = buildStagingPreflight(appConfig(), { caFileExists: true, migrationFiles: ["2026120701_first.sql"] });
  assert.ok(checks.some((check) => check.name === "Конфигурация приложения и production denylist" && check.status === "PASS"));
  assert.ok(checks.some((check) => check.name === "Фактические права S3 credentials" && check.status === "BLOCKED"));
  assert.ok(checks.some((check) => check.name === "SMTP sandbox" && check.status === "BLOCKED"));
  assert.equal(stagingPreflightExitCode(checks), 1);
  const report = renderStagingPreflight(checks);
  assert.doesNotMatch(report, /runtime-test-password|test-secret|stage-db\.example/iu);

  const incomplete = buildStagingPreflight({ ...appConfig(), STORAGE_CLEANUP_SECRET: undefined }, { caFileExists: false, migrationFiles: [] });
  assert.ok(incomplete.some((check) => check.name === "Обязательные переменные" && check.detail.includes("STORAGE_CLEANUP_SECRET")));
  assert.ok(incomplete.some((check) => check.name === "PostgreSQL TLS CA" && check.status === "FAIL"));
  const wrongMode = buildStagingPreflight({ ...appConfig(), TWO_DEPLOYMENT_ENV: undefined }, { caFileExists: true, migrationFiles: ["2026120701_first.sql"] });
  assert.ok(wrongMode.some((check) => check.name === "Конфигурация приложения и production denylist" && check.status === "FAIL"));

  const ledger = compareMigrationLedger(["2026120701_first.sql", "2026120801_second.sql"], ["2026120701_first.sql"]);
  assert.deepEqual(ledger.pending, ["2026120801_second.sql"]);
  assert.equal(ledger.consistent, false);
  const completed = compareMigrationLedger(["2026120701_first.sql"], ["2026120701_first.sql"]);
  const passed = appendDatabasePreflight([], { connection: { database: "two_stage" }, ledger: completed });
  assert.ok(passed.some((check) => check.name === "Migration ledger" && check.status === "PASS"));

  assert.deepEqual(classifyStagingDatabaseState({ hasPublicObjects: false, hasJournal: false, hasBaselineMarker: false }), { kind: "empty", canInitialize: true });
  assert.deepEqual(classifyStagingDatabaseState({ hasPublicObjects: true, hasJournal: false, hasBaselineMarker: true }), { kind: "baseline-only", canInitialize: false });
  assert.deepEqual(classifyStagingDatabaseState({ hasPublicObjects: true, hasJournal: true, hasBaselineMarker: true }), { kind: "initialized", canInitialize: false });
  assert.equal(classifyStagingDatabaseState({ hasPublicObjects: true, hasJournal: false, hasBaselineMarker: false }).kind, "inconsistent");
  const empty = appendEmptyDatabasePreflight([], { connection: { database: "two_stage" } });
  assert.ok(empty.some((check) => check.name === "Состояние схемы" && check.status === "PASS"));
  assert.ok(empty.some((check) => check.name === "Migration ledger" && check.status === "BLOCKED"));
  const baseline = appendBaselineOnlyPreflight([], { connection: { database: "two_stage" } });
  assert.ok(baseline.some((check) => check.name === "Состояние схемы" && check.status === "BLOCKED"));
});

test("optional staging database preflight is read-only and cannot invoke migration helpers", async () => {
  const source = await readFile(new URL("../scripts/staging-preflight.mjs", import.meta.url), "utf8");
  assert.match(source, /default_transaction_read_only=on/u);
  assert.match(source, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.match(source, /checkStagingDatabaseState/u);
  assert.doesNotMatch(source, /information_schema\.tables/u);
  assert.doesNotMatch(source, /initializeStagingDatabase|runMigrationQueueOnClient|ALLOW_STAGING_DATABASE_OPERATION/u);
  assert.doesNotMatch(source, /client\.query\(["'`](?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/iu);
});
