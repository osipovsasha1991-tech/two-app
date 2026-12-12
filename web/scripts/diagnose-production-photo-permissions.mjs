import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { assertExplicitProductionReadOnlyPreflightTarget } from "./db-target-guard.mjs";
import { safeDatabaseDiagnostic } from "../src/lib/db-diagnostics-core.mjs";

const { Pool } = pg;
const tables = [
  "couples", "couple_members", "profiles", "relationship_dates", "couple_children", "calendar_events",
  "calendar_event_exceptions", "couple_photos", "couple_photo_uploads", "couple_albums", "couple_album_photos",
  "couple_photo_calendar_links", "object_storage_deletions", "couple_trips", "couple_entries", "wishlist_items",
  "user_preferences", "user_notification_settings", "user_notifications", "user_push_subscriptions",
  "notification_user_queue", "notification_delivery_outbox", "couple_finance_expenses",
];

function safeLine(label, value) {
  process.stdout.write(`${label}: ${value}\n`);
}

function fail(stage, error, requestId) {
  const diagnostic = safeDatabaseDiagnostic(error, stage, requestId);
  console.error("FAIL read-only production diagnostic", diagnostic);
}

async function main() {
  const requestId = randomUUID();
  let target;
  try {
    target = assertExplicitProductionReadOnlyPreflightTarget(process.env);
    if (target.database !== "default_db") throw new Error("This diagnostic is restricted to default_db.");
  } catch {
    safeLine("Production target guard", "REJECTED");
    process.exitCode = 2;
    return;
  }
  safeLine("Production target guard", "ACCEPTED; database=default_db");

  const user = process.env.DB_USER;
  const password = process.env.DB_PASSWORD;
  if (!user || !password) {
    safeLine("Configuration", "FAIL required runtime credentials are unavailable");
    process.exitCode = 2;
    return;
  }

  let ca;
  try { ca = readFileSync(path.join(process.cwd(), "certs", "root.crt"), "utf8"); }
  catch {
    safeLine("TLS CA", "FAIL configured production CA file is not readable");
    process.exitCode = 2;
    return;
  }

  const pool = new Pool({
    host: target.host,
    port: target.port,
    database: target.database,
    user,
    password,
    ssl: { ca, rejectUnauthorized: true },
    max: 1,
    connectionTimeoutMillis: 10000,
    application_name: "two-production-photo-permissions-readonly",
  });
  let client;
  let transactionOpen = false;
  let failed = false;
  try {
    safeLine("TLS", "PASS verify-full required");
    client = await pool.connect();
    await client.query("BEGIN READ ONLY");
    transactionOpen = true;

    const identity = await client.query("SELECT current_database() AS database, current_user AS role");
    if (identity.rows[0]?.database !== "default_db") throw new Error("Connected database did not match the approved target.");
    safeLine("Connection", `PASS database=${identity.rows[0].database} role=${identity.rows[0].role}`);

    const role = await client.query(`SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb
      FROM pg_roles WHERE rolname=current_user`);
    const roleRow = role.rows[0];
    if (!roleRow) throw new Error("Runtime role catalog entry is unavailable.");
    safeLine("Runtime role attributes", `superuser=${roleRow.rolsuper} bypassrls=${roleRow.rolbypassrls} createrole=${roleRow.rolcreaterole} createdb=${roleRow.rolcreatedb}`);
    if (roleRow.rolsuper || roleRow.rolbypassrls) failed = true;

    const relationRows = await client.query(`SELECT c.relname AS table_name, pg_get_userbyid(c.relowner) AS owner,
        c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS force_rls,
        has_table_privilege(current_user,c.oid,'SELECT') AS can_select,
        has_table_privilege(current_user,c.oid,'INSERT') AS can_insert,
        has_table_privilege(current_user,c.oid,'UPDATE') AS can_update,
        has_table_privilege(current_user,c.oid,'DELETE') AS can_delete
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname=ANY($1::text[])
      ORDER BY c.relname`, [tables]);
    for (const name of tables) {
      const row = relationRows.rows.find((item) => item.table_name === name);
      if (!row) {
        safeLine(`Table ${name}`, "MISSING");
        failed = true;
        continue;
      }
      safeLine(`Table ${name}`, `owner=${row.owner} rls=${row.rls_enabled} force_rls=${row.force_rls} select=${row.can_select} insert=${row.can_insert} update=${row.can_update} delete=${row.can_delete}`);
      if (["couple_photos", "couple_photo_uploads", "couple_albums", "couple_album_photos", "couple_photo_calendar_links", "user_notification_settings", "user_notifications"].includes(name)
          && (!row.rls_enabled || !row.force_rls)) failed = true;
    }

    const photoColumns = await client.query(`SELECT a.attname AS column_name,
        has_column_privilege(current_user,c.oid,a.attnum,'SELECT') AS can_select,
        has_column_privilege(current_user,c.oid,a.attnum,'INSERT') AS can_insert,
        has_column_privilege(current_user,c.oid,a.attnum,'UPDATE') AS can_update
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
      WHERE n.nspname='public' AND c.relname='couple_photos' AND a.attnum>0 AND NOT a.attisdropped
        AND a.attname=ANY($1::text[]) ORDER BY a.attname`, [["created_by", "owner_user_id", "visibility", "object_key", "thumbnail_key", "byte_size"]]);
    for (const column of photoColumns.rows) safeLine(`couple_photos.${column.column_name}`, `select=${column.can_select} insert=${column.can_insert} update=${column.can_update}`);

    const schemaPrivileges = await client.query(`SELECT n.nspname AS schema_name, pg_get_userbyid(n.nspowner) AS owner,
        has_schema_privilege(current_user,n.oid,'USAGE') AS can_use,
        has_schema_privilege(current_user,n.oid,'CREATE') AS can_create
      FROM pg_namespace n WHERE n.nspname IN ('public') ORDER BY n.nspname`);
    for (const row of schemaPrivileges.rows) safeLine(`Schema ${row.schema_name}`, `owner=${row.owner} usage=${row.can_use} create=${row.can_create}`);

    const triggerFunctions = await client.query(`SELECT p.proname AS function_name, pg_get_userbyid(p.proowner) AS owner,
        p.prosecdef AS security_definer, has_function_privilege(current_user,p.oid,'EXECUTE') AS can_execute,
        pg_get_function_identity_arguments(p.oid) AS arguments
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname=ANY($1::text[]) ORDER BY p.proname`, [[
      "two_sync_legacy_photo_album", "two_sync_photo_album_from_legacy", "two_validate_photo_visibility",
      "two_validate_album_photo_link", "two_validate_photo_album_cover", "two_validate_photo_upload_scope",
      "two_validate_shared_photo_cover", "two_validate_shared_trip_cover",
    ]]);
    for (const row of triggerFunctions.rows) safeLine(`Function ${row.function_name}(${row.arguments})`, `owner=${row.owner} security_definer=${row.security_definer} execute=${row.can_execute}`);

    const sequences = await client.query(`SELECT c.relname AS sequence_name, pg_get_userbyid(c.relowner) AS owner,
        has_sequence_privilege(current_user,c.oid,'USAGE') AS can_use,
        has_sequence_privilege(current_user,c.oid,'SELECT') AS can_select,
        has_sequence_privilege(current_user,c.oid,'UPDATE') AS can_update
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind='S' ORDER BY c.relname`);
    for (const row of sequences.rows) safeLine(`Sequence ${row.sequence_name}`, `owner=${row.owner} usage=${row.can_use} select=${row.can_select} update=${row.can_update}`);

    const policies = await client.query(`SELECT tablename, policyname, permissive, roles, cmd, qual, with_check
      FROM pg_policies WHERE schemaname='public' AND tablename=ANY($1::text[]) ORDER BY tablename,policyname`, [tables]);
    safeLine("RLS policies", `count=${policies.rowCount}`);
    for (const row of policies.rows) {
      safeLine(`Policy ${row.tablename}.${row.policyname}`, `command=${row.cmd} permissive=${row.permissive} roles=${row.roles.join(",")} using=${row.qual ?? "-"} check=${row.with_check ?? "-"}`);
    }

    const triggers = await client.query(`SELECT c.relname AS table_name, t.tgname AS trigger_name, p.proname AS function_name,
        t.tgenabled AS enabled, pg_get_triggerdef(t.oid,true) AS definition
      FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      JOIN pg_proc p ON p.oid=t.tgfoid WHERE NOT t.tgisinternal AND n.nspname='public'
        AND c.relname=ANY($1::text[]) ORDER BY c.relname,t.tgname`, [["couple_photos", "couple_album_photos", "couple_photo_calendar_links", "user_notifications", "user_notification_settings"]]);
    for (const row of triggers.rows) safeLine(`Trigger ${row.table_name}.${row.trigger_name}`, `function=${row.function_name} enabled=${row.enabled} definition=${row.definition}`);

    const ledgerExists = await client.query(`SELECT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname='schema_migrations' AND c.relkind IN ('r','p')) AS exists`);
    if (ledgerExists.rows[0]?.exists) {
      const versions = await client.query("SELECT version FROM public.schema_migrations ORDER BY version");
      safeLine("schema_migrations", versions.rows.map((row) => String(row.version)).join(",") || "empty");
    } else {
      safeLine("schema_migrations", "MISSING");
      failed = true;
    }

    await client.query("ROLLBACK");
    transactionOpen = false;
    safeLine("Read-only transaction", "PASS; rolled back");
    safeLine("Overall", failed ? "FAIL; review catalog findings before changing grants" : "PASS; no privilege or RLS blocker identified by catalog checks");
    if (failed) process.exitCode = 1;
  } catch (error) {
    if (transactionOpen && client) {
      try { await client.query("ROLLBACK"); transactionOpen = false; }
      catch (rollbackError) { fail("rollback", rollbackError, requestId); }
    }
    fail("read_only_catalog_checks", error, requestId);
    process.exitCode = 1;
  } finally {
    client?.release(transactionOpen);
    await pool.end();
  }
}

await main();
