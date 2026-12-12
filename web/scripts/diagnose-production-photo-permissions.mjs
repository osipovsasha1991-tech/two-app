import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";

const { Pool } = pg;
const LOCAL_DIAGNOSTIC_TARGET = Object.freeze({ host: "postgres", port: 5432, database: "two_local_test" });
const LOCAL_DIAGNOSTIC_CONFIRMATION = "I_UNDERSTAND_THIS_IS_LOCAL_ONLY";
const TABLES = [
  "sessions", "users", "couples", "couple_members", "profiles", "relationship_dates", "couple_children",
  "calendar_events", "calendar_event_exceptions", "couple_entries", "couple_trips", "couple_finance_expenses",
  "wishlist_items", "user_preferences", "rate_limits", "couple_photos", "couple_photo_uploads", "couple_albums",
  "couple_album_photos", "couple_photo_calendar_links", "object_storage_deletions", "user_notification_settings",
  "user_notifications",
];

const C = (query, table, operation, columns = []) => ({ query, table, operation, columns });
const REQUIREMENTS = [
  C("request_context.session_lookup", "sessions", "SELECT", ["token_hash", "user_id", "expires_at"]),
  C("request_context.verified_user", "users", "SELECT", ["id", "email_verified_at"]),
  C("request_context.membership_lookup", "couple_members", "SELECT", ["user_id", "couple_id", "role"]),
  C("rate_limit.atomic_hit.insert", "rate_limits", "INSERT", ["key_hash", "window_started_at", "hits"]),
  C("rate_limit.atomic_hit.update", "rate_limits", "UPDATE", ["window_started_at", "hits"]),
  C("rate_limit.atomic_hit.read_existing", "rate_limits", "SELECT", ["window_started_at", "hits"]),
  C("rate_limit.cleanup.sampled", "rate_limits", "DELETE", []),

  C("photo.upload.user_lock", "users", "LOCK", ["id"]),
  C("photo.upload.couple_lock", "couples", "LOCK", ["id"]),
  C("photo.upload.membership_lock", "couple_members", "LOCK", ["user_id", "couple_id"]),
  C("photo.upload.album_scope_lock", "couple_albums", "LOCK", ["id", "couple_id", "visibility", "owner_user_id"]),
  C("photo.upload.entry_scope", "couple_entries", "SELECT", ["id", "couple_id"]),
  C("photo.upload.event_scope", "calendar_events", "SELECT", ["id", "couple_id", "starts_at", "ends_at", "all_day", "time_zone", "recurrence"]),
  C("photo.upload.event_exception_scope", "calendar_event_exceptions", "SELECT", ["event_id", "occurrence_start", "override"]),
  C("photo.upload.resume_lock", "couple_photo_uploads", "LOCK", ["id", "user_id", "couple_id", "pending_key", "declared_type", "visibility", "album_id", "entry_id", "calendar_event_id", "occurrence_start", "expires_at"]),
  C("photo.upload.already_completed", "couple_photos", "SELECT", ["id", "couple_id", "created_by"]),
  C("photo.upload.pending_row", "couple_photo_uploads", "INSERT", ["id", "couple_id", "user_id", "pending_key", "declared_type", "visibility", "album_id", "entry_id", "calendar_event_id", "occurrence_start", "expires_at"]),
  C("photo.upload.expired_pending_row", "couple_photo_uploads", "DELETE"),
  C("photo.upload.cancel_pending_row", "couple_photo_uploads", "DELETE"),
  C("photo.upload.cancel_returning_pending_key", "couple_photo_uploads", "SELECT", ["pending_key"]),

  C("photo.persist.user_lock", "users", "LOCK", ["id"]),
  C("photo.persist.membership_lock", "couple_members", "LOCK", ["user_id", "couple_id"]),
  C("photo.persist.couple_lock", "couples", "LOCK", ["id"]),
  C("photo.persist.pending_upload_lock", "couple_photo_uploads", "LOCK", ["id", "user_id", "couple_id", "pending_key", "declared_type", "visibility", "album_id", "entry_id", "calendar_event_id", "occurrence_start", "expires_at"]),
  C("photo.persist.album_scope_lock", "couple_albums", "LOCK", ["id", "couple_id", "visibility"]),
  C("photo.persist.metadata_row", "couple_photos", "INSERT", ["id", "couple_id", "entry_id", "calendar_event_id", "object_key", "thumbnail_key", "content_type", "byte_size", "caption", "taken_at", "created_by", "owner_user_id", "visibility"]),
  C("photo.persist.album_link", "couple_album_photos", "INSERT", ["couple_id", "album_id", "photo_id"]),
  C("photo.persist.calendar_link", "couple_photo_calendar_links", "INSERT", ["couple_id", "photo_id", "calendar_event_id", "occurrence_start", "created_by"]),
  C("photo.persist.delete_pending_row", "couple_photo_uploads", "DELETE"),
  C("photo.persist.failed_object_cleanup_outbox", "object_storage_deletions", "INSERT", ["object_key"]),
  C("photo.persist.advisory_transaction_lock", "pg_catalog.pg_advisory_xact_lock", "FUNCTION", []),

  C("photo.list.photos", "couple_photos", "SELECT", ["id", "couple_id", "entry_id", "album_id", "sort_order", "calendar_event_id", "is_favorite", "visibility", "owner_user_id", "created_by", "content_type", "byte_size", "caption", "taken_at", "created_at", "thumbnail_key"]),
  C("photo.list.album_links", "couple_album_photos", "SELECT", ["couple_id", "photo_id", "album_id", "sort_order", "created_at"]),
  C("photo.list.albums", "couple_albums", "SELECT", ["couple_id", "id", "trip_id", "title", "description"]),
  C("photo.list.calendar_links", "couple_photo_calendar_links", "SELECT", ["couple_id", "photo_id", "calendar_event_id", "occurrence_start"]),
  C("photo.move.photo_lock", "couple_photos", "LOCK", ["id", "couple_id", "album_id"]),
  C("photo.move.album_links_lock", "couple_album_photos", "LOCK", ["couple_id", "album_id", "photo_id", "sort_order", "created_at"]),
  C("photo.move.album_links_update", "couple_album_photos", "UPDATE", ["sort_order"]),
  C("photo.album_link.couple_lock", "couples", "LOCK", ["id"]),
  C("photo.album_link.photo_lock", "couple_photos", "LOCK", ["id", "couple_id", "visibility", "owner_user_id"]),
  C("photo.album_link.album_lock", "couple_albums", "LOCK", ["id", "couple_id", "visibility", "owner_user_id"]),
  C("photo.album_link.insert", "couple_album_photos", "INSERT", ["couple_id", "album_id", "photo_id"]),
  C("photo.album_link.remove_cover", "couple_albums", "UPDATE", ["cover_photo_id", "updated_at"]),
  C("photo.album_link.remove", "couple_album_photos", "DELETE"),
  C("photo.visibility.couple_lock", "couples", "LOCK", ["id"]),
  C("photo.visibility.photo_lock", "couple_photos", "LOCK", ["id", "couple_id", "visibility", "owner_user_id"]),
  C("photo.visibility.album_lock", "couple_albums", "LOCK", ["id", "couple_id", "visibility", "owner_user_id"]),
  C("photo.visibility.album_cover_update", "couple_albums", "UPDATE", ["cover_photo_id", "updated_at"]),
  C("photo.visibility.couple_cover_update", "couples", "UPDATE", ["cover_photo_id", "updated_at"]),
  C("photo.visibility.trip_cover_update", "couple_trips", "UPDATE", ["cover_photo_id", "updated_at"]),
  C("photo.visibility.remove_links", "couple_album_photos", "DELETE"),
  C("photo.visibility.update_photo", "couple_photos", "UPDATE", ["visibility", "owner_user_id", "album_id"]),
  C("photo.metadata.update.is_favorite", "couple_photos", "UPDATE", ["is_favorite"]),
  C("photo.metadata.update.caption", "couple_photos", "UPDATE", ["caption"]),
  C("photo.metadata.update.taken_at", "couple_photos", "UPDATE", ["taken_at"]),
  C("photo.metadata.update.sort_order", "couple_photos", "UPDATE", ["sort_order"]),
  C("photo.metadata.update.returning", "couple_photos", "SELECT", ["id", "album_id", "sort_order", "is_favorite", "visibility", "caption", "taken_at"]),
  C("photo.delete.lock", "couple_photos", "LOCK", ["id", "couple_id"]),
  C("photo.delete.row", "couple_photos", "DELETE"),

  C("trigger.two_validate_photo_visibility", "couple_album_photos", "SELECT", ["couple_id", "photo_id", "album_id"]),
  C("trigger.two_validate_photo_visibility", "couple_albums", "SELECT", ["couple_id", "id", "visibility", "owner_user_id"]),
  C("trigger.two_validate_photo_visibility", "couples", "SELECT", ["id", "cover_photo_id"]),
  C("trigger.two_validate_photo_visibility", "couple_trips", "SELECT", ["couple_id", "cover_photo_id"]),
  C("trigger.two_validate_album_photo_link", "couple_photos", "SELECT", ["couple_id", "id", "visibility", "owner_user_id"]),
  C("trigger.two_validate_album_photo_link", "couple_albums", "SELECT", ["couple_id", "id", "visibility", "owner_user_id"]),
  C("trigger.two_validate_photo_upload_scope", "couple_albums", "SELECT", ["couple_id", "id", "visibility", "owner_user_id"]),
  C("trigger.two_sync_legacy_photo_album.update", "couple_photos", "UPDATE", ["album_id", "sort_order"]),
  C("trigger.two_sync_photo_album_from_legacy.delete", "couple_album_photos", "DELETE"),
  C("trigger.two_sync_legacy_photo_album.select", "couple_photos", "SELECT", ["couple_id", "id", "album_id"]),
  C("home.load_couple.members", "couple_members", "SELECT", ["user_id", "couple_id", "role"]),
  C("home.load_couple.couple", "couples", "SELECT", ["id", "name", "created_at", "cover_photo_id"]),
  C("home.load_events", "calendar_events", "SELECT", ["id", "couple_id", "trip_id", "title", "description", "category", "starts_at", "ends_at", "all_day", "location", "url", "recurrence", "reminders", "time_zone", "visibility"]),
  C("home.load_birthdays.profiles", "profiles", "SELECT", ["user_id", "display_name", "birthday", "birthday_visibility"]),
  C("home.load_birthdays.members", "couple_members", "SELECT", ["user_id", "couple_id"]),
  C("home.load_relationship_dates.events", "relationship_dates", "SELECT", ["id", "kind", "title", "event_date", "show_in_calendar", "show_on_home", "sensitive"]),
  C("home.days_counter", "relationship_dates", "SELECT", ["event_date", "kind", "show_on_home"]),
  C("home.load_children", "couple_children", "SELECT", ["id", "display_name", "birthday", "show_in_calendar"]),
  C("home.load_event_exceptions", "calendar_event_exceptions", "SELECT", ["event_id", "occurrence_start"]),
  C("home.load_trip", "couple_trips", "SELECT", ["id", "couple_id", "title", "starts_on", "ends_on", "status", "created_at"]),
  C("home.load_trip.event", "calendar_events", "SELECT", ["id", "couple_id", "trip_id"]),
  C("home.load_tasks", "couple_entries", "SELECT", ["id", "title", "details", "completed_at", "created_at", "kind", "collection_category"]),
  C("home.load_partner_wishlist", "wishlist_items", "SELECT", ["id", "owner_user_id", "visibility", "status", "title", "category", "priority", "price", "currency", "created_at"]),
  C("home.load_partner_preferences", "user_preferences", "SELECT", ["user_id", "visibility", "category_label", "answer", "created_at"]),
  C("home.load_recent_memories", "couple_photos", "SELECT", ["id", "caption", "taken_at", "created_at"]),
  C("home.load_on_this_day", "couple_photos", "SELECT", ["id", "caption", "taken_at"]),
  C("home.load_finance", "couple_finance_expenses", "SELECT", ["couple_id", "paid_on", "currency", "amount"]),
  C("home.load_finance.membership", "couple_members", "SELECT", ["user_id", "couple_id"]),

  C("notifications.create_settings", "user_notification_settings", "INSERT", ["user_id"]),
  C("notifications.load_settings", "user_notification_settings", "SELECT", ["user_id", "events_enabled", "birthdays_enabled", "anniversaries_enabled", "travel_enabled", "tasks_enabled", "time_zone", "quiet_hours_start", "quiet_hours_end"]),
  C("notifications.source_events", "calendar_events", "SELECT", ["id", "title", "category", "starts_at", "ends_at", "all_day", "recurrence", "reminders", "time_zone", "visibility"]),
  C("notifications.source_birthdays", "profiles", "SELECT", ["user_id", "display_name", "birthday", "birthday_visibility"]),
  C("notifications.source_birthdays.members", "couple_members", "SELECT", ["user_id", "couple_id"]),
  C("notifications.source_milestones", "relationship_dates", "SELECT", ["id", "kind", "title", "event_date", "show_in_calendar", "show_on_home", "sensitive"]),
  C("notifications.source_children", "couple_children", "SELECT", ["id", "display_name", "birthday", "show_in_calendar"]),
  C("notifications.source_entries", "couple_entries", "SELECT", ["id", "title", "collection_category", "details", "calendar_event_id", "completed_at", "created_at", "kind"]),
  C("notifications.source_activity.events", "calendar_events", "SELECT", ["id", "couple_id", "created_by", "visibility", "created_at"]),
  C("notifications.source_activity.members", "couple_members", "SELECT", ["couple_id", "user_id"]),
  C("notifications.source_activity.entries", "couple_entries", "SELECT", ["id", "couple_id", "created_by", "kind", "collection_category", "created_at", "source_entry_id"]),
  C("notifications.source_activity.trips", "couple_trips", "SELECT", ["id", "couple_id", "created_by", "source_entry_id", "created_at"]),
  C("notifications.source_activity.photos", "couple_photos", "SELECT", ["id", "couple_id", "created_by", "visibility", "created_at"]),
  C("notifications.source_activity.finance", "couple_finance_expenses", "SELECT", ["id", "couple_id", "created_by", "created_at"]),
  C("notifications.source_event_exceptions", "calendar_event_exceptions", "SELECT", ["event_id", "occurrence_start"]),
  C("notifications.persist_candidates", "user_notifications", "INSERT", ["owner_user_id", "dedupe_key", "kind", "title", "body", "calendar_event_id", "entry_id", "target_date"]),
  C("notifications.list", "user_notifications", "SELECT", ["id", "kind", "title", "body", "calendar_event_id", "entry_id", "target_date", "created_at", "read_at"]),
  C("notifications.list.event_reference", "calendar_events", "SELECT", ["id"]),
  C("notifications.list.entry_reference", "couple_entries", "SELECT", ["id"]),
  C("notifications.unread_count", "user_notifications", "SELECT", ["read_at", "calendar_event_id", "entry_id"]),
  C("notifications.unread.event_reference", "calendar_events", "SELECT", ["id"]),
  C("notifications.unread.entry_reference", "couple_entries", "SELECT", ["id"]),
  C("notifications.settings_upsert.insert", "user_notification_settings", "INSERT", ["user_id", "events_enabled", "birthdays_enabled", "anniversaries_enabled", "travel_enabled", "tasks_enabled", "time_zone", "quiet_hours_start", "quiet_hours_end", "updated_at"]),
  C("notifications.settings_upsert.update", "user_notification_settings", "UPDATE", ["events_enabled", "birthdays_enabled", "anniversaries_enabled", "travel_enabled", "tasks_enabled", "time_zone", "quiet_hours_start", "quiet_hours_end", "updated_at"]),
  C("notifications.settings_upsert.returning", "user_notification_settings", "SELECT", ["user_id", "events_enabled", "birthdays_enabled", "anniversaries_enabled", "travel_enabled", "tasks_enabled", "time_zone", "quiet_hours_start", "quiet_hours_end"]),
  C("notifications.mark_read_all", "user_notifications", "UPDATE", ["read_at"]),
  C("notifications.mark_read_all.filter", "user_notifications", "SELECT", ["read_at"]),
  C("notifications.mark_read", "user_notifications", "UPDATE", ["read_at"]),
  C("notifications.mark_read.filter_returning", "user_notifications", "SELECT", ["id", "read_at"]),
];

