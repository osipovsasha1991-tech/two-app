import { sortMigrationFiles } from "./migration-queue-core.mjs";

export const PRODUCTION_SCHEMA_FLOOR = "2026120911_notifications.sql";
export const PRODUCTION_BASE_TABLES = [
  "schema_migrations", "rate_limits", "users", "profiles", "couples", "couple_members",
  "couple_invites", "couple_entries", "calendar_events", "calendar_event_exceptions", "couple_photos", "couple_albums",
  "user_notification_settings", "user_notifications",
];

export const FINAL_MIGRATION_TABLES = [
  "couple_shopping_lists", "couple_task_lists", "couple_habit_completions", "couple_trips",
  "trip_itinerary_items", "trip_bookings", "trip_packing_items", "couple_finance_categories",
  "couple_finance_expenses", "couple_finance_expense_splits", "couple_finance_settlements",
  "couple_finance_budgets", "couple_album_photos", "couple_photo_calendar_links", "couple_photo_uploads",
  "user_push_subscriptions", "notification_user_queue", "notification_delivery_outbox", "finance_schedules", "vehicles", "vehicle_files", "close_birthdays", "couple_children",
];
export const FINAL_RLS_TABLES = [
  "couple_shopping_lists", "couple_task_lists", "couple_habit_completions", "couple_trips",
  "trip_itinerary_items", "trip_bookings", "trip_packing_items", "couple_finance_categories",
  "couple_finance_expenses", "couple_finance_expense_splits", "couple_finance_settlements",
  "couple_finance_budgets", "couple_album_photos", "couple_photo_calendar_links", "couple_photo_uploads",
  "user_push_subscriptions", "notification_user_queue", "notification_delivery_outbox", "finance_schedules", "vehicles", "vehicle_files", "close_birthdays", "couple_children",
];

const REQUIRED_COLUMNS = {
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
  user_notification_settings: ["user_id", "events_enabled", "tasks_enabled"],
  user_notifications: ["id", "owner_user_id", "dedupe_key", "kind", "created_at"],
};

export const FINAL_MIGRATION_COLUMNS = {
  couple_children: ["reminder_days"],
  close_birthdays: ["id", "reminder_days"],
  finance_schedules: ["id","owner_user_id","couple_id","first_member","second_member","revision","plan"],
  vehicle_files: ["id","vehicle_id","request_id","kind","file_name","byte_size","created_at","object_key"],
  vehicles: ["nickname","osago_days","kasko_days","service_days","id", "owner_user_id", "couple_id", "make", "model", "osago", "kasko", "service", "revision", "created_at", "updated_at"],
  calendar_event_exceptions: ["override"],
  couples: ["cover_photo_id"],
  couple_entries: ["shopping_list_id", "task_list_id", "trip_id"],
  calendar_events: ["trip_id", "schedule_id"],
  couple_albums: ["visibility", "owner_user_id", "trip_id"],
  couple_photos: ["visibility", "owner_user_id", "thumbnail_key"],
  user_notification_settings: ["time_zone", "quiet_hours_start", "quiet_hours_end"],
};

const REQUIRED_RLS_TABLES = [
  "couples", "couple_members", "couple_invites", "couple_entries", "calendar_events",
  "calendar_event_exceptions", "couple_photos", "couple_albums", "user_notification_settings", "user_notifications",
];
// Every pre-existing table altered by 0912-0919 must be alterable by this role.
const REQUIRED_OWNER_TABLES = [
  "couples", "couple_entries", "calendar_events", "calendar_event_exceptions",
  "couple_photos", "couple_albums", "user_notification_settings",
];
const REQUIRED_REFERENCE_TABLES = ["users", "couples", "couple_members", "couple_entries", "calendar_events", "couple_photos", "couple_albums"];

