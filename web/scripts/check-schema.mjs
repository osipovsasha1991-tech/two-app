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
  couples: ["id", "name", "cover_photo_id"],
  couple_members: ["couple_id", "user_id", "role"],
  couple_invites: ["id", "couple_id", "code_hash", "link_token_hash", "created_by", "expires_at", "redeemed_by", "redeemed_at", "created_at"],
  sessions: ["user_id", "token_hash", "expires_at"],
  email_verification_tokens: ["user_id", "token_hash", "expires_at"],
  password_reset_tokens: ["user_id", "token_hash", "expires_at", "used_at"],
  rate_limits: ["key_hash", "window_started_at", "hits"],
  couple_entries: ["id", "couple_id", "kind", "title", "body", "url", "starts_at", "completed_at", "collection_category", "details", "calendar_event_id", "sort_order", "shopping_list_id", "task_list_id", "trip_id", "created_by", "created_at", "updated_at"],
  couple_shopping_lists: ["id", "couple_id", "name", "created_by", "created_at", "updated_at"],
  couple_task_lists: ["id", "couple_id", "name", "created_by", "created_at", "updated_at"],
  couple_habit_completions: ["id", "couple_id", "habit_id", "user_id", "completion_date", "created_at"],
  couple_photos: ["id", "couple_id", "entry_id", "album_id", "sort_order", "calendar_event_id", "object_key", "thumbnail_key", "visibility", "owner_user_id", "content_type", "byte_size", "caption", "taken_at", "is_favorite", "created_by", "created_at"],
  couple_albums: ["id", "couple_id", "title", "description", "starts_on", "ends_on", "cover_photo_id", "calendar_event_id", "trip_id", "visibility", "owner_user_id", "created_by", "created_at", "updated_at"],
  couple_album_photos: ["couple_id", "album_id", "photo_id", "sort_order", "created_at"],
  couple_photo_calendar_links: ["couple_id", "photo_id", "calendar_event_id", "occurrence_start", "created_by", "created_at"],
  couple_photo_uploads: ["id", "couple_id", "user_id", "pending_key", "declared_type", "visibility", "album_id", "entry_id", "calendar_event_id", "occurrence_start", "expires_at", "created_at"],
  object_storage_deletions: ["object_key", "enqueued_at", "attempts", "next_attempt_at", "last_attempt_at"],
  user_preferences: ["id", "user_id", "category_key", "category_label", "answer", "visibility", "created_at", "updated_at"],
  wishlist_items: ["id", "owner_user_id", "title", "url", "description", "image_key", "price", "currency", "priority", "category", "status", "visibility", "created_at", "updated_at"],
  wishlist_surprises: ["id", "wishlist_item_id", "planner_user_id", "created_at"],
  relationship_dates: ["id", "couple_id", "kind", "title", "event_date", "show_in_calendar", "show_on_home", "sensitive", "created_by"],
  couple_children: ["reminder_days","id", "couple_id", "display_name", "birthday", "show_in_calendar", "created_by"],
  close_birthdays: ["id", "reminder_days"],
  vehicle_files: ["id","vehicle_id","request_id","kind","file_name","byte_size","created_at","object_key"],
  finance_schedules: ["id","owner_user_id","couple_id","first_member","second_member","revision","plan"],
  vehicles: ["nickname","osago_days","kasko_days","service_days","id", "owner_user_id", "couple_id", "make", "model", "osago", "kasko", "service", "revision", "created_at", "updated_at"],
  calendar_events: ["schedule_id", "id", "owner_user_id", "couple_id", "title", "description", "category", "starts_at", "ends_at", "all_day", "location", "url", "recurrence", "reminders", "time_zone", "visibility", "trip_id", "created_by"],
  couple_trips: ["id", "couple_id", "source_entry_id", "title", "country", "cities", "starts_on", "ends_on", "description", "status", "cover_photo_id", "created_by", "created_at", "updated_at"],
  trip_itinerary_items: ["id", "couple_id", "trip_id", "place_entry_id", "trip_date", "title", "starts_at", "location", "description", "url", "sort_order", "completed", "calendar_event_id", "created_by"],
  trip_bookings: ["id", "couple_id", "trip_id", "booking_type", "title", "starts_at", "ends_at", "address", "reference", "amount", "currency", "url", "comment", "departure", "arrival", "status", "created_by"],
  trip_booking_attachments: ["id", "couple_id", "trip_id", "booking_id", "file_name", "content_type", "byte_size", "object_key", "created_by", "created_at"],
  trip_packing_items: ["id", "couple_id", "trip_id", "category", "title", "quantity", "assignee_id", "ready", "sort_order", "created_by"],
  couple_finance_categories: ["id", "couple_id", "name", "created_by", "created_at"],
  couple_finance_expenses: ["id", "couple_id", "trip_id", "title", "amount", "currency", "category", "paid_on", "paid_by", "split_method", "comment", "created_by"],
  couple_finance_expense_splits: ["id", "couple_id", "expense_id", "user_id", "amount", "share_basis_points", "created_at"],
  couple_finance_settlements: ["id", "couple_id", "from_user_id", "to_user_id", "amount", "currency", "settled_on", "note", "created_by"],
  couple_finance_budgets: ["id", "couple_id", "trip_id", "name", "category", "amount", "currency", "starts_on", "ends_on", "created_by"],
  calendar_event_exceptions: ["event_id", "occurrence_start", "created_by", "override", "created_at"],
  user_notification_settings: ["user_id", "events_enabled", "birthdays_enabled", "anniversaries_enabled", "travel_enabled", "tasks_enabled", "time_zone", "quiet_hours_start", "quiet_hours_end", "updated_at"],
  user_notifications: ["id", "owner_user_id", "dedupe_key", "kind", "title", "body", "calendar_event_id", "entry_id", "target_date", "created_at", "read_at"],
  user_push_subscriptions: ["id", "user_id", "endpoint_hash", "encrypted_subscription", "encryption_iv", "encryption_tag", "created_at", "updated_at"],
  notification_user_queue: ["user_id", "next_run_at", "lease_until", "lease_token", "failures", "updated_at"],
  notification_delivery_outbox: ["id", "user_id", "subscription_id", "delivery_key", "kind", "scheduled_at", "next_attempt_at", "attempts", "lease_until", "lease_token", "delivered_at", "dead_at", "last_status", "created_at", "updated_at"],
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
    [/create index.*on public\.couple_entries.*\(couple_id, shopping_list_id, completed_at, created_at desc\).*where \(kind = 'collection'::text\).*collection_category = 'shopping'::text/, "shopping list entry ordering index"],
    [/create index.*couple_entries_task_list_order_idx.*on public\.couple_entries.*\(couple_id, task_list_id, starts_at, completed_at, created_at desc\).*where \(kind = 'collection'::text\).*collection_category = 'task'::text/, "task list entry ordering index"],
    [/create unique index.*on public\.couple_shopping_lists.*\(couple_id,.*lower/, "case-insensitive couple shopping-list name index"],
    [/create unique index.*on public\.couple_task_lists.*\(couple_id,.*lower/, "case-insensitive couple task-list name index"],
    [/create index.*on public\.couple_habit_completions.*\(couple_id, completion_date desc, habit_id\)/, "habit completion couple and date index"],
    [/create unique index.*on public\.couple_habit_completions.*\(habit_id, user_id, completion_date\)/, "one habit completion per member and day"],
    [/create index.*on public\.couple_photos.*\(couple_id, created_at desc\)/, "couple photos chronology index"],
    [/create index.*on public\.couple_photos.*\(entry_id\).*where \(entry_id is not null\)/, "couple photos entry index"],
    [/create index.*on public\.couple_photos.*\(calendar_event_id\).*where \(calendar_event_id is not null\)/, "couple photos calendar-event index"],
    [/create unique index.*on public\.couple_photos.*\(object_key\)/, "unique private photo object key"],
    [/create index.*on public\.couple_albums.*\(couple_id, created_at desc\)/, "couple albums chronology index"],
    [/create unique index.*on public\.couple_albums.*\(couple_id, calendar_event_id\).*where \(calendar_event_id is not null\)/, "one couple album per calendar event"],
    [/create index.*on public\.couple_photos.*\(album_id, sort_order, created_at\).*where \(album_id is not null\)/, "couple album photo ordering index"],
    [/create index.*couple_photos_visibility_owner_idx.*on public\.couple_photos.*\(couple_id, visibility, owner_user_id, created_at desc, id desc\)/, "private/shared photo owner lookup index"],
    [/create index.*couple_albums_visibility_owner_idx.*on public\.couple_albums.*\(couple_id, visibility, owner_user_id, created_at desc\)/, "private/shared album owner lookup index"],
    [/create index.*on public\.couple_album_photos.*\(couple_id, album_id, sort_order, created_at, photo_id\)/, "multi-album photo ordering index"],
    [/create unique index.*couple_photo_calendar_series_unique.*on public\.couple_photo_calendar_links.*where \(occurrence_start is null\)/, "photo calendar series uniqueness index"],
    [/create unique index.*couple_photo_calendar_occurrence_unique.*on public\.couple_photo_calendar_links.*where \(occurrence_start is not null\)/, "photo calendar occurrence uniqueness index"],
    [/create index.*couple_photo_uploads_expiry_idx.*on public\.couple_photo_uploads.*\(expires_at\)/, "expired photo upload cleanup index"],
    [/create index.*on public\.object_storage_deletions.*\(next_attempt_at, object_key\)/, "object deletion queue retry index"],
    [/create index.*on public\.user_preferences.*\(user_id, category_key, created_at\)/, "user preferences owner index"],
    [/create index.*on public\.wishlist_items.*\(owner_user_id, created_at desc\)/, "wishlist owner chronology index"],
    [/create index.*on public\.relationship_dates.*\(couple_id, event_date\)/, "relationship dates index"],
    [/create unique index.*on public\.relationship_dates.*\(couple_id, kind\).*where .*kind.*custom/, "unique standard relationship date per couple"],
    [/create index.*on public\.calendar_events.*\(couple_id, starts_at\)/, "calendar couple date index"],
    [/create unique index.*calendar_events_trip_unique.*on public\.calendar_events.*\(couple_id, trip_id\).*where \(trip_id is not null\)/, "one calendar event per trip"],
    [/create unique index.*couple_albums_trip_unique.*on public\.couple_albums.*\(couple_id, trip_id\).*where \(trip_id is not null\)/, "one album per trip"],
    [/create unique index.*couple_trips_source_entry_unique.*on public\.couple_trips.*\(couple_id, source_entry_id\).*where \(source_entry_id is not null\)/, "legacy trip source idempotency index"],
    [/create unique index.*couple_finance_categories_name_ci_unique.*on public\.couple_finance_categories.*\(couple_id, lower\(name\)\)/, "case-insensitive finance category uniqueness"],
    [/create index.*couple_trips_dates_idx.*on public\.couple_trips.*\(couple_id, starts_on, ends_on, status\)/, "trip date and status index"],
    [/create index.*trip_itinerary_order_idx.*on public\.trip_itinerary_items.*\(couple_id, trip_id, trip_date, sort_order, starts_at\)/, "trip itinerary ordering index"],
    [/create index.*trip_bookings_trip_dates_idx.*on public\.trip_bookings.*\(couple_id, trip_id, starts_at\)/, "trip booking date index"],
    [/create index.*trip_booking_attachments_booking_idx.*on public\.trip_booking_attachments.*\(couple_id, booking_id, created_at, id\)/, "booking attachment lookup index"],
    [/create index.*trip_packing_order_idx.*on public\.trip_packing_items.*\(couple_id, trip_id, ready, sort_order, created_at\)/, "trip packing ordering index"],
    [/create index.*couple_finance_expenses_period_idx.*on public\.couple_finance_expenses.*\(couple_id, paid_on desc, currency, category\)/, "finance period index"],
    [/create index.*couple_finance_expenses_trip_idx.*on public\.couple_finance_expenses.*\(couple_id, trip_id, paid_on\).*where \(trip_id is not null\)/, "trip finance expense index"],
    [/create index.*couple_finance_splits_member_idx.*on public\.couple_finance_expense_splits.*\(couple_id, user_id, expense_id\)/, "finance member split index"],
    [/create index.*couple_finance_settlements_member_idx.*on public\.couple_finance_settlements.*\(couple_id, settled_on desc, currency\)/, "finance settlement index"],
    [/create index.*couple_finance_budgets_active_idx.*on public\.couple_finance_budgets.*\(couple_id, starts_on, ends_on, currency\)/, "finance budget period index"],
    [/create index.*couple_finance_budgets_trip_idx.*on public\.couple_finance_budgets.*\(couple_id, trip_id, currency\).*where \(trip_id is not null\)/, "trip budget index"],
    [/create index.*on public\.calendar_event_exceptions.*\(created_by, created_at desc\)/, "calendar occurrence exception index"],
    [/create index.*on public\.user_notifications.*\(owner_user_id, created_at desc\).*where \(read_at is null\)/, "unread user notifications index"],
    [/create index.*on public\.user_notifications.*\(owner_user_id, created_at desc\)/, "user notification history index"],
    [/create index.*user_push_subscriptions_user_idx.*on public\.user_push_subscriptions.*\(user_id, updated_at desc\)/, "push subscription owner index"],
    [/create index.*notification_user_queue_due_idx.*on public\.notification_user_queue.*\(next_run_at, user_id\).*where \(lease_until is null\)/, "notification user queue due index"],
    [/create index.*notification_user_queue_lease_idx.*on public\.notification_user_queue.*\(lease_until, user_id\).*where \(lease_until is not null\)/, "notification user queue lease index"],
    [/create index.*notification_delivery_outbox_due_idx.*on public\.notification_delivery_outbox.*\(next_attempt_at, id\).*where \(delivered_at is null and dead_at is null\)/, "notification delivery due index"],
    [/create index.*notification_delivery_outbox_lease_idx.*on public\.notification_delivery_outbox.*\(lease_until, id\).*where \(delivered_at is null and dead_at is null and lease_until is not null\)/, "notification delivery lease index"],
    [/create index.*notification_delivery_outbox_user_idx.*on public\.notification_delivery_outbox.*\(user_id, created_at desc\)/, "notification delivery user history index"],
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
    [/couples:f:foreign key \(id, cover_photo_id\) references couple_photos\(couple_id, id\) on delete set null \(cover_photo_id\)/, "couple cover photo is pair-scoped"],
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
    [/couple_entries:c:check .*kind.*collection.*collection_category.*recipe.*travel.*shopping.*date_idea.*media.*task.*goal.*place.*link.*custom.*other/, "couple collection category check"],
    [/couple_entries:c:check .*jsonb_typeof\(details\).*object.*pg_column_size\(details\).*12288/, "couple entry structured details are bounded objects"],
    [/couple_entries:c:check .*sort_order.*1000000/, "couple collection sort-order range check"],
    [/couple_entries:f:foreign key \(couple_id, calendar_event_id\) references calendar_events\(couple_id, id\) on delete set null \(calendar_event_id\)/, "couple entry calendar link is pair-scoped"],
    [/couple_entries:u:unique \(couple_id, id\)/, "couple entries pair-scoped unique key"],
    [/couple_entries:f:foreign key \(couple_id, shopping_list_id\) references couple_shopping_lists\(couple_id, id\) on delete set null \(shopping_list_id\)/, "shopping list entry reference is pair-scoped"],
    [/couple_entries:f:foreign key \(couple_id, task_list_id\) references couple_task_lists\(couple_id, id\) on delete set null \(task_list_id\)/, "task list entry reference is pair-scoped"],
    [/couple_shopping_lists:p:primary key \(id\)/, "shopping list primary key"],
    [/couple_shopping_lists:u:unique \(couple_id, id\)/, "shopping list pair-scoped unique key"],
    [/couple_shopping_lists:f:foreign key \(couple_id\) references couples\(id\) on delete cascade/, "shopping list couple foreign key"],
    [/couple_shopping_lists:c:check .*char_length\(btrim\(name\)\).*100/, "shopping list name bounds"],
    [/couple_task_lists:p:primary key \(id\)/, "task list primary key"],
    [/couple_task_lists:u:unique \(couple_id, id\)/, "task list pair-scoped unique key"],
    [/couple_task_lists:f:foreign key \(couple_id\) references couples\(id\) on delete cascade/, "task list couple foreign key"],
    [/couple_task_lists:c:check .*char_length\(btrim\(name\)\).*100/, "task list name bounds"],
    [/couple_habit_completions:p:primary key \(id\)/, "habit completion primary key"],
    [/couple_habit_completions:u:unique \(habit_id, user_id, completion_date\)/, "one habit completion per member and day"],
    [/couple_habit_completions:f:foreign key \(couple_id, habit_id\) references couple_entries\(couple_id, id\) on delete cascade/, "habit completion scoped to a couple entry"],
    [/couple_habit_completions:f:foreign key \(couple_id, user_id\) references couple_members\(couple_id, user_id\) on delete cascade/, "habit completion scoped to a couple member"],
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
    [/couple_photos:c:check .*byte_size.*41943040/, "couple photo size constraint"],
    [/couple_photos:c:check .*visibility.*private.*shared|couple_photos:c:check .*visibility.*shared.*private/, "couple photo visibility constraint"],
    [/couple_photos:c:check .*visibility.*private.*owner_user_id.*not null/, "private photo owner constraint"],
    [/couple_photos:c:check .*thumbnail_key.*couple_id.*thumbnails/, "photo thumbnail pair scope constraint"],
    [/couple_albums:c:check .*visibility.*private.*shared|couple_albums:c:check .*visibility.*shared.*private/, "couple album visibility constraint"],
    [/couple_albums:c:check .*visibility.*private.*owner_user_id.*not null/, "private album owner constraint"],
    [/couple_album_photos:p:primary key \(couple_id, album_id, photo_id\)/, "multi-album membership composite primary key"],
    [/couple_album_photos:f:foreign key \(couple_id, album_id\) references couple_albums\(couple_id, id\) on delete cascade/, "album membership pair scope"],
    [/couple_album_photos:f:foreign key \(couple_id, photo_id\) references couple_photos\(couple_id, id\) on delete cascade/, "photo membership pair scope"],
    [/couple_photo_calendar_links:f:foreign key \(couple_id, calendar_event_id\) references calendar_events\(couple_id, id\) on delete cascade/, "photo calendar event pair scope"],
    [/couple_photo_calendar_links:f:foreign key \(couple_id, photo_id\) references couple_photos\(couple_id, id\) on delete cascade/, "photo calendar memory pair scope"],
    [/couple_album_photos:c:check .*sort_order.*100000/, "multi-album order bounds"],
    [/couple_photo_uploads:p:primary key \(id\)/, "pending photo upload primary key"],
    [/couple_photo_uploads:u:unique \(pending_key\)/, "pending photo upload key uniqueness"],
    [/couple_photo_uploads:f:foreign key \(couple_id, calendar_event_id\) references calendar_events\(couple_id, id\) on delete set null \(calendar_event_id\)/, "pending upload calendar pair scope"],
    [/object_storage_deletions:p:primary key \(object_key\)/, "object deletion queue primary key"],
    [/object_storage_deletions:c:check .*attempts >= 0/, "object deletion queue nonnegative attempts check"],
    [/object_storage_deletions:c:check .*object_key.*avatars.*couples.*wishlists/, "object deletion queue private-key prefix check"],
    [/wishlist_items:c:check .*image_key.*owner_user_id/, "wishlist image key owner scope"],
    [/calendar_event_exceptions:p:primary key \(event_id, occurrence_start\)/, "calendar exception composite primary key"],
    [/calendar_event_exceptions:f:foreign key \(event_id\) references calendar_events\(id\) on delete cascade/, "calendar exception event foreign key"],
    [/calendar_event_exceptions:c:check .*override.*jsonb_typeof.*object/, "calendar exception override object check"],
    [/user_notification_settings:p:primary key \(user_id\)/, "notification settings user primary key"],
    [/user_notification_settings:f:foreign key \(user_id\) references users\(id\) on delete cascade/, "notification settings user foreign key"],
    [/user_notifications:p:primary key \(id\)/, "notification primary key"],
    [/user_notifications:f:foreign key \(owner_user_id\) references users\(id\) on delete cascade/, "notification owner foreign key"],
    [/user_notifications:u:unique \(owner_user_id, dedupe_key\)/, "notification idempotency constraint"],
    [/user_notifications:c:check .*calendar_event_id.*entry_id/, "notification target exclusivity check"],
    [/user_push_subscriptions:u:unique \(user_id, endpoint_hash\)/, "push subscription endpoint uniqueness"],
    [/user_push_subscriptions:f:foreign key \(user_id\) references users\(id\) on delete cascade/, "push subscription owner foreign key"],
    [/user_push_subscriptions:c:check .*endpoint_hash.*octet_length.*32/, "push subscription endpoint hash bounds"],
    [/notification_user_queue:p:primary key \(user_id\)/, "notification user queue primary key"],
    [/notification_user_queue:c:check .*lease_until.*lease_token/, "notification user queue lease pair check"],
    [/notification_delivery_outbox:u:unique \(user_id, subscription_id, delivery_key\)/, "notification delivery idempotency constraint"],
    [/notification_delivery_outbox:c:check .*kind.*event.*birthday.*anniversary.*trip.*task/, "notification delivery kind check"],
    [/notification_delivery_outbox:f:foreign key \(user_id, subscription_id\) references user_push_subscriptions\(user_id, id\) on delete cascade/, "notification delivery subscription owner scope"],
    [/notification_delivery_outbox:c:check .*lease_until.*lease_token/, "notification delivery lease pair check"],
    [/calendar_events:c:check .*owner_user_id.*couple_id/, "calendar event has exactly one scope"],
    [/calendar_events:c:check .*time_zone.*char_length.*100/, "calendar event time-zone format check"],
    [/couple_trips:p:primary key \(id\)/, "trip primary key"],
    [/couple_trips:f:foreign key \(couple_id, source_entry_id\) references couple_entries\(couple_id, id\) on delete set null \(source_entry_id\)/, "legacy trip source is pair-scoped"],
    [/trip_itinerary_items:f:foreign key \(couple_id, trip_id\) references couple_trips\(couple_id, id\) on delete cascade/, "itinerary is pair-scoped"],
    [/trip_bookings:f:foreign key \(couple_id, trip_id\) references couple_trips\(couple_id, id\) on delete cascade/, "booking is pair-scoped"],
    [/trip_bookings:c:check .*booking_type.*flight.*train.*bus.*lodging.*apartment.*restaurant/, "booking type allowlist"],
    [/trip_bookings:c:check .*status.*planned.*confirmed.*cancelled.*completed/, "booking status allowlist"],
    [/trip_booking_attachments:u:unique \(object_key\)/, "private booking object key uniqueness"],
    [/trip_booking_attachments:c:check .*content_type.*application\/pdf.*image\/jpeg.*image\/heif/, "booking attachment MIME allowlist"],
    [/trip_booking_attachments:c:check .*byte_size.*20971520/, "booking attachment 20 MiB limit"],
    [/trip_booking_attachments:c:check .*object_key.*bookings.*id/, "booking attachment object key scope"],
    [/trip_booking_attachments:f:foreign key \(couple_id, booking_id\) references trip_bookings\(couple_id, id\) on delete cascade/, "booking attachment is pair-scoped"],
    [/trip_booking_attachments:f:foreign key \(couple_id, trip_id\) references couple_trips\(couple_id, id\) on delete cascade/, "booking attachment trip scope"],
    [/trip_packing_items:f:foreign key \(couple_id, trip_id\) references couple_trips\(couple_id, id\) on delete cascade/, "packing item is pair-scoped"],
    [/couple_finance_expenses:f:foreign key \(couple_id, trip_id\) references couple_trips\(couple_id, id\) on delete set null \(trip_id\)/, "trip expense is pair-scoped"],
    [/couple_finance_expense_splits:f:foreign key \(couple_id, expense_id\) references couple_finance_expenses\(couple_id, id\) on delete cascade/, "expense split is pair-scoped"],
    [/couple_finance_settlements:p:primary key \(id\)/, "settlement primary key"],
    [/couple_finance_settlements:c:check .*from_user_id.*to_user_id/, "settlement participants differ"],
    [/couple_finance_budgets:f:foreign key \(couple_id, trip_id\) references couple_trips\(couple_id, id\) on delete set null \(trip_id\)/, "trip budget is pair-scoped"],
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

  const tripAttachmentTrigger = await pool.query(`
    SELECT pg_get_triggerdef(t.oid) AS definition,p.proname AS function_name,p.prosrc AS function_body
    FROM pg_trigger t JOIN pg_class tbl ON tbl.oid=t.tgrelid JOIN pg_namespace ns ON ns.oid=tbl.relnamespace
    JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE ns.nspname='public' AND tbl.relname='trip_booking_attachments'
      AND t.tgname='two_trip_booking_attachment_deletion' AND NOT t.tgisinternal AND t.tgenabled <> 'D'
  `);
  const validTripAttachmentTrigger = tripAttachmentTrigger.rows.some(({ definition,function_name,function_body }) =>
    function_name === "two_enqueue_trip_booking_attachment_deletion" &&
    /before delete on (?:public\.)?trip_booking_attachments/i.test(definition) &&
    /insert into object_storage_deletions/i.test(function_body) && /old\.object_key/i.test(function_body)
  );
  if (!validTripAttachmentTrigger) missing.push("booking attachment deletion trigger queues private object cleanup");

  const financeTriggers = await pool.query(`
    SELECT tbl.relname AS table_name,t.tgname,p.proname,c.condeferrable,c.condeferred
    FROM pg_trigger t JOIN pg_class tbl ON tbl.oid=t.tgrelid JOIN pg_namespace ns ON ns.oid=tbl.relnamespace
    JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_constraint c ON c.oid=t.tgconstraint
    WHERE ns.nspname='public' AND t.tgname IN ('couple_finance_expense_split_total','couple_finance_split_total')
      AND t.tgenabled <> 'D' AND NOT t.tgisinternal
  `);
  const financeTriggerSet = new Set(financeTriggers.rows
    .filter((row) => row.proname === "two_validate_finance_expense_splits" && row.condeferrable && row.condeferred)
    .map((row) => `${row.table_name}:${row.tgname}`));
  if (!financeTriggerSet.has("couple_finance_expenses:couple_finance_expense_split_total") || !financeTriggerSet.has("couple_finance_expense_splits:couple_finance_split_total")) {
    missing.push("deferred expense-split consistency triggers");
  }
  const memberGuard = await pool.query(`SELECT tbl.relname AS table_name,t.tgname,p.proname,pg_get_triggerdef(t.oid) AS definition
    FROM pg_trigger t JOIN pg_class tbl ON tbl.oid=t.tgrelid JOIN pg_namespace ns ON ns.oid=tbl.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE ns.nspname='public' AND t.tgname IN ('couple_finance_expense_member_guard','couple_finance_split_member_guard','couple_finance_settlement_member_guard')
      AND t.tgenabled <> 'D' AND NOT t.tgisinternal`);
  const memberGuardNames = new Set(memberGuard.rows.filter((row) => row.proname === "two_validate_finance_member_scope").map((row) => row.tgname));
  for (const name of ["couple_finance_expense_member_guard", "couple_finance_split_member_guard", "couple_finance_settlement_member_guard"]) if (!memberGuardNames.has(name)) missing.push(`${name} active-member validation trigger`);

  const memoryTriggerNames = ["two_sync_legacy_photo_album", "two_sync_photo_album_from_legacy", "two_validate_photo_visibility", "two_validate_album_photo_link", "two_validate_photo_album_cover", "two_validate_photo_upload_scope", "two_validate_shared_photo_cover", "two_validate_shared_trip_cover"];
  const memoryTriggers = await pool.query(`SELECT tbl.relname AS table_name,t.tgname AS trigger_name,p.proname AS function_name,t.tgenabled
    FROM pg_trigger t JOIN pg_class tbl ON tbl.oid=t.tgrelid JOIN pg_namespace ns ON ns.oid=tbl.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE ns.nspname='public' AND t.tgname=ANY($1::text[]) AND NOT t.tgisinternal`, [memoryTriggerNames]);
  const memoryTriggerSet = new Set(memoryTriggers.rows.filter((row) => row.tgenabled !== "D").map((row) => `${row.table_name}:${row.trigger_name}:${row.function_name}`));
  const expectedMemoryTriggers = [
    "couple_album_photos:two_sync_legacy_photo_album:two_sync_legacy_photo_album",
    "couple_photos:two_sync_photo_album_from_legacy:two_sync_photo_album_from_legacy",
    "couple_photos:two_validate_photo_visibility:two_validate_photo_visibility",
    "couple_album_photos:two_validate_album_photo_link:two_validate_album_photo_link",
    "couple_albums:two_validate_photo_album_cover:two_validate_photo_album_cover",
    "couple_photo_uploads:two_validate_photo_upload_scope:two_validate_photo_upload_scope",
    "couples:two_validate_shared_photo_cover:two_validate_shared_photo_cover",
    "couple_trips:two_validate_shared_trip_cover:two_validate_shared_trip_cover",
  ];
  for (const expected of expectedMemoryTriggers) if (!memoryTriggerSet.has(expected)) missing.push(`enabled memories trigger ${expected}`);
  const expiredPhotoUploadFunction = await pool.query("SELECT to_regprocedure('public.two_enqueue_expired_photo_uploads()') IS NOT NULL AS exists");
  if (!expiredPhotoUploadFunction.rows[0]?.exists) missing.push("expired photo upload cleanup function");

  const rlsTables = ["profiles", "couples", "couple_members", "couple_invites", "couple_entries", "couple_shopping_lists", "couple_task_lists", "couple_habit_completions", "couple_photos", "couple_albums", "couple_album_photos", "couple_photo_calendar_links", "couple_photo_uploads", "object_storage_deletions", "user_preferences", "wishlist_items", "wishlist_surprises", "relationship_dates", "couple_children", "finance_schedules", "vehicles", "vehicle_files", "close_birthdays", "calendar_events", "calendar_event_exceptions", "user_notification_settings", "user_notifications", "user_push_subscriptions", "notification_user_queue", "notification_delivery_outbox", "couple_trips", "trip_itinerary_items", "trip_bookings", "trip_booking_attachments", "trip_packing_items", "couple_finance_categories", "couple_finance_expenses", "couple_finance_expense_splits", "couple_finance_settlements", "couple_finance_budgets"];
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
    ["couple_shopping_lists", "two_couple_shopping_lists_access", "ALL"],
    ["couple_task_lists", "two_couple_task_lists_access", "ALL"],
    ["couple_habit_completions", "two_couple_habit_completions_select", "SELECT"],
    ["couple_habit_completions", "two_couple_habit_completions_insert", "INSERT"],
    ["couple_habit_completions", "two_couple_habit_completions_update", "UPDATE"],
    ["couple_habit_completions", "two_couple_habit_completions_delete", "DELETE"],
    ["couple_albums", "two_couple_albums_access", "ALL"],
    ["couple_album_photos", "two_couple_album_photos_access", "ALL"],
    ["couple_photo_calendar_links", "two_photo_calendar_links_access", "ALL"],
    ["couple_photo_uploads", "two_photo_uploads_select", "SELECT"],
    ["couple_photo_uploads", "two_photo_uploads_insert", "INSERT"],
    ["couple_photo_uploads", "two_photo_uploads_update", "UPDATE"],
    ["couple_photo_uploads", "two_photo_uploads_delete", "DELETE"],
    ["object_storage_deletions", "two_storage_deletions_select", "SELECT"], ["object_storage_deletions", "two_storage_deletions_insert", "INSERT"], ["object_storage_deletions", "two_storage_deletions_update", "UPDATE"], ["object_storage_deletions", "two_storage_deletions_delete", "DELETE"],
    ["user_preferences", "two_preferences_select", "SELECT"], ["user_preferences", "two_preferences_owner_write", "ALL"],
    ["wishlist_items", "two_wishlist_select", "SELECT"], ["wishlist_items", "two_wishlist_owner_write", "ALL"],
    ["wishlist_surprises", "two_wishlist_surprises_planner", "ALL"],
    ["relationship_dates", "two_relationship_dates_isolation", "ALL"],
    ["couple_children", "two_children_isolation", "ALL"],
    ["vehicle_files", "vehicle_files_read", "SELECT"],
    ["vehicle_files", "vehicle_files_add", "INSERT"],
    ["vehicle_files", "vehicle_files_remove", "DELETE"],
    ["finance_schedules", "two_finance_schedule_scope", "ALL"],
    ["vehicles", "two_vehicles_access", "ALL"],
    ["vehicles", "two_vehicles_creator", "INSERT"],
    ["user_notifications", "two_vehicle_inbox_source", "SELECT"],
    ["notification_delivery_outbox", "two_vehicle_delivery_protocol", "ALL"],
    ["calendar_events", "two_calendar_events_isolation", "ALL"],
    ["calendar_events", "two_calendar_events_partner_select", "SELECT"],
    ["calendar_event_exceptions", "two_calendar_event_exceptions_access", "ALL"],
    ["user_notification_settings", "two_notification_settings_owner", "ALL"],
    ["user_notifications", "two_user_notifications_owner", "ALL"],
    ["user_push_subscriptions", "two_push_subscriptions_owner", "ALL"],
    ["user_push_subscriptions", "two_push_subscriptions_worker", "ALL"],
    ["notification_user_queue", "two_notification_user_queue_worker", "ALL"],
    ["notification_user_queue", "two_notification_user_queue_self_insert", "INSERT"],
    ["notification_delivery_outbox", "two_notification_delivery_outbox_worker", "ALL"],
    ["couple_trips", "two_couple_trips_access", "ALL"],
    ["trip_itinerary_items", "two_trip_itinerary_access", "ALL"],
    ["trip_bookings", "two_trip_bookings_access", "ALL"],
    ["trip_booking_attachments", "two_trip_booking_attachments_access", "ALL"],
    ["trip_packing_items", "two_trip_packing_access", "ALL"],
    ["couple_finance_categories", "two_finance_categories_access", "ALL"],
    ["couple_finance_expenses", "two_finance_expenses_access", "ALL"],
    ["couple_finance_expense_splits", "two_finance_splits_access", "ALL"],
    ["couple_finance_settlements", "two_finance_settlements_access", "ALL"],
    ["couple_finance_budgets", "two_finance_budgets_access", "ALL"],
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
