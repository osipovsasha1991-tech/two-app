import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  assertExplicitProductionReadOnlyPreflightTarget,
  assertExplicitProductionThumbnailBackfillTarget,
} from "../scripts/db-target-guard.mjs";
import {
  inspectProductionDatabaseReadOnly,
  planProductionMigrationQueue,
  renderProductionPreflight,
  PRODUCTION_BASE_TABLES,
  FINAL_MIGRATION_TABLES,
  FINAL_MIGRATION_COLUMNS,
} from "../scripts/production-preflight-core.mjs";

const historicalMigrations = [
  "2026120701_invites_rate_limits.sql",
  "2026120801_couple_entries.sql",
  "2026120802_couple_photos.sql",
  "2026120803_storage_deletion_outbox.sql",
  "2026120804_couple_rls.sql",
  ...Array.from({ length: 10 }, (_, i) => "20261209" + String(i + 1).padStart(2, "0") + "_migration_" + (i + 1) + ".sql"),
  "2026120911_notifications.sql",
];
const pendingMigrations = [
  "2026120912_calendar_occurrence_overrides.sql",
  "2026120913_couple_cover_photo.sql",
  "2026120914_collection_modules.sql",
  "2026120915_trips.sql",
  "2026120916_shared_finances.sql",
  "2026120917_memories_privacy_media.sql",
  "2026120918_notification_web_push.sql",
  "2026120919_photo_album_legacy_write_compat.sql",
];

function operatorEnv(overrides = {}) {
  const host = "prod-db.example.invalid";
  return {
    NODE_ENV: "production",
    APP_URL: "https://www.only-two.ru",
    DB_HOST: host,
    DB_PORT: "5432",
    DB_NAME: "default_db",
    DB_USER: "runtime-test-role",
    DB_PASSWORD: "never-printed-test-password",
    ALLOW_PRODUCTION_READONLY_PREFLIGHT: "1",
    ALLOW_PRODUCTION_THUMBNAIL_BACKFILL: undefined,
    PRODUCTION_OPERATION_DB_HOST: host,
    PRODUCTION_OPERATION_DB_PORT: "5432",
    PRODUCTION_OPERATION_DB_NAME: "default_db",
    PRODUCTION_DB_TARGETS: JSON.stringify([{ host, port: 5432, database: "default_db" }]),
    NONPRODUCTION_DB_ALLOWLIST: "[]",
    ...overrides,
  };
}

function healthyRows(registered = historicalMigrations) {
  const columns = {
    schema_migrations: ["version", "applied_at"],
    rate_limits: ["key_hash", "window_started_at", "hits"],
    users: ["id", "email", "password_hash", "email_verified_at"],
    couples: ["id", "name", "created_at"],
    couple_members: ["couple_id", "user_id", "role"],
    couple_invites: ["couple_id", "code_hash", "link_token_hash", "expires_at", "redeemed_at"],
    couple_entries: ["id", "couple_id", "kind", "collection_category", "details"],
    calendar_events: ["id", "couple_id", "starts_at", "ends_at"],
    calendar_event_exceptions: ["event_id", "occurrence_start"],
    couple_photos: ["id", "couple_id", "album_id", "calendar_event_id", "object_key", "byte_size", "created_by"],
    couple_albums: ["id", "couple_id", "calendar_event_id", "created_by"],
    user_notification_settings: ["user_id", "events_enabled", "tasks_enabled", "time_zone", "quiet_hours_start", "quiet_hours_end"],
    user_notifications: ["id", "owner_user_id", "dedupe_key", "kind", "created_at"],
  };
  return { columns, registered };
}