const POLICY_EXPECTATIONS = [
  { table: "couple_photos", commands: ["SELECT", "INSERT", "UPDATE", "DELETE"], user: true, couple: true, fields: ["visibility", "owner_user_id"] },
  { table: "couple_photo_uploads", commands: ["SELECT", "INSERT", "UPDATE", "DELETE"], user: true, couple: true },
  { table: "couple_albums", commands: ["SELECT", "INSERT", "UPDATE", "DELETE"], user: true, couple: true, fields: ["visibility", "owner_user_id"] },
  { table: "couple_album_photos", commands: ["SELECT", "INSERT", "UPDATE", "DELETE"], user: true, couple: true },
  { table: "couple_photo_calendar_links", commands: ["SELECT", "INSERT", "UPDATE", "DELETE"], user: true, couple: true },
  { table: "object_storage_deletions", commands: ["INSERT"], user: true, couple: true },
  { table: "couples", commands: ["SELECT"], couple: true },
  { table: "couple_members", commands: ["SELECT"], user: true },
  { table: "profiles", commands: ["SELECT"], user: true, couple: true },
  { table: "relationship_dates", commands: ["SELECT"], user: true, couple: true },
  { table: "couple_children", commands: ["SELECT"], user: true, couple: true },
  { table: "calendar_events", commands: ["SELECT"], user: true, couple: true },
  { table: "calendar_event_exceptions", commands: ["SELECT"], user: true, couple: true },
  { table: "couple_entries", commands: ["SELECT"], user: true, couple: true },
  { table: "couple_trips", commands: ["SELECT"], user: true, couple: true },
  { table: "couple_finance_expenses", commands: ["SELECT"], user: true, couple: true },
  { table: "wishlist_items", commands: ["SELECT"], user: true, couple: true, ownerField: "owner_user_id" },
  { table: "user_preferences", commands: ["SELECT"], user: true, couple: true, ownerField: "user_id" },
  { table: "user_notification_settings", commands: ["SELECT", "INSERT", "UPDATE"], user: true },
  { table: "user_notifications", commands: ["SELECT", "INSERT", "UPDATE"], user: true },
];

