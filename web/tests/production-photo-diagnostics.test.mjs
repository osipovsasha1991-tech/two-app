import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const script = await readFile(new URL("../scripts/diagnose-production-photo-permissions.mjs", import.meta.url), "utf8");
const guard = await readFile(new URL("../scripts/db-target-guard.mjs", import.meta.url), "utf8");
const notifications = await readFile(new URL("../src/app/api/notifications/route.ts", import.meta.url), "utf8");
const notificationData = await readFile(new URL("../src/lib/notification-data.ts", import.meta.url), "utf8");

test("production permission diagnostic requires the explicit exact-target read-only guard before connecting", () => {
  const guardPosition = script.indexOf("assertExplicitProductionReadOnlyPreflightTarget(process.env)");
  const connectPosition = script.indexOf("pool.connect()");
  assert.ok(guardPosition >= 0 && connectPosition > guardPosition);
  assert.match(script, /target\.database !== "default_db"/u);
  assert.match(guard, /assertExplicitProductionReadOnlyPreflightTarget/u);
  assert.match(script, /ssl: \{ ca, rejectUnauthorized: true \}/u);
  assert.match(script, /BEGIN READ ONLY/u);
  assert.match(script, /ROLLBACK/u);
});

test("production diagnostic only queries catalogs and fixed read-only metadata", () => {
  assert.doesNotMatch(script, /client\.query\(\s*[`"']\s*(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\b/iu);
  assert.doesNotMatch(script, /\.env\.local|DATABASE_URL|console\.log\(process\.env|console\.error\([^)]*error\)/iu);
  assert.match(script, /pg_policies/u);
  assert.match(script, /pg_trigger/u);
  assert.match(script, /schema_migrations/u);
  assert.match(script, /has_table_privilege/u);
  assert.match(script, /has_sequence_privilege/u);
  assert.match(script, /has_column_privilege/u);
  assert.match(script, /has_schema_privilege/u);
  assert.match(script, /has_function_privilege/u);
});

test("notification API logs safe stages and nested PostgreSQL diagnostics", () => {
  assert.match(notifications, /safeDatabaseDiagnostic\(error, failureStage, requestId\)/u);
  assert.match(notifications, /failureStage = "persist_notifications"/u);
  assert.match(notifications, /failureStage = "mark_notifications_read"/u);
  assert.match(notificationData, /queryAtStage\(query, "load_notification_events"/u);
  assert.match(notificationData, /queryAtStage\(query, "load_notification_activity"/u);
  assert.doesNotMatch(notifications, /console\.error\([^\n]*error\)/u);
});