function fakeClient({ registered = historicalMigrations, users = [], couples = {}, failAt = null,
  ownerMissing = null, referenceMissing = [], coverConflicts = 0, settingsConflicts = 0,
  extraColumns = [], extraTables = [], legacyPhotoAlbumTrigger = true, vehicleGuards = true } = {}) {
  const events = [];
  let activeUser = "";
  const fixture = healthyRows(registered);
  const client = {
    events,
    async query(sql, params = []) {
      events.push({ sql, params });
      if (sql === failAt) throw Object.assign(new Error("secret-bearing db error"), { code: "42501" });
      if (sql === "BEGIN READ ONLY" || sql === "ROLLBACK" || sql.startsWith("SET LOCAL")) return { rows: [] };
      if (sql.includes("current_database() AS database")) return { rows: [{ database: "default_db", role: "runtime-test-role", rolsuper: false, rolbypassrls: false, public_create: true }] };
      if (sql.includes("FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace") && !sql.includes("two_sync_photo_album_from_legacy")) {
        return { rows: [...PRODUCTION_BASE_TABLES, ...extraTables].map((table_name) => ({
          table_name, rls_enabled: table_name !== "users", rls_forced: table_name !== "users", can_alter: table_name !== ownerMissing,
        })) };
      }
      if (sql.includes("information_schema.columns")) {
        return { rows: [...Object.entries(fixture.columns).flatMap(([table_name, names]) => names.map((column_name) => ({
          table_name, column_name, data_type: "text",
        }))), ...extraColumns.map(([table_name, column_name, data_type]) => ({ table_name, column_name, data_type }))] };
      }
      if (sql.includes("couple_invites_link_token_hash_unique")) return { rows: [{ is_unique: true, predicate: "(link_token_hash IS NOT NULL)" }] };
      if (sql.includes("FROM unnest($1::text[])")) return { rows: params[0].map((table_name) => ({ table_name, can_reference: !referenceMissing.includes(table_name) })) };
      if (sql.includes("couple_members_limit")) return { rows: [{ tgname: "couple_members_limit", enabled: true, proname: "enforce_couple_member_limit" }] };
      if (sql.includes("two_sync_photo_album_from_legacy")) return { rows: legacyPhotoAlbumTrigger ? [{
        enabled: true,
        proname: "two_sync_photo_album_from_legacy",
        definition: "CREATE TRIGGER two_sync_photo_album_from_legacy AFTER INSERT OR UPDATE OF couple_id, album_id, sort_order ON public.couple_photos FOR EACH ROW EXECUTE FUNCTION two_sync_photo_album_from_legacy()",
      }] : [] };
      if (sql.includes("two_vehicle_inbox_source")) return { rows: [{ guarded: vehicleGuards }] };
      if (sql.includes("to_regprocedure")) return { rows: [{ exists: true }] };
      if (sql.includes("to_regclass")) return { rows: [{ exists: true }] };
      if (sql === "SELECT version FROM public.schema_migrations ORDER BY version") return { rows: fixture.registered.map((version) => ({ version })) };
      if (sql.includes("has_table_privilege")) return { rows: [{ rls_enabled: false, can_select: true }] };
      if (sql === "SELECT id::text AS user_id FROM public.users ORDER BY id LIMIT 5001") return { rows: users.map((user_id) => ({ user_id })) };
      if (sql.includes("set_config('app.user_id'")) { activeUser = params[0]; return { rows: [] }; }
      if (sql.includes("set_config('app.couple_id'")) return { rows: [] };
      if (sql.includes("FROM public.couple_members WHERE user_id")) return { rows: (couples[activeUser] || []).map((couple_id) => ({ couple_id })) };
      if (sql.includes("cover_photo_id IS NOT NULL")) return { rows: [{ conflicts: coverConflicts }] };
      if (sql.includes("public.user_notification_settings") && sql.includes("AS conflicts")) return { rows: [{ conflicts: settingsConflicts }] };
      if (sql.includes("AS member_count")) return { rows: [{
        member_count: 2, invalid_collection_rows: 0, blank_legacy_list_names: 0,
        photo_size_conflicts: 0, orphan_album_links: 0, orphan_event_links: 0, existing_photo_count: 0,
      }] };
      throw new Error("Unexpected query: " + sql);
    },
  };
  return client;
}