const TRIGGER_TABLES = ["couple_photos", "couple_photo_uploads", "couple_album_photos", "couple_photo_calendar_links", "couple_albums", "couples", "couple_trips"];
const EXPECTED_TRIGGERS = [
  ["couple_photos", "two_validate_photo_visibility", "two_validate_photo_visibility"],
  ["couple_photos", "two_sync_photo_album_from_legacy", "two_sync_photo_album_from_legacy"],
  ["couple_photo_uploads", "two_validate_photo_upload_scope", "two_validate_photo_upload_scope"],
  ["couple_album_photos", "two_validate_album_photo_link", "two_validate_album_photo_link"],
  ["couple_album_photos", "two_sync_legacy_photo_album", "two_sync_legacy_photo_album"],
  ["couple_albums", "two_validate_photo_album_cover", "two_validate_photo_album_cover"],
  ["couples", "two_validate_shared_photo_cover", "two_validate_shared_photo_cover"],
  ["couple_trips", "two_validate_shared_trip_cover", "two_validate_shared_trip_cover"],
];
const EXPECTED_FUNCTION_DEPENDENCIES = {
  two_validate_photo_visibility: ["couple_album_photos", "couple_albums", "couples", "couple_trips"],
  two_validate_album_photo_link: ["couple_photos", "couple_albums"],
  two_validate_photo_upload_scope: ["couple_albums"],
  two_sync_legacy_photo_album: ["couple_photos"],
  two_sync_photo_album_from_legacy: ["couple_album_photos"],
  two_validate_photo_album_cover: ["couple_photos", "couple_album_photos"],
  two_validate_shared_photo_cover: ["couple_photos"],
  two_validate_shared_trip_cover: ["couple_photos"],
};

