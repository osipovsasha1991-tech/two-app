import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertLocalReadOnlyTarget, permissionResult, policyMatches, unsafePermissivePolicies } from "../scripts/diagnose-production-photo-permissions.mjs";

const script = await readFile(new URL("../scripts/diagnose-production-photo-permissions.mjs", import.meta.url), "utf8");
const standaloneDiagnostic = await readFile(new URL("../../TWO-production-diagnostic.txt", import.meta.url), "utf8");
const notifications = await readFile(new URL("../src/app/api/notifications/route.ts", import.meta.url), "utf8");
const notificationData = await readFile(new URL("../src/lib/notification-data.ts", import.meta.url), "utf8");
const photosRoute = await readFile(new URL("../src/app/api/couples/photos/route.ts", import.meta.url), "utf8");

test("production permission diagnostic is self-contained and guards the exact target before connecting", () => {
  const guardPosition = script.indexOf("assertProductionReadOnlyTarget(process.env)");
  const connectPosition = script.indexOf("pool.connect()");
  assert.ok(guardPosition >= 0 && connectPosition > guardPosition);
  assert.match(script, /ALLOW_PRODUCTION_READONLY_PREFLIGHT !== "1"/u);
  assert.match(script, /PRODUCTION_OPERATION_DB_HOST/u);
  assert.match(script, /PRODUCTION_OPERATION_DB_PORT/u);
  assert.match(script, /PRODUCTION_OPERATION_DB_NAME/u);
  assert.match(script, /PRODUCTION_DB_TARGETS/u);
  assert.match(script, /database !== "default_db"/u);
  assert.doesNotMatch(script, /from ["']\.\.\//u, "the pasted script has no dependency on TWO source files");
  assert.match(script, /ssl: \{ ca, rejectUnauthorized: true, servername: target\.host \}/u);
  assert.match(script, /BEGIN READ ONLY/u);
  assert.match(script, /ROLLBACK/u);
  assert.match(script, /statement_timeout = '5000ms'/u);
  assert.match(script, /connectionTimeoutMillis: 10000/u);
});

test("local diagnostic admits only the confirmed disposable container database and rejects production overlap", () => {
  const env = {
    TWO_LOCAL_READONLY_DIAGNOSTIC: "1",
    TWO_LOCAL_DIAGNOSTIC_CONFIRM: "I_UNDERSTAND_THIS_IS_LOCAL_ONLY",
    TWO_DEPLOYMENT_ENV: "local-integration",
    TWO_LOCAL_INTEGRATION_EXECUTION: "container",
    TWO_LOCAL_INTEGRATION_CONFIRM: "I_UNDERSTAND_THIS_IS_LOCAL_ONLY",
    NODE_ENV: "test",
    APP_URL: "https://two.test:13443",
    DB_HOST: "postgres",
    DB_PORT: "5432",
    DB_NAME: "two_local_test",
    DB_USER: "two_test_runtime",
    DB_PASSWORD: "synthetic-local-only-password",
    DB_SSL_MODE: "verify-full",
    TWO_LOCAL_PG_CA_FILE: "/run/postgres-public-ca/ca.crt",
    TWO_TEST_DB_ALLOWLIST: '[{"host":"postgres","port":5432,"database":"two_local_test"}]',
    PRODUCTION_DB_TARGETS: '[{"host":"production.example.invalid","port":5432,"database":"default_db"}]',
  };
  assert.deepEqual(assertLocalReadOnlyTarget(env), {
    host: "postgres", port: 5432, database: "two_local_test", caPath: "/run/postgres-public-ca/ca.crt",
  });
  assert.throws(() => assertLocalReadOnlyTarget({ ...env, DB_NAME: "default_db" }), /guard rejected/u);
  assert.throws(() => assertLocalReadOnlyTarget({ ...env, DB_HOST: "production.example.invalid" }), /guard rejected/u);
  assert.throws(() => assertLocalReadOnlyTarget({ ...env, TWO_LOCAL_DIAGNOSTIC_CONFIRM: "" }), /guard rejected/u);
  assert.throws(() => assertLocalReadOnlyTarget({ ...env, PRODUCTION_DB_TARGETS: env.TWO_TEST_DB_ALLOWLIST }), /overlaps/u);
  assert.throws(() => assertLocalReadOnlyTarget({ ...env, ALLOW_PRODUCTION_MIGRATIONS: "1" }), /production operation flag/u);
});

test("production diagnostic only queries catalogs and fixed read-only metadata", () => {
  assert.doesNotMatch(script, /client\.query\(\s*[`"']\s*(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\b/iu);
  assert.doesNotMatch(script, /\.env\.local|console\.log\(process\.env|console\.error\([^)]*error\)/iu);
  assert.match(script, /env\.DATABASE_URL/u, "local mode rejects DATABASE_URL without reading or printing it");
  assert.match(script, /pg_policies/u);
  assert.match(script, /roles::text\[\] AS roles/u, "policy role names are normalized as a node-postgres string array");
  assert.match(script, /pg_trigger/u);
  assert.match(script, /schema_migrations/u);
  assert.match(script, /has_table_privilege/u);
  assert.match(script, /has_sequence_privilege/u);
  assert.match(script, /has_column_privilege/u);
  assert.match(script, /has_schema_privilege/u);
  assert.match(script, /has_function_privilege/u);
  assert.match(script, /has_column_privilege/u);
  assert.match(script, /pg_depend/u);
  assert.match(script, /relationReferences\(functionRow\.source/u);
  assert.match(script, /required_sequence_privileges/u);
  assert.match(script, /pg_advisory_xact_lock\(bigint\)/u);
  assert.match(script, /pg_advisory_xact_lock\(bigint\) operation=EXECUTE/u);
  assert.doesNotMatch(script, /pg_advisory_xact_lock\(integer\)/u);
  assert.match(standaloneDiagnostic, /pg_advisory_xact_lock\(bigint\) operation=EXECUTE/u);
  assert.doesNotMatch(standaloneDiagnostic, /pg_advisory_xact_lock\(integer\)/u);
  assert.match(script, /API RLS context/u);
  assert.match(script, /does not inspect a live request's transaction-local app\.user_id\/app\.couple_id/u);
  assert.match(script, /schema_migrations_select_precheck/u);
  assert.match(script, /SKIP schema_migrations/u);
  assert.match(script, /schema_usage !== true \|\|/u);
  assert.match(script, /two_validate_photo_album_cover/u);
  assert.match(script, /photo\.visibility\.update_photo/u);
  assert.match(script, /trigger\.two_sync_legacy_photo_album\.update/u);
  assert.doesNotMatch(script, /console\.log\([^\n]*source|console\.log\([^\n]*password|console\.log\([^\n]*process\.env/iu);
});

test("photo completion separates live RLS context from each metadata write stage", () => {
  assert.match(photosRoute, /current_setting\('app\.user_id', true\)[\s\S]*current_setting\('app\.couple_id', true\)/u);
  assert.match(photosRoute, /failureStage = "verify_rls_context"/u);
  assert.match(photosRoute, /failureStage = "persist_photo_row"[\s\S]*INSERT INTO couple_photos/u);
  assert.match(photosRoute, /failureStage = "persist_album_link"[\s\S]*INSERT INTO couple_album_photos/u);
  assert.match(photosRoute, /failureStage = "persist_calendar_link"[\s\S]*INSERT INTO couple_photo_calendar_links/u);
  assert.match(photosRoute, /failureStage = "delete_upload_row"[\s\S]*DELETE FROM couple_photo_uploads/u);
});

test("permission diagnostics fail with a precise missing object operation and accept column grants", () => {
  const missingInsert = permissionResult({ operation: "INSERT", columns: ["id", "caption"] }, {
    insert: false,
    columns: { id: { insert: true }, caption: { insert: false } },
  });
  assert.deepEqual(missingInsert, { ok: false, missing: "caption" });

  const columnSelect = permissionResult({ operation: "SELECT", columns: ["id", "caption"] }, {
    select: false,
    columns: { id: { select: true }, caption: { select: true } },
  });
  assert.equal(columnSelect.ok, true);

  const missingLock = permissionResult({ operation: "LOCK", columns: ["id"] }, {
    select: true, update: false, columns: { id: { update: false } },
  });
  assert.deepEqual(missingLock, { ok: false, missing: "UPDATE(for row lock)" });
});

test("RLS policy checks correlate API user/couple context and reject another role", () => {
  const expected = { user: true, couple: true, fields: ["visibility", "owner_user_id"] };
  const policy = {
    cmd: "ALL", roles: ["public"],
    qual: "couple_id = current_setting('app.couple_id') AND owner_user_id=current_setting('app.user_id') AND visibility='private'",
    with_check: "couple_id = current_setting('app.couple_id') AND owner_user_id=current_setting('app.user_id') AND visibility='private'",
  };
  assert.equal(policyMatches(policy, expected, "SELECT", "two_runtime"), true);
  assert.equal(policyMatches(policy, expected, "INSERT", "two_runtime"), true);
  assert.equal(policyMatches({ ...policy, roles: ["other_runtime"] }, expected, "SELECT", "two_runtime"), false);
  assert.equal(policyMatches({ ...policy, qual: "owner_user_id=current_setting('app.user_id')", with_check: "owner_user_id=current_setting('app.user_id')" }, expected, "SELECT", "two_runtime"), false);
  assert.deepEqual(unsafePermissivePolicies([{ ...policy, permissive: "PERMISSIVE" }], expected, "SELECT", "two_runtime"), []);
  assert.equal(unsafePermissivePolicies([
    { ...policy, permissive: "PERMISSIVE" },
    { ...policy, policyname: "too_broad", qual: "true", with_check: "true", permissive: "PERMISSIVE" },
  ], expected, "SELECT", "two_runtime").length, 1);
  assert.deepEqual(unsafePermissivePolicies([
    { ...policy, permissive: "PERMISSIVE" },
    { ...policy, policyname: "guard", permissive: "RESTRICTIVE" },
  ], expected, "SELECT", "two_runtime"), []);
});

test("RLS diagnostics accept owner-only SELECT policies alongside partner-visible policies", () => {
  const expected = { user: true, couple: true, ownerField: "owner_user_id" };
  const partnerPolicy = {
    permissive: "PERMISSIVE", cmd: "SELECT", roles: ["public"],
    qual: "owner_user_id::text = NULLIF(current_setting('app.user_id', true), '') OR (visibility='partner' AND current_setting('app.couple_id', true) IS NOT NULL)",
  };
  const ownerPolicy = {
    permissive: "PERMISSIVE", cmd: "ALL", roles: ["public"],
    qual: "((owner_user_id)::text = NULLIF(current_setting('app.user_id'::text, true), ''::text))",
    with_check: "((owner_user_id)::text = NULLIF(current_setting('app.user_id'::text, true), ''::text))",
  };
  assert.deepEqual(unsafePermissivePolicies([partnerPolicy, ownerPolicy], expected, "SELECT", "two_runtime"), []);
  assert.equal(unsafePermissivePolicies([{ ...partnerPolicy, qual: "true" }, ownerPolicy], expected, "SELECT", "two_runtime").length, 1);
});

test("notification API logs safe stages and nested PostgreSQL diagnostics", () => {
  assert.match(notifications, /safeDatabaseDiagnostic\(error, failureStage, requestId\)/u);
  assert.match(notifications, /failureStage = "persist_notifications"/u);
  assert.match(notifications, /failureStage = "mark_notifications_read"/u);
  assert.match(notificationData, /queryAtStage\(query, "load_notification_events"/u);
  assert.match(notificationData, /queryAtStage\(query, "load_notification_activity"/u);
  assert.doesNotMatch(notifications, /console\.error\([^\n]*error\)/u);
});