test("production read-only preflight requires exact target and one-process authorization", () => {
  const env = operatorEnv();
  assert.deepEqual(assertExplicitProductionReadOnlyPreflightTarget(env), { host: env.DB_HOST, port: 5432, database: "default_db" });
  assert.throws(() => assertExplicitProductionReadOnlyPreflightTarget({ ...env, ALLOW_PRODUCTION_READONLY_PREFLIGHT: undefined }), /ALLOW_PRODUCTION_READONLY_PREFLIGHT=1/u);
  assert.throws(() => assertExplicitProductionReadOnlyPreflightTarget({ ...env, PRODUCTION_OPERATION_DB_PORT: "5433" }), /exactly match/u);
  assert.throws(() => assertExplicitProductionReadOnlyPreflightTarget({ ...env, DB_NAME: "two_stage" }), /default_db/u);
  assert.throws(() => assertExplicitProductionReadOnlyPreflightTarget({ ...env, APP_URL: "http://only-two.ru" }), /canonical production application origin/u);
  assert.throws(() => assertExplicitProductionReadOnlyPreflightTarget({ ...env, APP_URL: "https://only-two.ru/path" }), /canonical production application origin/u);
  assert.throws(() => assertExplicitProductionReadOnlyPreflightTarget({ ...env, NODE_ENV: "development" }), /production application environment/u);
  assert.throws(() => assertExplicitProductionReadOnlyPreflightTarget({ ...env, NONPRODUCTION_DB_ALLOWLIST: JSON.stringify([{ host: env.DB_HOST, port: 5432, database: "default_db" }]) }), /overlap/u);
  assert.throws(() => assertExplicitProductionReadOnlyPreflightTarget({ ...env, NONPRODUCTION_DB_ALLOWLIST: "not-json" }), /JSON array/u);
});

test("thumbnail backfill has a separate explicit production permission", () => {
  const env = operatorEnv({ ALLOW_PRODUCTION_READONLY_PREFLIGHT: undefined, ALLOW_PRODUCTION_THUMBNAIL_BACKFILL: "1" });
  assert.deepEqual(assertExplicitProductionThumbnailBackfillTarget(env), { host: env.DB_HOST, port: 5432, database: "default_db" });
  assert.throws(() => assertExplicitProductionThumbnailBackfillTarget({ ...env, ALLOW_PRODUCTION_THUMBNAIL_BACKFILL: undefined }), /ALLOW_PRODUCTION_THUMBNAIL_BACKFILL=1/u);
});

test("production queue preserves the 0911 baseline and rejects unknown or out-of-order ledger rows", () => {
  const queue = planProductionMigrationQueue(historicalMigrations, [...historicalMigrations, ...pendingMigrations]);
  assert.equal(queue.consistent, true);
  assert.deepEqual(queue.pending, pendingMigrations);
  const gap = planProductionMigrationQueue([...historicalMigrations, pendingMigrations[1]], [...historicalMigrations, ...pendingMigrations]);
  assert.equal(gap.consistent, false);
  assert.deepEqual(gap.appliedAfterGap, [pendingMigrations[1]]);
  assert.equal(planProductionMigrationQueue([], historicalMigrations).baselinePresent, false);
  assert.deepEqual(planProductionMigrationQueue([...historicalMigrations, "2099123199_unknown.sql"], historicalMigrations).unknown, ["2099123199_unknown.sql"]);
});

test("post-migration verification requires all migration tables, columns and forced RLS", async () => {
  const extraColumns = Object.entries(FINAL_MIGRATION_COLUMNS).flatMap(([table, columns]) => columns.map((column) => [table, column, "text"]));
  const client = fakeClient({
    registered: [...historicalMigrations, ...pendingMigrations],
    extraColumns,
    extraTables: FINAL_MIGRATION_TABLES,
  });
  const result = await inspectProductionDatabaseReadOnly(client, [...historicalMigrations, ...pendingMigrations]);
  assert.equal(result.postMigrationComplete, true);
  assert.deepEqual(result.finalSchemaMissingTables, []);
  assert.deepEqual(result.finalSchemaMissingColumns, []);
  assert.deepEqual(result.finalRlsMissing, []);
  assert.equal(result.legacyPhotoAlbumSyncTrigger, true);
  assert.match(renderProductionPreflight(result), /Post-migration schema check: PASS/u);
});