function safeLine(label, value) { process.stdout.write(`${label}: ${value}\n`); }
function host(value) {
  if (typeof value !== "string" || !value || value !== value.trim() || /[\s/\\\0]/u.test(value)) throw new Error("database host format rejected");
  return value;
}
function database(value) {
  if (typeof value !== "string" || !value || value !== value.trim() || /[\s/\\\0]/u.test(value)) throw new Error("database name format rejected");
  return value;
}
function port(value, label) {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || !/^[1-9]\d{0,4}$/u.test(text) || Number(text) > 65535) throw new Error(`${label} format rejected`);
  return Number(text);
}
function parseTargets(raw, label, emptyAllowed = false) {
  if (typeof raw !== "string" || !raw) throw new Error(`${label} missing`);
  let list;
  try { list = JSON.parse(raw); } catch { throw new Error(`${label} format rejected`); }
  if (!Array.isArray(list) || (!emptyAllowed && list.length === 0)) throw new Error(`${label} format rejected`);
  return list.map((item) => {
    if (!item || typeof item !== "object") throw new Error(`${label} target rejected`);
    return { host: host(item.host), port: port(item.port, label), database: database(item.database) };
  });
}
function sameTarget(a, b) { return a.host === b.host && a.port === b.port && a.database === b.database; }
function assertProductionReadOnlyTarget(env) {
  if (env.NODE_ENV !== "production" || env.ALLOW_PRODUCTION_READONLY_PREFLIGHT !== "1") throw new Error("production read-only guard rejected environment");
  let app;
  try { app = new URL(env.APP_URL); } catch { throw new Error("production APP_URL rejected"); }
  if (app.protocol !== "https:" || app.username || app.password || app.pathname !== "/" || app.search || app.hash || !["only-two.ru", "www.only-two.ru"].includes(app.hostname.toLowerCase())) throw new Error("production APP_URL rejected");
  const actual = { host: host(env.DB_HOST), port: port(env.DB_PORT, "DB_PORT"), database: database(env.DB_NAME) };
  if (actual.database !== "default_db") throw new Error("database name is not default_db");
  const approved = { host: host(env.PRODUCTION_OPERATION_DB_HOST), port: port(env.PRODUCTION_OPERATION_DB_PORT, "PRODUCTION_OPERATION_DB_PORT"), database: database(env.PRODUCTION_OPERATION_DB_NAME) };
  if (!sameTarget(actual, approved)) throw new Error("operator target does not exactly match active target");
  const production = parseTargets(env.PRODUCTION_DB_TARGETS, "PRODUCTION_DB_TARGETS");
  if (!production.some((candidate) => sameTarget(candidate, actual))) throw new Error("active target is not in PRODUCTION_DB_TARGETS");
  const nonproduction = env.NONPRODUCTION_DB_ALLOWLIST === undefined ? [] : parseTargets(env.NONPRODUCTION_DB_ALLOWLIST, "NONPRODUCTION_DB_ALLOWLIST", true);
  if (nonproduction.some((candidate) => sameTarget(candidate, actual) || production.some((approvedProduction) => sameTarget(candidate, approvedProduction)))) throw new Error("production and non-production targets overlap");
  return actual;
}