const SQL = {
  identity: `SELECT current_database() AS database, current_user AS role,
      r.rolsuper, r.rolbypassrls, has_schema_privilege(current_user, 'public', 'CREATE') AS public_create
    FROM pg_roles r WHERE r.rolname = current_user`,
  relations: `SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled,
      c.relforcerowsecurity AS rls_forced,
      pg_has_role(current_user, c.relowner, 'USAGE') AS can_alter
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p')`,
  references: `SELECT table_name,
      has_table_privilege(current_user, format('%I.%I', 'public', table_name), 'REFERENCES') AS can_reference
    FROM unnest($1::text[]) AS targets(table_name)`,
  columns: `SELECT table_name, column_name, data_type
    FROM information_schema.columns
    WHERE table_schema='public' AND table_name = ANY($1::text[])`,
  inviteIndex: `SELECT i.indisunique AS is_unique, pg_get_expr(i.indpred, i.indrelid) AS predicate
    FROM pg_index i JOIN pg_class x ON x.oid=i.indexrelid
    JOIN pg_namespace n ON n.oid=x.relnamespace
    WHERE n.nspname='public' AND x.relname='couple_invites_link_token_hash_unique'`,
  memberTrigger: `SELECT t.tgname, t.tgenabled <> 'D' AS enabled, p.proname
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE n.nspname='public' AND c.relname='couple_members' AND t.tgname='couple_members_limit' AND NOT t.tgisinternal`,
  legacyPhotoAlbumTrigger: `SELECT t.tgenabled <> 'D' AS enabled, p.proname,
      pg_get_triggerdef(t.oid) AS definition
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE n.nspname='public' AND c.relname='couple_photos'
      AND t.tgname='two_sync_photo_album_from_legacy' AND NOT t.tgisinternal`,
  vehicleGuards: `SELECT
      EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename='vehicles'
        AND policyname='two_vehicles_access' AND cmd='ALL' AND permissive='PERMISSIVE')
      AND EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename='vehicles'
        AND policyname='two_vehicles_creator' AND cmd='INSERT' AND permissive='RESTRICTIVE')
      AND EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename='user_notifications'
        AND policyname='two_vehicle_inbox_source' AND cmd='SELECT' AND permissive='RESTRICTIVE')
      AND EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename='notification_delivery_outbox'
        AND policyname='two_vehicle_delivery_protocol' AND cmd='ALL' AND permissive='RESTRICTIVE')
      AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid=to_regclass('public.vehicles')
        AND tgname='two_vehicle_identity' AND tgenabled IN ('O','A')
        AND tgfoid=to_regprocedure('public.two_vehicle_identity_guard()')) AS guarded`,
  memberFunction: "SELECT to_regprocedure('public.enforce_couple_member_limit()') IS NOT NULL AS exists",
  ledgerExists: "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists",
  ledger: "SELECT version FROM public.schema_migrations ORDER BY version",
  userVisibility: `SELECT c.relrowsecurity AS rls_enabled,
      has_table_privilege(current_user, 'public.users', 'SELECT') AS can_select
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='users'`,
  userIds: "SELECT id::text AS user_id FROM public.users ORDER BY id LIMIT 5001",
  memberships: "SELECT couple_id::text AS couple_id FROM public.couple_members WHERE user_id=$1::uuid ORDER BY couple_id",
  setUserContext: "SELECT set_config('app.user_id', $1::text, true), set_config('app.couple_id', '', true)",
  setCoupleContext: "SELECT set_config('app.couple_id', $1::text, true)",
  coupleDataChecks: `SELECT
      (SELECT count(*)::integer FROM couple_members WHERE couple_id=$1::uuid) AS member_count,
      (SELECT count(*)::integer FROM couple_entries ce WHERE ce.couple_id=$1::uuid AND
        ((ce.kind='collection' AND ce.collection_category IS NOT NULL AND ce.collection_category NOT IN
          ('recipe','travel','shopping','date_idea','media','task','goal','place','link','custom','other'))
         OR (ce.kind<>'collection' AND ce.collection_category IS NOT NULL))) AS invalid_collection_rows,
      (SELECT count(*)::integer FROM couple_entries ce WHERE ce.couple_id=$1::uuid AND ce.kind='collection'
        AND ce.collection_category IN ('shopping','task') AND NULLIF(ce.details->>'listName','') IS NOT NULL
        AND btrim(ce.details->>'listName')='') AS blank_legacy_list_names,
      (SELECT count(*)::integer FROM couple_photos p WHERE p.couple_id=$1::uuid
        AND (p.byte_size < 1 OR p.byte_size > 41943040)) AS photo_size_conflicts,
      (SELECT count(*)::integer FROM couple_photos p WHERE p.couple_id=$1::uuid AND p.album_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM couple_albums a WHERE a.couple_id=p.couple_id AND a.id=p.album_id)) AS orphan_album_links,
      (SELECT count(*)::integer FROM couple_photos p WHERE p.couple_id=$1::uuid AND p.calendar_event_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM calendar_events e WHERE e.couple_id=p.couple_id AND e.id=p.calendar_event_id)) AS orphan_event_links,
      (SELECT count(*)::integer FROM couple_photos p WHERE p.couple_id=$1::uuid) AS existing_photo_count,
      (SELECT count(*)::integer FROM couple_entries ce WHERE ce.couple_id=$1::uuid AND ce.kind='collection' AND ce.collection_category='shopping') AS shopping_entries_to_link,
      (SELECT count(*)::integer FROM couple_entries ce WHERE ce.couple_id=$1::uuid AND ce.kind='collection' AND ce.collection_category='task') AS task_entries_to_link,
      (SELECT count(*)::integer FROM couple_albums a WHERE a.couple_id=$1::uuid AND a.created_by IS NOT NULL) AS albums_to_backfill_owner,
      (SELECT count(*)::integer FROM couple_photos p WHERE p.couple_id=$1::uuid AND p.created_by IS NOT NULL) AS photos_to_backfill_owner,
      (SELECT count(*)::integer FROM couple_photos p WHERE p.couple_id=$1::uuid AND p.album_id IS NOT NULL) AS album_links_to_backfill,
      (SELECT count(*)::integer FROM couple_photos p WHERE p.couple_id=$1::uuid AND p.calendar_event_id IS NOT NULL) AS calendar_links_to_backfill`,
  coverPhotoConflict: `SELECT count(*)::integer AS conflicts FROM couples c
    WHERE c.id=$1::uuid AND c.cover_photo_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM couple_photos p WHERE p.couple_id=c.id AND p.id=c.cover_photo_id
    )`,
};