test("vehicle upgrade requires ownership of the notification policies and all guards after migration", async () => {
  const before = [...historicalMigrations, ...pendingMigrations];
  const files = [...before, "2026121901_vehicles.sql"];
  const extraColumns = Object.entries(FINAL_MIGRATION_COLUMNS).flatMap(([table, columns]) => columns.map((column) => [table, column, "text"]));
  const baseline = { registered: before, extraColumns, extraTables: FINAL_MIGRATION_TABLES.filter(name => name !== "vehicles") };
  const pending = await inspectProductionDatabaseReadOnly(fakeClient(baseline), files);
  assert.equal(pending.readyForMigration, true);
  assert.deepEqual(pending.finalSchemaMissingTables, ["vehicles"]);
  for (const ownerMissing of ["user_notifications", "notification_delivery_outbox"]) {
    const blocked = await inspectProductionDatabaseReadOnly(fakeClient({ ...baseline, ownerMissing }), files);
    assert.deepEqual(blocked.ownershipMissing, [ownerMissing]);
    assert.equal(blocked.readyForMigration, false);
  }
  for (const vehicleGuards of [true, false]) {
    const client = fakeClient({ registered: files, extraColumns, extraTables: FINAL_MIGRATION_TABLES, vehicleGuards });
    const after = await inspectProductionDatabaseReadOnly(client, files);
    assert.equal(after.readyForMigration, vehicleGuards);
    assert.equal(after.postMigrationComplete, vehicleGuards);
  }
});

test("0912-0919 contain no standalone transaction control or table destruction and runner owns atomicity", async () => {
  const migrationNames = pendingMigrations;
  const migrationBodies = await Promise.all(migrationNames.map((name) =>
    readFile(new URL(`../database/migrations/${name}`, import.meta.url), "utf8")));
  for (const [index, sql] of migrationBodies.entries()) {
    assert.doesNotMatch(sql, /^\s*(?:COMMIT|ROLLBACK)\s*;/imu, migrationNames[index]);
    assert.doesNotMatch(sql, /CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY/iu, migrationNames[index]);
    assert.doesNotMatch(sql, /^\s*(?:DROP\s+TABLE|TRUNCATE)\b/imu, migrationNames[index]);
  }
  const migrationRunner = await readFile(new URL("../scripts/migration-queue-core.mjs", import.meta.url), "utf8");
  assert.match(migrationRunner, /await execute\("begin", "BEGIN"\)/u);
  assert.match(migrationRunner, /await execute\(failedStage, "COMMIT"\)/u);
  assert.match(migrationRunner, /await client\.query\("ROLLBACK"\)/u);
  const mediaMigration = migrationBodies[migrationNames.indexOf("2026120917_memories_privacy_media.sql")];
  const cleanupFunction = mediaMigration.indexOf("CREATE OR REPLACE FUNCTION two_enqueue_expired_photo_uploads");
  const cleanupDelete = mediaMigration.indexOf("DELETE FROM couple_photo_uploads WHERE expires_at < NOW()");
  const cleanupEnd = mediaMigration.indexOf("$$;", cleanupFunction);
  assert.ok(cleanupFunction >= 0 && cleanupDelete > cleanupFunction && cleanupDelete < cleanupEnd,
    "expired pending-upload cleanup must remain inside a function definition");
  assert.equal(mediaMigration.slice(cleanupEnd + 3).includes("two_enqueue_expired_photo_uploads()"), false,
    "the migration must not invoke expired-upload cleanup");
});

test("an empty migration queue with missing final schema objects is not reported ready", async () => {
  const client = fakeClient({ registered: [...historicalMigrations, ...pendingMigrations] });
  const result = await inspectProductionDatabaseReadOnly(client, [...historicalMigrations, ...pendingMigrations]);
  assert.equal(result.queue.pending.length, 0);
  assert.equal(result.postMigrationComplete, false);
  assert.equal(result.readyForMigration, false);
});

test("post-migration verification requires the legacy photo album compatibility trigger", async () => {
  const allMigrations = [...historicalMigrations, ...pendingMigrations];
  const extraColumns = Object.entries(FINAL_MIGRATION_COLUMNS).flatMap(([table, columns]) => columns.map((column) => [table, column, "text"]));
  const client = fakeClient({ registered: allMigrations, extraColumns, extraTables: FINAL_MIGRATION_TABLES, legacyPhotoAlbumTrigger: false });
  const result = await inspectProductionDatabaseReadOnly(client, allMigrations);
  assert.equal(result.queue.pending.length, 0);
  assert.equal(result.legacyPhotoAlbumSyncTrigger, false);
  assert.equal(result.postMigrationComplete, false);
  assert.equal(result.readyForMigration, false);
  assert.match(renderProductionPreflight(result), /FAIL Legacy photo album compatibility/u);
});