/** Local integration-only mode for exercising the same read-only catalog checks without production access. */
export function assertLocalReadOnlyTarget(env) {
  if (env.TWO_LOCAL_READONLY_DIAGNOSTIC !== "1" || env.TWO_LOCAL_DIAGNOSTIC_CONFIRM !== LOCAL_DIAGNOSTIC_CONFIRMATION ||
      env.TWO_DEPLOYMENT_ENV !== "local-integration" || env.TWO_LOCAL_INTEGRATION_EXECUTION !== "container" ||
      env.TWO_LOCAL_INTEGRATION_CONFIRM !== LOCAL_DIAGNOSTIC_CONFIRMATION || env.NODE_ENV !== "test" ||
      env.APP_URL !== "https://two.test:13443" || env.DATABASE_URL ||
      env.DB_HOST !== LOCAL_DIAGNOSTIC_TARGET.host || String(env.DB_PORT) !== String(LOCAL_DIAGNOSTIC_TARGET.port) ||
      env.DB_NAME !== LOCAL_DIAGNOSTIC_TARGET.database || env.DB_USER !== "two_test_runtime" ||
      env.DB_SSL_MODE !== "verify-full" || env.TWO_LOCAL_PG_CA_FILE !== "/run/postgres-public-ca/ca.crt" ||
      !env.DB_PASSWORD) {
    throw new Error("local read-only diagnostic guard rejected environment");
  }
  const allowed = parseTargets(env.TWO_TEST_DB_ALLOWLIST, "TWO_TEST_DB_ALLOWLIST");
  if (!allowed.some((candidate) => sameTarget(candidate, LOCAL_DIAGNOSTIC_TARGET))) {
    throw new Error("local read-only diagnostic target is not in the fixed test allowlist");
  }
  const production = parseTargets(env.PRODUCTION_DB_TARGETS, "PRODUCTION_DB_TARGETS");
  if (production.some((candidate) => sameTarget(candidate, LOCAL_DIAGNOSTIC_TARGET))) {
    throw new Error("local read-only diagnostic target overlaps the production denylist");
  }
  for (const name of ["ALLOW_PRODUCTION_READONLY_PREFLIGHT", "ALLOW_PRODUCTION_MIGRATIONS", "ALLOW_PRODUCTION_MIGRATION_ONCE"]) {
    if (env[name]) throw new Error("production operation flag is forbidden in local diagnostic mode");
  }
  return { ...LOCAL_DIAGNOSTIC_TARGET, caPath: env.TWO_LOCAL_PG_CA_FILE };
}

export function permissionResult(requirement, relation) {
  if (!relation) return { ok: false, missing: "relation" };
  if (requirement.operation === "FUNCTION") return { ok: relation.execute === true, missing: relation.execute === true ? "" : "EXECUTE" };
  if (requirement.operation === "LOCK") {
    const selectOk = relation.select || requirement.columns.every((name) => relation.columns[name]?.select === true);
    const updateOk = relation.update || Object.values(relation.columns).some((column) => column.update === true);
    return { ok: selectOk && updateOk, missing: [!selectOk ? "SELECT" : "", !updateOk ? "UPDATE(for row lock)" : ""].filter(Boolean).join(",") };
  }
  const tableGrant = relation[requirement.operation.toLowerCase()] === true;
  const columnGrant = requirement.columns.length > 0 && requirement.columns.every((name) => relation.columns[name]?.[requirement.operation.toLowerCase()] === true);
  return { ok: tableGrant || columnGrant, missing: tableGrant || columnGrant ? "" : requirement.columns.length ? requirement.columns.filter((name) => relation.columns[name]?.[requirement.operation.toLowerCase()] !== true).join(",") : requirement.operation };
}

export function policyMatches(policy, expected, command, runtimeRole) {
  if (!policy.roles.some((role) => role.toLowerCase() === "public" || role === runtimeRole)) return false;
  if (policy.cmd !== "ALL" && policy.cmd !== command) return false;
  const expression = `${command === "INSERT" ? "" : policy.qual ?? ""} ${command === "DELETE" || command === "SELECT" ? "" : policy.with_check ?? ""}`.toLowerCase();
  if (expected.user && !expression.includes("app.user_id")) return false;
  if (expected.couple && !expression.includes("app.couple_id")) return false;
  if ((expected.fields ?? []).some((field) => !expression.includes(field.toLowerCase()))) return false;
  return true;
}

export function unsafePermissivePolicies(policies, expected, command, runtimeRole) {
  const applicable = policies.filter((policy) =>
    policy.permissive !== "RESTRICTIVE" &&
    policy.roles.some((role) => role.toLowerCase() === "public" || role === runtimeRole) &&
    (policy.cmd === "ALL" || policy.cmd === command));
  const restrictiveGuard = policies.some((policy) =>
    policy.permissive === "RESTRICTIVE" && policyMatches(policy, expected, command, runtimeRole));
  return restrictiveGuard ? [] : applicable.filter((policy) =>
    !policyMatches(policy, expected, command, runtimeRole) && !ownerOnlySelectPolicy(policy, expected, command));
}

function ownerOnlySelectPolicy(policy, expected, command) {
  if (command !== "SELECT" || !expected.ownerField || (policy.cmd !== "ALL" && policy.cmd !== "SELECT")) return false;
  const expression = String(policy.qual ?? "").toLowerCase()
    .replace(/::text\b/gu, "")
    .replace(/[()]/gu, " ")
    .replace(/\s+/gu, " ");
  return !/\bor\b/u.test(expression) &&
    new RegExp(`\\b${expected.ownerField}\\s*=\\s*nullif\\s+current_setting\\s+'app\\.user_id'`, "u").test(expression);
}

function relationReferences(source, fallbackSchema = "public") {
  const names = new Set(TABLES);
  const refs = new Set();
  const re = /\b(?:FROM|JOIN|UPDATE|INTO|DELETE\s+FROM)\s+(?:"?([a-z_][a-z0-9_$]*)"?\s*\.\s*)?"?([a-z_][a-z0-9_$]*)"?/giu;
  for (const match of source.matchAll(re)) {
    const schema = match[1] || fallbackSchema;
    const name = match[2];
    if (names.has(name)) refs.add(`${schema}.${name}`);
  }
  return [...refs].sort();
}

function diagnosticCode(error) {
  const seen = new Set();
  const queue = [error];
  while (queue.length && seen.size < 12) {
    const item = queue.shift();
    if (!item || (typeof item !== "object" && typeof item !== "function") || seen.has(item)) continue;
    seen.add(item);
    const code = item.code ?? item.sqlState ?? item.sqlstate;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/u.test(code)) return code;
    if (item.cause) queue.push(item.cause);
    if (Array.isArray(item.errors)) queue.push(...item.errors);
  }
  return "unclassified";
}