function notificationSettingsConflictQuery(columns) {
  const hasTimeZone = columns.get("user_notification_settings")?.has("time_zone") ?? false;
  const hasStart = columns.get("user_notification_settings")?.has("quiet_hours_start") ?? false;
  const hasEnd = columns.get("user_notification_settings")?.has("quiet_hours_end") ?? false;
  const checks = [];
  if (hasTimeZone) checks.push(`(time_zone IS NOT NULL AND NOT (
    char_length(time_zone) BETWEEN 1 AND 100
    AND time_zone ~ '^[A-Za-z0-9._+-]+(/[A-Za-z0-9._+-]+)*$'
    AND position('..' IN time_zone) = 0
  ))`);
  if (hasStart && hasEnd) checks.push(`((quiet_hours_start IS NULL) <> (quiet_hours_end IS NULL)
    OR (quiet_hours_start IS NOT NULL AND quiet_hours_end IS NOT NULL AND quiet_hours_start = quiet_hours_end))`);
  else if (hasStart) checks.push("quiet_hours_start IS NOT NULL");
  else if (hasEnd) checks.push("quiet_hours_end IS NOT NULL");
  if (!checks.length) return null;
  return `SELECT count(*)::integer AS conflicts FROM public.user_notification_settings
    WHERE user_id=$1::uuid AND (${checks.join(" OR ")})`;
}

function safeFailure(stage, cause) {
  const error = new Error(`Production read-only preflight failed at ${stage}.`);
  error.safeStage = stage;
  let current = cause;
  const seen = new Set();
  for (let depth = 0; current && depth < 8 && !seen.has(current); depth += 1) {
    if (typeof current === "object") seen.add(current);
    if (typeof current?.code === "string" && /^[0-9A-Z]{5}$/u.test(current.code)) {
      error.safeSqlState = current.code;
      break;
    }
    current = current?.cause;
  }
  return error;
}

