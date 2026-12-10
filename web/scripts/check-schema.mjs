import dotenv from "dotenv";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import { assertNonProductionDbTarget } from "./db-target-guard.mjs";

dotenv.config({ path: ".env.local" });
const target = assertNonProductionDbTarget(process.env, "check");
for (const name of ["DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD"]) {
  if (!process.env[name]) throw new Error(`${name} is not configured`);
}
const pool = new Pool({
  host: target.host, port: target.port,
  database: target.database, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
  ssl: { ca: await readFile(path.join(process.cwd(), "certs", "root.crt"), "utf8"), rejectUnauthorized: true }, max: 1,
});
const required = {
  users: ["id", "email", "password_hash", "email_verified_at"],
  profiles: ["user_id", "display_name", "avatar_url", "avatar_key", "birthday", "birthday_visibility", "gender", "city"],
  couples: ["id", "name"],
  couple_members: ["couple_id", "user_id", "role"],
  couple_invites: ["id", "couple_id", "code_hash", "link_token_hash", "created_by", "expires_at", "redeemed_by", "redeemed_at", "created_at"],
  sessions: ["user_id", "token_hash", "expires_at"],
  email_verification_tokens: ["user_id", "token_hash", "expires_at"],
  password_reset_tokens: ["user_id", "token_hash", "expires_at", "used_at"],
  rate_limits: ["key_hash", "window_started_at", "hits"],
  couple_entries: ["id", "couple_id", "kind", "title", "body", "url", "starts_at", "completed_at", "collection_category", "details", "calendar_event_id", "sort_order", "created_by", "created_at", "updated_at"],
  couple_photos: ["id", "couple_id", "entry_id", "album_id", "sort_order", "calendar_event_id", "object_key", "content_type", "byte_size", "caption", "taken_at", "is_favorite", "created_by", "created_at"],
  couple_albums: ["id", "couple_id", "title", "description", "starts_on", "ends_on", "cover_photo_id", "calendar_event_id", "created_by", "created_at", "updated_at"],
  object_storage_deletions: ["object_key", "enqueued_at", "attempts", "next_attempt_at", "last_attempt_at"],
  user_preferences: ["id", "user_id", "category_key", "category_label", "answer", "visibility", "created_at", "updated_at"],
  wishlist_items: ["id", "owner_user_id", "title", "url", "description", "image_key", "price", "currency", "priority", "category", "status", "visibility", "created_at", "updated_at"],
  wishlist_surprises: ["id", "wishlist_item_id", "planner_user_id", "created_at"],
  relationship_dates: ["id", "couple_id", "kind", "title", "event_date", "show_in_calendar", "show_on_home", "sensitive", "created_by"],
  couple_children: ["id", "couple_id", "display_name", "birthday", "show_in_calendar", "created_by"],
  calendar_events: ["id", "owner_user_id", "couple_id", "title", "description", "category", "starts_at", "ends_at", "all_day", "location", "url", "recurrence", "reminders", "time_zone", "visibility", "created_by"],
  calendar_event_exceptions: ["event_id", "occurrence_start", "created_by", "created_at"],
  user_notification_settings: ["user_id", "events_enabled", "birthdays_enabled", "anniversaries_enabled", "travel_enabled", "tasks_enabled", "updated_at"],
  user_notifications: ["id", "owner_user_id", "dedupe_key", "kind", "title", "body", "calendar_event_id", "entry_id", "target_date", "created_at", "read_at"],
};
try {
  const columns = await pool.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`);
  const actual = new Map();
  for (const { table_name, column_name } of columns.rows) {
    if (!actual.has(table_name)) actual.set(table_name, new Set());
    actual.get(table_name).add(column_name);
  }
  const missing = [];
  for (const [table, names] of Object.entries(required)) for (const name of names) if (!actual.get(table)?.has(name)) missing.push(`${table}.${name}`);
  const indexes = await pool.query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'`);
  const inviteLinkIndex = await pool.query(`
    SELECT 1
    FROM pg_index i
    JOIN pg_class tbl ON tbl.oid = i.indrelid
    JOIN pg_attribute a ON a.attrelid = tbl.oid AND a.attname = 'link_token_hash' AND NOT a.attisdropped
    JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
    WHERE ns.nspname = 'public' AND tbl.relname = 'couple_invites'
      AND i.indisunique AND i.indisvalid AND i.indisready AND i.indnatts = 1
      AND i.indkey[0] = a.attnum
      AND (i.indpred IS NULL OR lower(regexp_replace(pg_get_expr(i.indpred, i.indrelid), '[()]', '', 'g')) = 'link_token_hash is not null')
  `);
  if (!inviteLinkIndex.rowCount) missing.push("unique index on couple_invites.link_token_hash");
  const indexDefs = indexes.rows.map(({ indexdef }) => indexdef.toLowerCase());
  const requiredIndexes = [
    [/create unique index.*on public\.users.*lower\(email\)/, "unique case-insensitive users email index"],
    [/create unique index.*on public\.couple_members.*\(user_id\)/, "unique couple membership per user"],
    [/create unique index.*on public\.sessions.*\(token_hash\)/, "unique session token hash"],
    [/create unique index.*on public\.email_verification_tokens.*\(token_hash\)/, "unique verification token hash"],
    [/create unique index.*on public\.password_reset_tokens.*\(token_hash\)/, "unique password reset token hash"],
    [/create unique index.*on public\.couple_invites.*\(code_hash\)/, "unique invite code hash"],
    [/create index.*on public\.couple_entries.*\(couple_id, kind, created_at desc\)/, "couple entries kind and creation index"],
    [/create index.*on public\.couple_entries.*\(couple_id, starts_at\).*where \(kind = 'plan'::text\).*starts_at is not null/i, "couple plan date index"],
    [/create index.*on public\.couple_entries.*\(couple_id, collection_category, sort_order, created_at desc\).*where \(kind = 'collection'::text\)/, "couple collection category and ordering index"],
    [/create index.*on public\.couple_photos.*\(couple_id, created_at desc\)/, "couple photos chronology index"],
    [/create index.*on public\.couple_photos.*\(entry_id\).*where \(entry_id is not null\)/, "couple photos entry index"],
    [/create index.*on public\.couple_photos.*\(calendar_event_id\).*where \(calendar_event_id is not null\)/, "couple photos calendar-event index"],
    [/create unique index.*on public\.couple_photos.*\(object_key\)/, "unique private photo object key"],
    [/create index.*on public\.couple_albums.*\(couple_id, created_at desc\)/, "couple albums chronology index"],
    [/create unique index.*on public\.couple_albums.*\(couple_id, calendar_event_id\).*where \(calendar_event_id is not null\)/, "one couple album per calendar event"],
    [/create index.*on public\.couple_photos.*\(album_id, sort_order, created_at\).*where \(album_id is not null\)/, "couple album photo ordering index"],
    [/create index.*on public\.object_storage_deletions.*\(next_attempt_at, object_key\)/, "object deletion queue retry index"],
    [/create index.*on public\.user_preferences.*\(user_id, category_key, created_at\)/, "user preferences owner index"],
    [/create index.*on public\.wishlist_items.*\(owner_user_id, created_at desc\)/, "wishlist owner chronology index"],
    [/create index.*on public\.relationship_dates.*\(couple_id, event_date\)/, "relationship dates index"],
    [/create unique index.*on public\.relationship_dates.*\(couple_id, kind\).*where .*kind.*custom/, "unique standard relationship date per couple"],
    [/create index.*on public\.calendar_events.*\(couple_id, starts_at\)/, "calendar couple date index"],
    [/create index.*on public\.calendar_event_exceptions.*\(created_by, created_at desc\)/, "calendar occurrence exception index"],
    [/create index.*on public\.user_notifications.*\(owner_user_id, created_at desc\).*where \(read_at is null\)/, "unread user notifications index"],
    [/create index.*on public\.user_notifications.*\(owner_user_id, created_at desc\)/, "user notification history index"],
  ];
  for (const [pattern, label] of requiredIndexes) if (!indexDefs.some((def) => pattern.test(def))) missing.push(label);

  const constraints = await pool.query(`
    SELECT tbl.relname AS table_name, c.contype, c.convalidated, pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c
    JOIN pg_class tbl ON tbl.oid = c.conrelid
    JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
    WHERE ns.nspname = 'public'
  `);
  const constraintDefs = constraints.rows
    .filter(({ convalidated }) => convalidated)
    .map(({ table_name, contype, definition }) => `${table_name}:${contype}:${definition}`.toLowerCase().replace(/\s+/gu, " "));
  const requiredConstraints = [
    [/users:p:primary key \(id\)/, "users primary key"],
    [/profiles:p:primary key \(user_id\)/, "profiles primary key"],
    [/couples:p:primary key \(id\)/, "couples primary key"],
    [/couple_members:p:primary key \(couple_id, user_id\)/, "couple_members primary key"],
    [/couple_members:c:check .*role.*owner.*member/, "couple_members role check"],
    [/couple_members:f:foreign key \(couple_id\) references couples\(id\)/, "couple_members couple foreign key"],
    [/couple_members:f:foreign key \(user_id\) references users\(id\)/, "couple_members user foreign key"],
    [/profiles:f:foreign key \(user_id\) references users\(id\)/, "profiles user foreign key"],
    [/profiles:c:check .*birthday_visibility.*private.*partner/, "profile birthday visibility check"],
    [/couple_invites:p:primary key \(id\)/, "couple_invites primary key"],
    [/couple_invites:f:foreign key \(couple_id\) references couples\(id\)/, "couple_invites couple foreign key"],
    [/sessions:p:primary key \(id\)/, "sessions primary key"],
    [/sessions:f:foreign key \(user_id\) references users\(id\)/, "sessions user foreign key"],
    [/email_verification_tokens:p:primary key \(id\)/, "verification-token primary key"],
    [/email_verification_tokens:f:foreign key \(user_id\) references users\(id\)/, "verification-token user foreign key"],
    [/password_reset_tokens:p:primary key \(id\)/, "password-reset primary key"],
    [/password_reset_tokens:f:foreign key \(user_id\) references users\(id\)/, "password-reset user foreign key"],
    [/rate_limits:p:primary key \(key_hash\)/, "rate_limits primary key"],
    [/rate_limits:c:check \(hits > 0\)/, "rate_limits positive hits check"],
    [/couple_entries:p:primary key \(id\)/, "couple entries primary key"],
    [/couple_entries:f:foreign key \(couple_id\) references couples\(id\)/, "couple entries couple foreign key"],
    [/couple_entries:f:foreign key \(created_by\) references users\(id\)/, "couple entries creator foreign key"],
    [/couple_entries:c:check .*kind.*plan.*collection.*note.*goal.*habit/, "couple entries kind check"],
    [/couple_entries:c:check .*kind.*collection.*collection_category.*recipe.*travel.*shopping.*date_idea.*media.*task.*goal.*custom.*other/, "couple collection category check"],
    [/couple_entries:c:check .*jsonb_typeof\(details\).*object.*pg_column_size\(details\).*12288/, "couple entry structured details are bounded objects"],
    [/couple_entries:c:check .*sort_order.*1000000/, "couple collection sort-order range check"],
    [/couple_entries:f:foreign key \(couple_id, calendar_event_id\) references calendar_events\(couple_id, id\) on delete set null \(calendar_event_id\)/, "couple entry calendar link is pair-scoped"],
    [/calendar_events:u:unique \(couple_id, id\)/, "calendar events pair-scoped unique key"],
    [/couple_photos:p:primary key \(id\)/, "couple photos primary key"],
    [/couple_photos:f:foreign key \(couple_id\) references couples\(id\)/, "couple photos couple foreign key"],
    [/couple_photos:f:foreign key \(entry_id\) references couple_entries\(id\)/, "couple photos event foreign key"],
    [/couple_photos:f:foreign key \(calendar_event_id\) references calendar_events\(id\) on delete set null/, "couple photos calendar-event foreign key"],
    [/couple_photos:f:foreign key \(couple_id, album_id\) references couple_albums\(couple_id, id\) on delete set null \(album_id\)/, "couple photos album scope foreign key"],
    [/couple_photos:u:unique \(couple_id, id\)/, "couple photos pair-scoped unique key"],
    [/couple_albums:p:primary key \(id\)/, "couple albums primary key"],
    [/couple_albums:u:unique \(couple_id, id\)/, "couple albums pair-scoped unique key"],
    [/couple_albums:f:foreign key \(couple_id\) references couples\(id\)/, "couple albums couple foreign key"],
    [/couple_albums:f:foreign key \(couple_id, cover_photo_id\) references couple_photos\(couple_id, id\) on delete set null \(cover_photo_id\)/, "couple albums cover photo scope foreign key"],
    [/couple_albums:f:foreign key \(couple_id, calendar_event_id\) references calendar_events\(couple_id, id\) on delete set null \(calendar_event_id\)/, "trip album event scope foreign key"],
    [/couple_albums:c:check .*ends_on.*starts_on/, "couple album date range check"],
    [/couple_photos:c:check .*content_type.*image\/jpeg.*image\/png.*image\/webp/, "couple photo MIME constraint"],
    [/couple_photos:c:check .*byte_size.*10485760/, "couple photo size constraint"],
    [/object_storage_deletions:p:primary key \(object_key\)/, "object deletion queue primary key"],
    [/object_storage_deletions:c:check .*attempts >= 0/, "object deletion queue nonnegative attempts check"],
    [/object_storage_deletions:c:check .*object_key.*avatars.*couples.*wishlists/, "object deletion queue private-key prefix check"],
    [/wishlist_items:c:check .*image_key.*owner_user_id/, "wishlist image key owner scope"],
    [/calendar_event_exceptions:p:primary key \(event_id, occurrence_start\)/, "calendar exception composite primary key"],
    [/calendar_event_exceptions:f:foreign key \(event_id\) references calendar_events\(id\) on delete cascade/, "calendar exception event foreign key"],
    [/user_notification_settings:p:primary key \(user_id\)/, "notification settings user primary key"],
    [/user_notification_settings:f:foreign key \(user_id\) references users\(id\) on delete cascade/, "notification settings user foreign key"],
    [/user_notifications:p:primary key \(id\)/, "notification primary key"],
    [/user_notifications:f:foreign key \(owner_user_id\) references users\(id\) on delete cascade/, "notification owner foreign key"],
    [/user_notifications:u:unique \(owner_user_id, dedupe_key\)/, "notification idempotency constraint"],
    [/user_notifications:c:check .*calendar_event_id.*entry_id/, "notification target exclusivity check"],
    [/calendar_events:c:check .*owner_user_id.*couple_id/, "calendar event has exactly one scope"],
    [/calendar_events:c:check .*time_zone.*char_length.*100/, "calendar event time-zone format check"],
  ];
  for (const [pattern, label] of requiredConstraints) if (!constraintDefs.some((definition) => pattern.test(definition))) missing.push(label);

  const trigger = await pool.query(`
    SELECT pg_get_triggerdef(t.oid) AS definition, p.proname AS function_name, p.prosrc AS function_body
    FROM pg_trigger t
    JOIN pg_class tbl ON tbl.oid = t.tgrelid
    JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
    JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE ns.nspname = 'public' AND tbl.relname = 'couple_members'
      AND t.tgname = 'couple_members_limit' AND NOT t.tgisinternal
      AND t.tgenabled <> 'D'
      AND (t.tgtype & 1) = 1 AND (t.tgtype & 2) = 2
      AND (t.tgtype & 4) = 4 AND (t.tgtype & 16) = 16
  `);
  const validTrigger = trigger.rows.some(({ definition, function_name, function_body }) =>
    function_name === "enforce_couple_member_limit" &&
    /before insert or update of couple_id on (?:public\.)?couple_members/i.test(definition) &&
    /for update/i.test(function_body) && /count\s*\(\s*\*\s*\)/i.test(function_body) &&
    /new\.couple_id/i.test(function_body)
  );
  if (!validTrigger) missing.push("BEFORE INSERT OR UPDATE OF couple_id couple_members_limit trigger and capacity-check function");

  const rlsTables = ["profiles", "couples", "couple_members", "couple_invites", "couple_entries", "couple_photos", "couple_albums", "object_storage_deletions", "user_preferences", "wishlist_items", "wishlist_surprises", "relationship_dates", "couple_children", "calendar_events", "calendar_event_exceptions", "user_notification_settings", "user_notifications"];
  const rlsState = await pool.query(`
    SELECT c.relname AS table_name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
  `, [rlsTables]);
  const rlsByTable = new Map(rlsState.rows.map((row) => [row.table_name, row]));
  for (const table of rlsTables) {
    const state = rlsByTable.get(table);
    if (!state?.enabled || !state?.forced) missing.push(`${table} ENABLE/FORCE ROW LEVEL SECURITY`);
  }

  const policyRows = await pool.query(`
    SELECT tablename, policyname, cmd FROM pg_policies
    WHERE schemaname = 'public' AND tablename = ANY($1::text[])
  `, [rlsTables]);
  const requiredPolicies = [
    ["profiles", "two_profiles_select", "SELECT"], ["profiles", "two_profiles_insert", "INSERT"], ["profiles", "two_profiles_update", "UPDATE"], ["profiles", "two_profiles_delete", "DELETE"],
    ["couples", "two_couples_select", "SELECT"], ["couples", "two_couples_insert", "INSERT"], ["couples", "two_couples_update", "UPDATE"], ["couples", "two_couples_delete", "DELETE"],
    ["couple_members", "two_members_select", "SELECT"], ["couple_members", "two_members_insert", "INSERT"], ["couple_members", "two_members_update", "UPDATE"], ["couple_members", "two_members_delete", "DELETE"],
    ["couple_invites", "two_invites_select", "SELECT"], ["couple_invites", "two_invites_insert", "INSERT"], ["couple_invites", "two_invites_update", "UPDATE"], ["couple_invites", "two_invites_delete", "DELETE"],
    ["couple_entries", "two_entries_isolation", "ALL"], ["couple_photos", "two_photos_isolation", "ALL"],
    ["couple_albums", "two_couple_albums_access", "ALL"],
    ["object_storage_deletions", "two_storage_deletions_select", "SELECT"], ["object_storage_deletions", "two_storage_deletions_insert", "INSERT"], ["object_storage_deletions", "two_storage_deletions_update", "UPDATE"], ["object_storage_deletions", "two_storage_deletions_delete", "DELETE"],
    ["user_preferences", "two_preferences_select", "SELECT"], ["user_preferences", "two_preferences_owner_write", "ALL"],
    ["wishlist_items", "two_wishlist_select", "SELECT"], ["wishlist_items", "two_wishlist_owner_write", "ALL"],
    ["wishlist_surprises", "two_wishlist_surprises_planner", "ALL"],
    ["relationship_dates", "two_relationship_dates_isolation", "ALL"],
    ["couple_children", "two_children_isolation", "ALL"],
    ["calendar_events", "two_calendar_events_isolation", "ALL"],
    ["calendar_events", "two_calendar_events_partner_select", "SELECT"],
    ["calendar_event_exceptions", "two_calendar_event_exceptions_access", "ALL"],
    ["user_notification_settings", "two_notification_settings_owner", "ALL"],
    ["user_notifications", "two_user_notifications_owner", "ALL"],
  ];
  const actualPolicies = new Set(policyRows.rows.map(({ tablename, policyname, cmd }) => `${tablename}:${policyname}:${cmd}`));
  for (const [table, policy, command] of requiredPolicies) if (!actualPolicies.has(`${table}:${policy}:${command}`)) missing.push(`${table}.${policy} ${command} RLS policy`);

  const roleSafety = await pool.query(`
    SELECT EXISTS (
      SELECT 1 FROM pg_roles r
      WHERE (r.rolsuper OR r.rolbypassrls)
        AND (r.rolname = current_user OR pg_has_role(current_user, r.oid, 'MEMBER'))
    ) AS can_bypass
  `);
  if (roleSafety.rows[0]?.can_bypass) missing.push("runtime database role can bypass RLS through SUPERUSER/BYPASSRLS");

  const contextTriggers = await pool.query(`
    SELECT tbl.relname AS table_name, t.tgname AS trigger_name, t.tgenabled,
           p.proname AS function_name, pg_get_triggerdef(t.oid) AS definition
    FROM pg_trigger t
    JOIN pg_class tbl ON tbl.oid = t.tgrelid
    JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
    JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE ns.nspname = 'public'
      AND t.tgname = ANY($1::text[])
      AND NOT t.tgisinternal
  `, [["two_created_couple_context", "two_owner_member_context", "two_owner_role_update_context", "two_prevent_member_identity_change"]]);
  const expectedContextTriggers = [
    ["two_created_couple_context", "couples"],
    ["two_owner_member_context", "couple_members"],
    ["two_owner_role_update_context", "couple_members"],
    ["two_prevent_member_identity_change", "couple_members"],
  ];
  for (const [name, table] of expectedContextTriggers) {
    if (!contextTriggers.rows.some((row) => row.trigger_name === name && row.table_name === table && ["O", "A"].includes(row.tgenabled))) {
      missing.push(`enabled RLS context trigger ${name} on ${table}`);
    }
  }
  if (missing.length) {
    console.error("Schema is missing required items:", missing.join(", "));
    process.exitCode = 1;
  } else console.log("Database schema is compatible with the application.");
} finally { await pool.end(); }