async function main() {
  const requestId = randomUUID();
  const localMode = process.env.TWO_LOCAL_READONLY_DIAGNOSTIC === "1";
  let target;
  try { target = localMode ? assertLocalReadOnlyTarget(process.env) : assertProductionReadOnlyTarget(process.env); }
  catch (error) {
    const message = error instanceof Error && /^[a-z0-9_ .()-]{1,120}$/u.test(error.message) ? error.message : "guard rejected target";
    safeLine(localMode ? "Local target guard" : "Production target guard", `REJECTED (${message})`);
    process.exitCode = 2;
    return;
  }
  safeLine(localMode ? "Local target guard" : "Production target guard", `ACCEPTED; database=${target.database}; host and connection details suppressed`);
  if (!process.env.DB_USER || !process.env.DB_PASSWORD) {
    safeLine("Configuration", "FAIL runtime credentials are unavailable"); process.exitCode = 2; return;
  }

  let ca;
  const caPath = target.caPath ?? path.join(process.cwd(), "certs", "root.crt");
  try { ca = readFileSync(caPath, "utf8"); }
  catch { safeLine("TLS CA", `FAIL ${localMode ? "local PostgreSQL CA" : "certs/root.crt"} is not readable`); process.exitCode = 2; return; }

  const pool = new Pool({
    host: target.host, port: target.port, database: target.database,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    ssl: { ca, rejectUnauthorized: true, servername: target.host },
    max: 1, connectionTimeoutMillis: 10000, application_name: "two-photo-permissions-readonly",
  });
  let client;
  let transactionOpen = false;
  let destroyClient = false;
  let failed = false;
  let stage = "connect";
  const fail = (label, detail) => { failed = true; safeLine(`FAIL ${label}`, detail); };
  const run = async (label, sql, values = []) => {
    stage = label;
    return client.query(sql, values);
  };
  try {
    client = await pool.connect();
    stage = "begin_read_only";
    await client.query("BEGIN READ ONLY");
    transactionOpen = true;
    await client.query("SET LOCAL statement_timeout = '5000ms'");
    await client.query("SET LOCAL lock_timeout = '2000ms'");

    const identity = await run("target_identity", "SELECT current_database() AS database, current_user AS role, current_setting('search_path') AS search_path");
    const current = identity.rows[0];
    if (current?.database !== target.database) throw new Error("connected database identity mismatch");
    safeLine("Connection", `PASS database=${target.database} role=${current.role}; SQL statement timeout=5000ms`);
    const searchPath = String(current.search_path ?? "");
    if (!/(^|,\s*)public(\s*,|$)/u.test(searchPath.replaceAll('"', ""))) fail("application search_path", "public schema is not present; unqualified application SQL may resolve differently");
    else safeLine("Application schema", "PASS public is present in effective search_path");

    safeLine("API RLS context", "request session token -> verified users.user_id -> couple_members.couple_id; app.user_id/app.couple_id are set transaction-locally before API SQL");
    const roleResult = await run("runtime_role", "SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user");
    const role = roleResult.rows[0];
    if (!role || role.rolsuper || role.rolbypassrls) fail("runtime role", "SUPERUSER or BYPASSRLS is enabled or role metadata is unavailable");
    else safeLine("Runtime role", `PASS superuser=${role.rolsuper} bypassrls=${role.rolbypassrls}`);

    const grantsResult = await run("object_privileges", `SELECT c.relname AS table_name, c.relkind,
        pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS force_rls,
        has_table_privilege(current_user,c.oid,'SELECT') AS table_select,
        has_table_privilege(current_user,c.oid,'INSERT') AS table_insert,
        has_table_privilege(current_user,c.oid,'UPDATE') AS table_update,
        has_table_privilege(current_user,c.oid,'DELETE') AS table_delete,
        a.attname AS column_name,
        CASE WHEN a.attname IS NULL THEN false ELSE has_column_privilege(current_user,c.oid,a.attnum,'SELECT') END AS column_select,
        CASE WHEN a.attname IS NULL THEN false ELSE has_column_privilege(current_user,c.oid,a.attnum,'INSERT') END AS column_insert,
        CASE WHEN a.attname IS NULL THEN false ELSE has_column_privilege(current_user,c.oid,a.attnum,'UPDATE') END AS column_update
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      LEFT JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
      WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND c.relkind IN ('r','p','v','m')
      ORDER BY c.relname,a.attnum`, [TABLES]);
    const relations = new Map();
    for (const row of grantsResult.rows) {
      let relation = relations.get(row.table_name);
      if (!relation) {
        relation = { owner: row.owner, rls: row.rls_enabled, force: row.force_rls, select: row.table_select, insert: row.table_insert, update: row.table_update, delete: row.table_delete, columns: {} };
        relations.set(row.table_name, relation);
      }
      if (row.column_name) relation.columns[row.column_name] = { select: row.column_select, insert: row.column_insert, update: row.column_update };
    }
    for (const requirement of REQUIREMENTS) {
      if (requirement.operation === "FUNCTION") continue;
      const result = permissionResult(requirement, relations.get(requirement.table));
      if (!result.ok) fail(`query=${requirement.query}`, `object=public.${requirement.table} operation=${requirement.operation} missing=${result.missing || requirement.operation}`);
      else safeLine(`PASS query=${requirement.query}`, `object=public.${requirement.table} operation=${requirement.operation}`);
    }

    const schemaUsage = await run("application_schema_usage", `SELECT n.nspname,
        has_schema_privilege(current_user,n.oid,'USAGE') AS can_use
      FROM pg_namespace n WHERE n.nspname='public'`);
    if (schemaUsage.rows[0]?.can_use !== true) fail("query=application.public_schema", "object=public operation=USAGE");
    else safeLine("PASS query=application.public_schema", "object=public operation=USAGE");

    const sequencePrivileges = await run("required_sequence_privileges", `SELECT tn.nspname AS table_schema,c.relname AS table_name,
        a.attname AS column_name,sn.nspname AS sequence_schema,s.relname AS sequence_name,
        has_sequence_privilege(current_user,s.oid,'USAGE') AS can_use,
        has_sequence_privilege(current_user,s.oid,'UPDATE') AS can_update
      FROM pg_attrdef ad
      JOIN pg_class c ON c.oid=ad.adrelid
      JOIN pg_namespace tn ON tn.oid=c.relnamespace
      JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=ad.adnum
      JOIN pg_depend d ON d.classid='pg_attrdef'::regclass AND d.objid=ad.oid
        AND d.refclassid='pg_class'::regclass AND d.deptype IN ('n','a')
      JOIN pg_class s ON s.oid=d.refobjid AND s.relkind='S'
      JOIN pg_namespace sn ON sn.oid=s.relnamespace
      WHERE tn.nspname='public' AND c.relname=ANY($1::text[])
      ORDER BY c.relname,a.attname,sn.nspname,s.relname`, [
      [...new Set(REQUIREMENTS.filter((item) => item.operation === "INSERT").map((item) => item.table))],
    ]);
    if (!sequencePrivileges.rows.length) safeLine("PASS sequence privileges", "no sequence-backed defaults are used by checked INSERT paths");
    for (const sequence of sequencePrivileges.rows) {
      if (sequence.can_use !== true && sequence.can_update !== true) {
        fail(`query=insert_default.${sequence.table_name}.${sequence.column_name}`, `object=${sequence.sequence_schema}.${sequence.sequence_name} operation=USAGE or UPDATE`);
      } else {
        safeLine(`PASS query=insert_default.${sequence.table_name}.${sequence.column_name}`, `object=${sequence.sequence_schema}.${sequence.sequence_name} operation=USAGE/UPDATE`);
      }
    }

    const advisory = await run("advisory_lock_execute", `SELECT has_function_privilege(current_user, 'pg_catalog.pg_advisory_xact_lock(bigint)', 'EXECUTE') AS can_execute`);
    if (advisory.rows[0]?.can_execute !== true) fail("query=photo.persist.advisory_transaction_lock", "object=pg_catalog.pg_advisory_xact_lock(integer) operation=EXECUTE");
    else safeLine("PASS query=photo.persist.advisory_transaction_lock", "object=pg_catalog.pg_advisory_xact_lock(integer) operation=EXECUTE");
    const hashtext = await run("advisory_hashtext_execute", `SELECT has_function_privilege(current_user, 'pg_catalog.hashtext(text)', 'EXECUTE') AS can_execute`);
    if (hashtext.rows[0]?.can_execute !== true) fail("query=photo.persist.advisory_transaction_lock", "object=pg_catalog.hashtext(text) operation=EXECUTE");
    else safeLine("PASS query=photo.persist.advisory_transaction_lock", "object=pg_catalog.hashtext(text) operation=EXECUTE");
    const digest = await run("rate_limit_digest_execute", `SELECT n.nspname, p.oid,
        has_function_privilege(current_user,p.oid,'EXECUTE') AS can_execute,
        has_schema_privilege(current_user,n.oid,'USAGE') AS schema_usage
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE p.proname='digest' AND pg_get_function_identity_arguments(p.oid)='text, text'`);
    if (!digest.rows.some((row) => row.schema_usage === true && row.can_execute === true)) {
      const usableFunction = digest.rows.find((row) => row.can_execute === true);
      if (usableFunction && usableFunction.schema_usage !== true) fail("query=rate_limit.atomic_hit", `object=${usableFunction.nspname} operation=USAGE`);
      else fail("query=rate_limit.atomic_hit", "object=digest(text,text) operation=EXECUTE or function is missing");
    } else safeLine("PASS query=rate_limit.atomic_hit", `object=${digest.rows.filter((row) => row.schema_usage && row.can_execute).map((row) => `${row.nspname}.digest(text,text)`).join(",")}; operation=USAGE+EXECUTE`);

    const policiesResult = await run("rls_policies", `SELECT tablename, policyname, permissive, roles::text[] AS roles, cmd, qual, with_check
      FROM pg_policies WHERE schemaname='public' AND tablename=ANY($1::text[]) ORDER BY tablename,policyname`, [POLICY_EXPECTATIONS.map((item) => item.table)]);
    const policies = policiesResult.rows;
    for (const expected of POLICY_EXPECTATIONS) {
      const relation = relations.get(expected.table);
      if (!relation) { fail(`RLS ${expected.table}`, "table missing from public schema"); continue; }
      if (!relation.rls || !relation.force) fail(`RLS ${expected.table}`, `ENABLE=${relation.rls} FORCE=${relation.force}`);
      for (const command of expected.commands) {
        const matching = policies.filter((policy) => policy.tablename === expected.table && policyMatches(policy, expected, command, current.role));
        if (!matching.length) fail(`RLS ${expected.table} ${command}`, `no applicable policy proves expected app.user_id/app.couple_id scope`);
        const applicablePolicies = policies.filter((policy) => policy.tablename === expected.table);
        const unscoped = unsafePermissivePolicies(applicablePolicies, expected, command, current.role);
        if (unscoped.length) fail(`RLS ${expected.table} ${command}`, `an applicable permissive policy lacks the required API context; count=${unscoped.length}`);
      }
      const count = expected.commands.filter((command) => policies.some((policy) => policy.tablename === expected.table && policyMatches(policy, expected, command, current.role))).length;
      if (relation.rls && relation.force && count === expected.commands.length) safeLine(`PASS RLS ${expected.table}`, `ENABLE/FORCE; scoped commands=${count}`);
    }

    const triggersResult = await run("photo_triggers", `SELECT p.oid,n.nspname AS table_schema,c.relname AS table_name,t.tgname AS trigger_name,
        t.tgenabled AS enabled, pn.nspname AS function_schema,p.proname AS function_name,
        pg_get_userbyid(p.proowner) AS function_owner,p.prosecdef AS security_definer,p.proconfig,
        pg_get_function_identity_arguments(p.oid) AS arguments, p.prosrc AS source,
        has_function_privilege(current_user,p.oid,'EXECUTE') AS runtime_execute
      FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace pn ON pn.oid=p.pronamespace
      WHERE NOT t.tgisinternal AND n.nspname='public' AND c.relname=ANY($1::text[])
      ORDER BY c.relname,t.tgname`, [TRIGGER_TABLES]);
    const triggers = triggersResult.rows;
    const functions = new Map();
    for (const [table, triggerName, functionName] of EXPECTED_TRIGGERS) {
      const row = triggers.find((item) => item.table_name === table && item.trigger_name === triggerName && item.function_name === functionName);
      if (!row) { fail(`trigger public.${table}.${triggerName}`, "required trigger/function is missing"); continue; }
      if (!["O", "A"].includes(row.enabled)) fail(`trigger public.${table}.${triggerName}`, `trigger disabled or not enabled for ordinary writes (state=${row.enabled})`);
      if (row.table_schema !== "public" || row.function_schema !== "public") fail(`trigger public.${table}.${triggerName}`, `unexpected schema table=${row.table_schema} function=${row.function_schema}`);
      if (row.security_definer) fail(`function public.${functionName}`, "unexpected SECURITY DEFINER; review privilege/RLS execution context");
      functions.set(functionName, row);
      safeLine(`PASS trigger public.${table}.${triggerName}`, `enabled=${row.enabled} function=public.${functionName} security_definer=${row.security_definer} runtime_EXECUTE=${row.runtime_execute} (EXECUTE is checked at CREATE TRIGGER, not each firing)`);
    }

    for (const row of triggers) {
      if (functions.has(row.function_name)) continue;
      if (!["O", "A"].includes(row.enabled)) fail(`trigger public.${row.table_name}.${row.trigger_name}`, `trigger disabled or not enabled for ordinary writes (state=${row.enabled})`);
      if (row.table_schema !== "public" || row.function_schema !== "public") fail(`trigger public.${row.table_name}.${row.trigger_name}`, `unexpected schema table=${row.table_schema} function=${row.function_schema}`);
      if (row.security_definer) fail(`function ${row.function_schema}.${row.function_name}`, "unexpected SECURITY DEFINER; review privilege/RLS execution context");
      functions.set(row.function_name, row);
      safeLine(`PASS discovered trigger public.${row.table_name}.${row.trigger_name}`, `function=${row.function_schema}.${row.function_name} enabled=${row.enabled} security_definer=${row.security_definer}`);
    }

    const functionOids = [...functions.values()].map((item) => item.oid);
    if (functionOids.length) {
      const dependencies = await run("trigger_function_catalog_dependencies", `SELECT p.proname AS function_name,rn.nspname AS dependency_schema,rc.relname AS dependency_name
        FROM pg_proc p JOIN pg_depend d ON d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.refclassid='pg_class'::regclass
        JOIN pg_class rc ON rc.oid=d.refobjid JOIN pg_namespace rn ON rn.oid=rc.relnamespace
        WHERE p.oid=ANY($1::oid[]) ORDER BY p.proname,rn.nspname,rc.relname`, [functionOids]);
      const catalogDeps = new Map();
      for (const row of dependencies.rows) {
        const values = catalogDeps.get(row.function_name) ?? new Set();
        values.add(`${row.dependency_schema}.${row.dependency_name}`); catalogDeps.set(row.function_name, values);
      }
      for (const [name, functionRow] of functions) {
        const sourceDeps = relationReferences(functionRow.source, functionRow.function_schema);
        const expected = EXPECTED_FUNCTION_DEPENDENCIES[name] ?? [];
        const missing = expected.filter((table) => !sourceDeps.includes(`public.${table}`));
        if (missing.length) fail(`function public.${name} dependencies`, `body does not expose expected relation references: ${missing.map((table) => `public.${table}`).join(",")}`);
        const schemas = [...new Set([...sourceDeps, ...(catalogDeps.get(name) ?? [])].map((item) => item.split(".")[0]))].sort();
        if (schemas.some((schema) => schema !== "public" && schema !== "pg_catalog")) fail(`function public.${name} schema dependency`, `unexpected dependency schema=${schemas.filter((schema) => schema !== "public" && schema !== "pg_catalog").join(",")}`);
        const configuredPath = Array.isArray(functionRow.proconfig) ? functionRow.proconfig.find((value) => value.startsWith("search_path=")) : null;
        safeLine(`Function dependencies public.${name}`, `body=${sourceDeps.join(",") || "none"}; catalog=${[...(catalogDeps.get(name) ?? [])].sort().join(",") || "not tracked by PostgreSQL"}; function_search_path=${configuredPath ? "fixed" : "inherits caller"}; schemas=${schemas.join(",") || "public"}`);
      }
    }

    const ledger = await run("schema_migrations_select_precheck", `SELECT c.oid,
        has_schema_privilege(current_user,n.oid,'USAGE') AS schema_usage,
        has_table_privilege(current_user,c.oid,'SELECT') AS table_select,
        EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='version' AND a.attnum>0 AND NOT a.attisdropped) AS version_exists,
        EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='version' AND a.attnum>0 AND NOT a.attisdropped
          AND has_column_privilege(current_user,c.oid,a.attnum,'SELECT')) AS version_select
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname='schema_migrations' AND c.relkind IN ('r','p')`);
    if (!ledger.rows.length) {
      fail("schema_migrations", "table missing");
    } else if (ledger.rows[0].version_exists !== true) {
      fail("schema_migrations", "required version column is missing");
    } else if (ledger.rows[0].schema_usage !== true || (ledger.rows[0].table_select !== true && ledger.rows[0].version_select !== true)) {
      safeLine("SKIP schema_migrations", "schema USAGE or SELECT on table/version is not granted; remaining checks continue");
    } else {
      const versions = await run("schema_migrations_read", "SELECT version FROM public.schema_migrations ORDER BY version");
      safeLine("schema_migrations versions", versions.rows.map((row) => String(row.version)).join(",") || "empty");
    }

    await run("rollback_read_only", "ROLLBACK");
    transactionOpen = false;
    safeLine("Read-only transaction", "PASS; rolled back");
    safeLine("Overall", failed ? `FAIL; requestId=${requestId}` : `PASS; requestId=${requestId}`);
    if (failed) process.exitCode = 1;
  } catch (error) {
    if (transactionOpen && client) {
      try { await client.query("ROLLBACK"); transactionOpen = false; }
      catch { destroyClient = true; safeLine("ROLLBACK", "FAIL; connection will be destroyed"); }
    }
    safeLine(`FAIL stage=${stage}`, `SQLSTATE=${diagnosticCode(error)}; requestId=${requestId}; details suppressed`);
    process.exitCode = 1;
  } finally {
    if (transactionOpen) destroyClient = true;
    client?.release(destroyClient);
    await pool.end();
  }
}

const launchedDirectly = !process.argv[1] || process.argv[1] === "-" || import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (launchedDirectly) await main();