export function planProductionMigrationQueue(registeredVersions, availableFiles) {
  const files = sortMigrationFiles(availableFiles);
  const registered = [...new Set(registeredVersions)];
  const fileSet = new Set(files);
  const registeredSet = new Set(registered);
  const unknown = registered.filter((version) => !fileSet.has(version)).sort();
  const pending = files.filter((version) => !registeredSet.has(version));
  const firstPendingIndex = files.findIndex((version) => !registeredSet.has(version));
  const appliedAfterGap = firstPendingIndex < 0 ? [] : files.slice(firstPendingIndex + 1).filter((version) => registeredSet.has(version));
  const olderPending = pending.filter((version) => version < "2026120912_");
  const baselinePresent = registeredSet.has(PRODUCTION_SCHEMA_FLOOR);
  return {
    files,
    registered: registered.sort(),
    pending,
    unknown,
    appliedAfterGap,
    olderPending,
    baselinePresent,
    consistent: baselinePresent && unknown.length === 0 && appliedAfterGap.length === 0 && olderPending.length === 0,
  };
}

/** Execute catalog and aggregate checks inside one bounded, read-only transaction. */
export async function inspectProductionDatabaseReadOnly(client, availableFiles) {
  let transactionOpen = false;
  let destroyClient = false;
  let stage = "begin_read_only";
  const query = async (label, sql, params) => {
    stage = label;
    try { return await client.query(sql, params); } catch (cause) { throw safeFailure(label, cause); }
  };

  try {
    await query(stage, "BEGIN READ ONLY");
    transactionOpen = true;
    await query("set_statement_timeout", "SET LOCAL statement_timeout = '5000ms'");
    await query("set_lock_timeout", "SET LOCAL lock_timeout = '1000ms'");
    await query("set_idle_timeout", "SET LOCAL idle_in_transaction_session_timeout = '15000ms'");

    const identityResult = await query("database_identity", SQL.identity);
    const identity = identityResult.rows?.[0];
    const relationsResult = await query("catalog_tables", SQL.relations);
    const relationMap = new Map((relationsResult.rows ?? []).map((row) => [row.table_name, row]));
    const missingTables = PRODUCTION_BASE_TABLES.filter((name) => !relationMap.has(name));
    const columnTables = [...new Set([...Object.keys(REQUIRED_COLUMNS), ...Object.keys(FINAL_MIGRATION_COLUMNS)])]
      .filter((name) => relationMap.has(name));
    const columnResult = await query("required_columns", SQL.columns, [columnTables]);
    const columns = new Map();
    for (const row of columnResult.rows ?? []) {
      if (!columns.has(row.table_name)) columns.set(row.table_name, new Map());
      columns.get(row.table_name).set(row.column_name, row.data_type);
    }
    const missingColumns = [];
    for (const [table, required] of Object.entries(REQUIRED_COLUMNS)) {
      for (const column of required) if (!columns.get(table)?.has(column)) missingColumns.push(`${table}.${column}`);
    }
    const finalSchemaMissingTables = FINAL_MIGRATION_TABLES.filter((name) => !relationMap.has(name));
    const finalSchemaMissingColumns = [];
    for (const [table, expected] of Object.entries(FINAL_MIGRATION_COLUMNS)) {
      for (const column of expected) if (!columns.get(table)?.has(column)) finalSchemaMissingColumns.push(`${table}.${column}`);
    }
    const linkHashType = columns.get("couple_invites")?.get("link_token_hash") ?? null;

    const indexResult = await query("invite_hash_index", SQL.inviteIndex);
    const inviteHashIndex = indexResult.rows?.[0] ?? null;
    const inviteHashIndexValid = Boolean(inviteHashIndex?.is_unique &&
      /link_token_hash\s+IS\s+NOT\s+NULL/iu.test(inviteHashIndex.predicate ?? ""));
    const triggerResult = await query("member_limit_trigger", SQL.memberTrigger);
    const trigger = triggerResult.rows?.[0] ?? null;
    const legacyPhotoTriggerResult = await query("legacy_photo_album_compatibility_trigger", SQL.legacyPhotoAlbumTrigger);
    const legacyPhotoTrigger = legacyPhotoTriggerResult.rows?.[0] ?? null;
    const functionResult = await query("member_limit_function", SQL.memberFunction);
    const ledgerExistsResult = await query("migration_ledger_presence", SQL.ledgerExists);
    const ledgerExists = ledgerExistsResult.rows?.[0]?.exists === true;
    const versionsResult = ledgerExists ? await query("migration_ledger_versions", SQL.ledger) : { rows: [] };
    const queue = planProductionMigrationQueue((versionsResult.rows ?? []).map((row) => row.version), availableFiles);

    const ownershipMissing = REQUIRED_OWNER_TABLES.filter((table) => !relationMap.get(table)?.can_alter);
    if (queue.pending.includes("2026121902_vehicle_files_and_reminders.sql")) {
      for (const table of ["vehicles","close_birthdays","couple_children","object_storage_deletions"]) {
        if (relationMap.has(table) && !relationMap.get(table).can_alter) ownershipMissing.push(table);
      }
    }
    if (queue.pending.includes("2026121901_vehicles.sql")) {
      for (const table of ["user_notifications", "notification_delivery_outbox"]) {
        if (relationMap.has(table) && !relationMap.get(table).can_alter) ownershipMissing.push(table);
      }
    }
    const referenceResult = await query("migration_reference_privileges", SQL.references, [REQUIRED_REFERENCE_TABLES]);
    const referenceMap = new Map((referenceResult.rows ?? []).map((row) => [row.table_name, row.can_reference]));
    const referencePrivilegesMissing = REQUIRED_REFERENCE_TABLES.filter((table) => referenceMap.get(table) !== true);
    const rlsMissing = REQUIRED_RLS_TABLES.filter((table) => {
      const relation = relationMap.get(table);
      return relation && (!relation.rls_enabled || !relation.rls_forced);
    });
    const finalRlsMissing = FINAL_RLS_TABLES.filter((table) => {
      const relation = relationMap.get(table);
      return relation && (!relation.rls_enabled || !relation.rls_forced);
    });

    if (queue.registered.includes("2026121901_vehicles.sql")) {
      const guards = await query("vehicle_access_guards", SQL.vehicleGuards);
      if (guards.rows?.[0]?.guarded !== true) finalRlsMissing.push("vehicle_access_guards");
    }

    const usersRelation = relationMap.get("users");
    const userVisibilityResult = usersRelation ? await query("data_scan_permissions", SQL.userVisibility) : { rows: [] };
    const visibility = userVisibilityResult.rows?.[0];
    let dataScanComplete = Boolean(visibility?.can_select && visibility.rls_enabled === false);
    const dataConflicts = {
      invalid_collection_rows: 0, blank_legacy_list_names: 0, photo_size_conflicts: 0,
      orphan_album_links: 0, orphan_event_links: 0, couples_over_member_limit: 0,
      invalid_cover_photo_references: 0, invalid_notification_settings: 0,
    };
    const dataImpact = {
      shopping_entries_to_link: 0, task_entries_to_link: 0, albums_to_backfill_owner: 0,
      photos_to_backfill_owner: 0, album_links_to_backfill: 0, calendar_links_to_backfill: 0,
    };
    let existingPhotoCount = 0;
    const migrationNeedsLegacyChecks = queue.pending.some((version) =>
      ["2026120913_", "2026120914_", "2026120917_", "2026120918_"].some((prefix) => version.startsWith(prefix)));
    const coverPhotoColumnExists = columns.get("couples")?.has("cover_photo_id") ?? false;
    const notificationSettingsConflictSql = notificationSettingsConflictQuery(columns);

    if (dataScanComplete && migrationNeedsLegacyChecks) {
      const usersResult = await query("data_scan_user_ids", SQL.userIds);
      const userRows = usersResult.rows ?? [];
      if (userRows.length >= 5001) {
        dataScanComplete = false;
      } else {
        const seenCouples = new Set();
        for (const userRow of userRows) {
          const userId = userRow.user_id;
          await query("data_scan_set_user", SQL.setUserContext, [userId]);
          const membershipResult = await query("data_scan_memberships", SQL.memberships, [userId]);
          for (const membership of membershipResult.rows ?? []) {
            const coupleId = membership.couple_id;
            if (seenCouples.has(coupleId)) continue;
            seenCouples.add(coupleId);
            await query("data_scan_set_couple", SQL.setCoupleContext, [coupleId]);
            const conflicts = (await query("legacy_data_conflicts", SQL.coupleDataChecks, [coupleId])).rows?.[0] ?? {};
            for (const key of Object.keys(dataConflicts)) {
              if (key === "couples_over_member_limit") {
                if (Number(conflicts.member_count ?? 0) > 2) dataConflicts[key] += 1;
              } else {
                dataConflicts[key] += Number(conflicts[key] ?? 0);
              }
            }
            for (const key of Object.keys(dataImpact)) dataImpact[key] += Number(conflicts[key] ?? 0);
            if (coverPhotoColumnExists) {
              const coverConflicts = (await query("legacy_cover_photo_conflicts", SQL.coverPhotoConflict, [coupleId])).rows?.[0]?.conflicts ?? 0;
              dataConflicts.invalid_cover_photo_references += Number(coverConflicts);
            }
            existingPhotoCount += Number(conflicts.existing_photo_count ?? 0);
          }
          if (notificationSettingsConflictSql) {
            const settingsConflicts = (await query("legacy_notification_settings_conflicts", notificationSettingsConflictSql, [userId])).rows?.[0]?.conflicts ?? 0;
            dataConflicts.invalid_notification_settings += Number(settingsConflicts);
          }
        }
      }
    }

    const results = {
      database: identity?.database ?? null,
      identityMatches: identity?.database === "default_db",
      roleSafe: identity?.rolsuper === false && identity?.rolbypassrls === false,
      canCreatePublicObjects: identity?.public_create === true,
      missingTables,
      missingColumns,
      linkHashType,
      inviteHashIndexValid,
      memberLimitFunction: functionResult.rows?.[0]?.exists === true,
      memberLimitTrigger: Boolean(trigger?.enabled && trigger?.proname === "enforce_couple_member_limit"),
      legacyPhotoAlbumSyncTrigger: Boolean(legacyPhotoTrigger?.enabled &&
        legacyPhotoTrigger?.proname === "two_sync_photo_album_from_legacy" &&
        /AFTER INSERT OR UPDATE OF couple_id, album_id, sort_order ON (?:public\.)?couple_photos/iu.test(legacyPhotoTrigger?.definition ?? "")),
      ownershipMissing,
      referencePrivilegesMissing,
      rlsMissing,
      finalSchemaMissingTables,
      finalSchemaMissingColumns,
      finalRlsMissing,
      ledgerExists,
      queue,
      dataScanComplete: migrationNeedsLegacyChecks ? dataScanComplete : true,
      dataConflicts,
      dataImpact,
      existingPhotoCount,
      migrationNeedsLegacyChecks,
    };
    results.postMigrationComplete = results.queue.pending.length === 0 && results.queue.consistent &&
      results.finalSchemaMissingTables.length === 0 && results.finalSchemaMissingColumns.length === 0 &&
      results.finalRlsMissing.length === 0 && results.legacyPhotoAlbumSyncTrigger;
    const migrationPreconditionsPass = results.identityMatches && results.roleSafe && results.canCreatePublicObjects &&
      !results.missingTables.length && !results.missingColumns.length && results.linkHashType === "text" &&
      results.inviteHashIndexValid && results.memberLimitFunction && results.memberLimitTrigger &&
      !results.ownershipMissing.length && !results.referencePrivilegesMissing.length && !results.rlsMissing.length && results.ledgerExists && results.queue.consistent &&
      results.dataScanComplete && Object.values(results.dataConflicts).every((count) => count === 0);
    // Missing final additions are expected before applying the queue, but not after it is empty.
    results.readyForMigration = migrationPreconditionsPass &&
      (results.queue.pending.length > 0 || results.postMigrationComplete);

    stage = "rollback_read_only";
    await query(stage, "ROLLBACK");
    transactionOpen = false;
    return results;
  } catch (cause) {
    if (transactionOpen) {
      try { await client.query("ROLLBACK"); transactionOpen = false; }
      catch { destroyClient = true; }
    }
    const error = cause?.safeStage ? cause : safeFailure(stage, cause);
    error.destroyClient = destroyClient;
    throw error;
  }
}

