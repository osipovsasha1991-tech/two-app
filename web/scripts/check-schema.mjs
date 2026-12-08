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
  profiles: ["user_id", "display_name", "avatar_url", "avatar_key"],
  couples: ["id", "name"],
  couple_members: ["couple_id", "user_id", "role"],
  couple_invites: ["id", "couple_id", "code_hash", "link_token_hash", "created_by", "expires_at", "redeemed_by", "redeemed_at", "created_at"],
  sessions: ["user_id", "token_hash", "expires_at"],
  email_verification_tokens: ["user_id", "token_hash", "expires_at"],
  password_reset_tokens: ["user_id", "token_hash", "expires_at", "used_at"],
  rate_limits: ["key_hash", "window_started_at", "hits"],
  couple_entries: ["id", "couple_id", "kind", "title", "body", "url", "starts_at", "completed_at", "created_by", "created_at", "updated_at"],
  couple_photos: ["id", "couple_id", "entry_id", "object_key", "content_type", "byte_size", "caption", "taken_at", "created_by", "created_at"],
  object_storage_deletions: ["object_key", "enqueued_at", "attempts", "next_attempt_at", "last_attempt_at"],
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
    [/create index.*on public\.couple_photos.*\(couple_id, created_at desc\)/, "couple photos chronology index"],
    [/create index.*on public\.couple_photos.*\(entry_id\).*where \(entry_id is not null\)/, "couple photos entry index"],
    [/create unique index.*on public\.couple_photos.*\(object_key\)/, "unique private photo object key"],
    [/create index.*on public\.object_storage_deletions.*\(next_attempt_at, object_key\)/, "object deletion queue retry index"],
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
    [/couple_photos:p:primary key \(id\)/, "couple photos primary key"],
    [/couple_photos:f:foreign key \(couple_id\) references couples\(id\)/, "couple photos couple foreign key"],
    [/couple_photos:f:foreign key \(entry_id\) references couple_entries\(id\)/, "couple photos event foreign key"],
    [/couple_photos:c:check .*content_type.*image\/jpeg.*image\/png.*image\/webp/, "couple photo MIME constraint"],
    [/couple_photos:c:check .*byte_size.*10485760/, "couple photo size constraint"],
    [/object_storage_deletions:p:primary key \(object_key\)/, "object deletion queue primary key"],
    [/object_storage_deletions:c:check .*attempts >= 0/, "object deletion queue nonnegative attempts check"],
    [/object_storage_deletions:c:check .*object_key.*avatars.*couples/, "object deletion queue private-key prefix check"],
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

  const rlsTables = ["profiles", "couples", "couple_members", "couple_invites", "couple_entries", "couple_photos", "object_storage_deletions"];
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
    ["object_storage_deletions", "two_storage_deletions_select", "SELECT"], ["object_storage_deletions", "two_storage_deletions_insert", "INSERT"], ["object_storage_deletions", "two_storage_deletions_update", "UPDATE"], ["object_storage_deletions", "two_storage_deletions_delete", "DELETE"],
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