test("preflight executes catalog and data inspection inside one read-only transaction and never writes", async () => {
  const client = fakeClient();
  const result = await inspectProductionDatabaseReadOnly(client, [...historicalMigrations, ...pendingMigrations]);
  assert.equal(result.readyForMigration, true);
  assert.equal(result.database, "default_db");
  assert.equal(result.queue.pending.length, pendingMigrations.length);
  assert.equal(client.events[0].sql, "BEGIN READ ONLY");
  assert.equal(client.events.at(-1).sql, "ROLLBACK");
  assert.ok(client.events.every(({ sql }) => /^(?:SELECT\b|BEGIN READ ONLY$|ROLLBACK$|SET LOCAL\b)/iu.test(sql.trim())));
  const rendered = renderProductionPreflight(result);
  assert.match(rendered, /database name is default_db/u);
  assert.doesNotMatch(rendered, /runtime-test-role|never-printed-test-password|prod-db\.example/u);
});

test("preflight aggregates legacy conflicts and never returns user or couple identifiers", async () => {
  const coupleId = "00000000-0000-4000-8000-000000000001";
  const userId = "00000000-0000-4000-8000-000000000002";
  const client = fakeClient({ users: [userId], couples: { [userId]: [coupleId] } });
  const originalQuery = client.query.bind(client);
  client.query = async (sql, params = []) => {
    if (sql.includes("AS member_count")) {
      client.events.push({ sql, params });
      return { rows: [{ member_count: 2, invalid_collection_rows: 0, blank_legacy_list_names: 1,
        photo_size_conflicts: 2, orphan_album_links: 0, orphan_event_links: 0, existing_photo_count: 7 }] };
    }
    return originalQuery(sql, params);
  };
  const result = await inspectProductionDatabaseReadOnly(client, [...historicalMigrations, ...pendingMigrations]);
  assert.equal(result.dataScanComplete, true);
  assert.equal(result.dataConflicts.blank_legacy_list_names, 1);
  assert.equal(result.dataConflicts.photo_size_conflicts, 2);
  assert.equal(result.dataConflicts.invalid_notification_settings, 0);
  assert.equal(result.existingPhotoCount, 7);
  assert.equal(result.readyForMigration, false);
  const rendered = renderProductionPreflight(result);
  assert.match(rendered, /Migrations planned by the current runner:[\s\S]*2026120919_photo_album_legacy_write_compat\.sql/u);
  assert.doesNotMatch(rendered, new RegExp(userId, "u"));
  assert.doesNotMatch(rendered, new RegExp(coupleId, "u"));
});

test("preflight blocks migrations when alter/reference privileges or legacy constraints would fail", async () => {
  const userId = "00000000-0000-4000-8000-000000000002";
  const coupleId = "00000000-0000-4000-8000-000000000001";
  const client = fakeClient({
    registered: historicalMigrations,
    users: [userId],
    couples: { [userId]: [coupleId] },
    ownerMissing: "calendar_event_exceptions",
    referenceMissing: ["couple_photos"],
    settingsConflicts: 1,
    coverConflicts: 1,
    extraColumns: [["couples", "cover_photo_id", "uuid"]],
  });
  const result = await inspectProductionDatabaseReadOnly(client, [...historicalMigrations, ...pendingMigrations]);
  assert.deepEqual(result.ownershipMissing, ["calendar_event_exceptions"]);
  assert.deepEqual(result.referencePrivilegesMissing, ["couple_photos"]);
  assert.equal(result.dataConflicts.invalid_cover_photo_references, 1);
  assert.equal(result.dataConflicts.invalid_notification_settings, 1);
  assert.equal(result.readyForMigration, false);
});

test("preflight failure rolls back and exposes only stage plus SQLSTATE", async () => {
  const client = fakeClient({ failAt: "SELECT version FROM public.schema_migrations ORDER BY version" });
  await assert.rejects(
    inspectProductionDatabaseReadOnly(client, historicalMigrations),
    (error) => error.safeStage === "migration_ledger_versions" && error.safeSqlState === "42501" && !error.message.includes("secret-bearing"),
  );
  assert.equal(client.events.at(-1).sql, "ROLLBACK");
});