export function renderProductionPreflight(result) {
  const lines = ["Production database preflight (read-only transaction)"];
  const add = (name, passed, detail) => lines.push(`${passed ? "PASS" : "FAIL"} ${name}: ${detail}`);
  add("Target identity", result.identityMatches, result.identityMatches ? "database name is default_db; configured target matched" : "database identity does not match default_db");
  add("Migration role", result.roleSafe && result.canCreatePublicObjects && !result.ownershipMissing.length,
    result.roleSafe ? `schema CREATE=${result.canCreatePublicObjects}; alter ownership gaps=${result.ownershipMissing.length}` : "SUPERUSER/BYPASSRLS role detected");
  add("Migration references", result.referencePrivilegesMissing.length === 0,
    `missing REFERENCES privileges=${result.referencePrivilegesMissing.length}`);
  add("Existing schema", !result.missingTables.length && !result.missingColumns.length,
    `missing tables=${result.missingTables.length}; missing columns=${result.missingColumns.length}`);
  add("Invite token objects", result.linkHashType === "text" && result.inviteHashIndexValid,
    `link_token_hash type=${result.linkHashType ?? "missing"}; unique partial index=${result.inviteHashIndexValid}`);
  add("Member limit", result.memberLimitFunction && result.memberLimitTrigger,
    `function=${result.memberLimitFunction}; trigger=${result.memberLimitTrigger}`);
  add("Legacy photo album compatibility", result.legacyPhotoAlbumSyncTrigger,
    `reverse sync trigger=${result.legacyPhotoAlbumSyncTrigger}`);
  add("RLS/FORCE RLS", result.rlsMissing.length === 0, `tables with missing RLS protection=${result.rlsMissing.length}`);
  add("Migration ledger/order", result.ledgerExists && result.queue.consistent,
    `registered=${result.queue.registered.length}; unknown=${result.queue.unknown.length}; gaps=${result.queue.appliedAfterGap.length}; baseline 0911=${result.queue.baselinePresent}`);
  lines.push(`Post-migration schema check: ${result.queue.pending.length ? `not final yet; pending=${result.queue.pending.length}` : result.postMigrationComplete ? "PASS; migration queue and expected additive objects are present" : `FAIL; missing tables=${result.finalSchemaMissingTables.length}; columns=${result.finalSchemaMissingColumns.length}; RLS/guard checks=${result.finalRlsMissing.length}`}`);
  add("Legacy data checks", result.dataScanComplete && Object.values(result.dataConflicts).every((count) => count === 0),
    result.dataScanComplete ? `conflicting rows=${Object.values(result.dataConflicts).reduce((sum, n) => sum + n, 0)}` : "full data scan could not be completed; do not migrate");
  if (result.migrationNeedsLegacyChecks && result.existingPhotoCount > 0) {
    lines.push(`INFO Existing photos potentially needing thumbnail backfill after 0917: ${result.existingPhotoCount} (count only; no object data read).`);
  }
  if (result.migrationNeedsLegacyChecks) {
    lines.push(`INFO Existing rows to enrich (counts only): shopping entries=${result.dataImpact.shopping_entries_to_link}; task entries=${result.dataImpact.task_entries_to_link}; album owner rows=${result.dataImpact.albums_to_backfill_owner}; photo owner rows=${result.dataImpact.photos_to_backfill_owner}; album links=${result.dataImpact.album_links_to_backfill}; calendar links=${result.dataImpact.calendar_links_to_backfill}.`);
  }
  lines.push("Registered versions:");
  for (const version of result.queue.registered) lines.push(`  ${version}`);
  lines.push("Migrations planned by the current runner:");
  if (!result.queue.pending.length) lines.push("  none");
  else for (const version of result.queue.pending) lines.push(`  ${version}`);
  lines.push(`FINAL: ${result.readyForMigration ? "PREFLIGHT PASSED" : "PREFLIGHT BLOCKED; do not run migrations"}`);
  return lines.join("\n");
}

export function safePreflightErrorMessage(error) {
  const code = typeof error?.safeSqlState === "string" && /^[0-9A-Z]{5}$/u.test(error.safeSqlState)
    ? ` SQLSTATE=${error.safeSqlState}` : "";
  const stage = typeof error?.safeStage === "string" && /^[a-z0-9_]+$/u.test(error.safeStage) ? error.safeStage : "unknown";
  return `Read-only production preflight failed at ${stage}.${code} Details were suppressed.`;
}
