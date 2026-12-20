import { createHash } from "node:crypto";
import { CREATE_MIGRATION_JOURNAL_SQL, runMigrationQueueOnClient, sortMigrationFiles } from "./migration-queue-core.mjs";
import { assertStagingTarget, STAGING_DB_NAME } from "../src/lib/staging-config-core.mjs";
import { inspectRuntimeAccess, messagingRuntimeGrants } from "./staging-access.mjs";
import { inspectStagingLedger, STAGING_BASELINE_SHA256 } from "./staging-ledger.mjs";
export { inspectStagingLedger as checkStagingDatabaseState };

export const STAGING_ADVISORY_LOCK_SQL = "SELECT pg_advisory_lock(hashtext('two-schema-migrations'))";
export const STAGING_ADVISORY_UNLOCK_SQL = "SELECT pg_advisory_unlock(hashtext('two-schema-migrations'))";
// Frozen bootstrap schema: keep in sync with the baseline hash already recorded by staging.
// All later schema changes belong in ordered migrations, never in this baseline file.
export const STAGING_BASELINE_SQL_FILE = "database/baselines/20261208_staging_initial.sql";
const RLS_TABLES = ["profiles", "couples", "couple_members", "couple_invites", "couple_entries", "couple_shopping_lists", "couple_task_lists", "couple_habit_completions", "couple_photos", "couple_albums", "couple_album_photos", "couple_photo_calendar_links", "couple_photo_uploads", "object_storage_deletions", "user_preferences", "wishlist_items", "wishlist_surprises", "relationship_dates", "couple_children", "vehicles", "vehicle_files", "account_deletion_requests", "partner_blocks", "calendar_events", "calendar_event_exceptions", "user_notification_settings", "user_notifications", "user_push_subscriptions", "notification_user_queue", "notification_delivery_outbox", "couple_trips", "trip_itinerary_items", "trip_bookings", "trip_booking_attachments", "trip_packing_items", "couple_finance_categories", "couple_finance_expenses", "couple_finance_expense_splits", "couple_finance_settlements", "couple_finance_budgets"];
const SAFE_PERMISSION_STEPS = new Map([
  ["admin-grant-connect", "GRANT CONNECT on two_stage"],
  ["admin-revoke-runtime-create", "REVOKE CREATE from the runtime role on public"],
  ["admin-grant-migrator-create", "GRANT USAGE, CREATE to the migration role on public"],
  ["admin-grant-runtime-usage", "GRANT USAGE to the runtime role on public"],
  ["migration-baseline", "apply the schema baseline as the migration role"],
]);
const SAFE_INIT_ROLES = new Set(["administrative", "migration", "runtime"]);
const SAFE_INIT_STAGES = new Set([
  "advisory_lock", "target_identity", "begin", "validate_migration_role", "validate_runtime_role",
  "inspect_existing_schema", "grant_database_connect", "revoke_runtime_schema_create",
  "grant_migrator_schema_create", "grant_runtime_schema_usage", "commit", "rollback",
  "create_metadata_schema", "restrict_metadata_schema", "create_baseline_marker",
  "verify_baseline_marker_owner", "read_baseline_marker", "inspect_baseline_target",
  "apply_schema_baseline", "write_baseline_marker", "create_migration_journal",
  "check_migration_version", "apply_migration_sql", "record_migration_version",
  "grant_runtime_table_access", "grant_runtime_sequence_access", "revoke_runtime_journal_access",
  "set_migrator_default_table_privileges", "set_migrator_default_sequence_privileges",
]);

function safeInitContext(role, stage, migration) {
  if (!SAFE_INIT_ROLES.has(role) || !SAFE_INIT_STAGES.has(stage)) return null;
  const context = { role, stage };
  if (typeof migration === "string" && /^\d{10}_[a-z0-9][a-z0-9_-]*\.sql$/iu.test(migration)) context.migration = migration;
  return context;
}

function reportInitProgress(onProgress, status, role, stage, migration) {
  if (typeof onProgress !== "function") return;
  const context = safeInitContext(role, stage, migration);
  if (context) onProgress({ status, ...context });
}

async function runInitStep(client, sql, params, { role, stage, migration, onProgress, validate }) {
  const context = safeInitContext(role, stage, migration);
  reportInitProgress(onProgress, "START", role, stage, migration);
  try {
    const result = await client.query(sql, params);
    if (validate) validate(result);
    reportInitProgress(onProgress, "PASS", role, stage, migration);
    return result;
  } catch (cause) {
    reportInitProgress(onProgress, "FAIL", role, stage, migration);
    const code = errorCodes(cause).find((candidate) => /^[0-9A-Z]{5}$/u.test(candidate));
    const error = new Error("A staging initialization step failed.", { cause });
    if (code) error.code = code;
    if (context) error.safeStagingInitContext = context;
    if (cause?.safeInitPolicyFailure) error.safeInitPolicyFailure = cause.safeInitPolicyFailure;
    throw error;
  }
}

const SAFE_DATABASE_DIAGNOSTICS = new Map([
  ["ENOTFOUND", ["DNS", "DNS lookup failed; verify the cluster hostname in the Timeweb panel."]],
  ["EAI_AGAIN", ["DNS", "DNS lookup timed out; retry after checking the configured DNS resolver."]],
  ["EAI_FAIL", ["DNS", "DNS lookup failed; verify the cluster hostname and DNS resolver."]],
  ["EAI_NONAME", ["DNS", "DNS lookup failed; verify the cluster hostname in the Timeweb panel."]],
  ["EAI_NODATA", ["DNS", "DNS has no address record for the configured cluster hostname."]],
  ["ETIMEDOUT", ["TCP_TIMEOUT", "TCP connection timed out; check outbound access to port 5432."]],
  ["ESOCKETTIMEDOUT", ["TCP_TIMEOUT", "TCP connection timed out; check outbound access to port 5432."]],
  ["TIMEOUT_EXPIRED", ["TCP_TIMEOUT", "TCP connection timed out; check outbound access to port 5432."]],
  ["ECONNREFUSED", ["CONNECTION_REFUSED", "The staging host refused the PostgreSQL connection on the configured port."]],
  ["EHOSTUNREACH", ["NETWORK", "The staging host is unreachable from this machine."]],
  ["ENETUNREACH", ["NETWORK", "The staging network is unreachable from this machine."]],
  ["ECONNRESET", ["NETWORK", "The network connection closed before PostgreSQL completed its response."]],
  ["ERR_TLS_CERT_ALTNAME_INVALID", ["TLS_NAME", "The TLS certificate name does not match the staging DNS hostname."]],
  ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", ["TLS_CA", "TLS certificate chain could not be verified with the configured CA file."]],
  ["UNABLE_TO_GET_ISSUER_CERT", ["TLS_CA", "TLS certificate issuer could not be verified with the configured CA file."]],
  ["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", ["TLS_CA", "TLS certificate issuer is missing from the configured CA file."]],
  ["SELF_SIGNED_CERT_IN_CHAIN", ["TLS_CA", "TLS certificate chain is not trusted by the configured CA file."]],
  ["DEPTH_ZERO_SELF_SIGNED_CERT", ["TLS_CA", "TLS certificate is not trusted by the configured CA file."]],
  ["CERT_SIGNATURE_FAILURE", ["TLS_CA", "TLS certificate signature validation failed."]],
  ["CERT_HAS_EXPIRED", ["TLS_CA", "The staging TLS certificate has expired."]],
  ["CERT_NOT_YET_VALID", ["TLS_CA", "The staging TLS certificate is not yet valid."]],
  ["ERR_SSL_CERTIFICATE_VERIFY_FAILED", ["TLS_CA", "TLS certificate verification failed; check the staging CA file and certificate chain."]],
  ["ERR_TLS_HANDSHAKE_TIMEOUT", ["TLS_HANDSHAKE", "The TLS handshake timed out before PostgreSQL accepted the connection."]],
  ["ERR_SSL_WRONG_VERSION_NUMBER", ["TLS_HANDSHAKE", "TLS negotiation failed; verify the PostgreSQL endpoint and TLS configuration."]],
  ["ERR_SSL_UNSUPPORTED_PROTOCOL", ["TLS_HANDSHAKE", "The endpoint rejected the configured TLS protocol."]],
  ["ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION", ["TLS_HANDSHAKE", "The endpoint rejected the TLS protocol version."]],
  ["ERR_SSL_TLSV1_ALERT_UNKNOWN_CA", ["TLS_HANDSHAKE", "The endpoint rejected the certificate authority during TLS negotiation."]],
  ["ERR_SSL_TLSV1_ALERT_CERTIFICATE_UNKNOWN", ["TLS_HANDSHAKE", "The endpoint rejected the client TLS certificate negotiation."]],
  ["ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE", ["TLS_HANDSHAKE", "TLS handshake failed; verify the endpoint's PostgreSQL TLS requirements."]],
  ["28P01", ["AUTHENTICATION", "PostgreSQL rejected the runtime credentials."]],
  ["28000", ["AUTHENTICATION", "PostgreSQL rejected the role or authentication configuration."]],
  ["3D000", ["DATABASE_MISSING", "The requested staging database does not exist on this cluster."]],
  ["42501", ["PERMISSIONS", "The role executing this staging operation lacks a required PostgreSQL privilege."]],
  ["08001", ["CONNECTION", "PostgreSQL could not establish the requested connection."]],
  ["08004", ["CONNECTION", "The PostgreSQL server rejected the connection request."]],
  ["08006", ["CONNECTION", "The PostgreSQL connection failed before checks completed."]],
  ["08P01", ["CONNECTION", "The PostgreSQL endpoint returned an invalid connection protocol response."]],
]);

function errorCodes(error) {
  const pending = [error];
  const seen = new Set();
  const codes = [];
  while (pending.length && seen.size < 12) {
    const current = pending.shift();
    if (!current || (typeof current !== "object" && typeof current !== "function") || seen.has(current)) continue;
    seen.add(current);
    if (typeof current.code === "string") codes.push(current.code);
    if (current.cause) pending.push(current.cause);
    if (Array.isArray(current.errors)) pending.push(...current.errors);
    for (const key of ["originalError", "original", "error", "reason", "parent", "innerError"]) {
      if (current[key]) pending.push(current[key]);
    }
  }
  return codes;
}

export function formatStagingDatabaseDiagnostic(error, phase) {
  const initContext = error?.safeStagingInitContext;
  if (initContext && SAFE_INIT_ROLES.has(initContext.role) && SAFE_INIT_STAGES.has(initContext.stage)) {
    const migration = typeof initContext.migration === "string" && /^\d{10}_[a-z0-9][a-z0-9_-]*\.sql$/iu.test(initContext.migration)
      ? ` migration=${initContext.migration}` : "";
    const code = errorCodes(error).find((candidate) => /^[0-9A-Z]{5}$/u.test(candidate));
    if (error?.safeInitPolicyFailure === "baseline_marker_owner") {
      return `[PERMISSIONS] role=${initContext.role} stage=${initContext.stage}; baseline marker must be owned and writable by the migration role.`;
    }
    if (code === "42501") return `[PERMISSIONS] role=${initContext.role} stage=${initContext.stage}${migration} SQLSTATE=42501; database details suppressed.`;
    if (code) return `[STAGING_INIT] role=${initContext.role} stage=${initContext.stage}${migration} SQLSTATE=${code}; database details suppressed.`;
    return `[STAGING_INIT] role=${initContext.role} stage=${initContext.stage}${migration} failed; database details suppressed.`;
  }
  if (error?.safePermissionStep && SAFE_PERMISSION_STEPS.has(error.safePermissionStep)) {
    const role = error.safePermissionStep === "migration-baseline" ? "migration" : "administrative";
    return `[PERMISSIONS] PostgreSQL denied ${SAFE_PERMISSION_STEPS.get(error.safePermissionStep)} for the ${role} role (42501).`;
  }
  const localCategory = error?.safeDiagnosticCategory;
  if (localCategory === "PERMISSIONS") return "[PERMISSIONS] The staging role attributes or grants do not meet the required policy.";
  if (localCategory === "IDENTITY") return "[STAGING_GUARD] The connected database or role did not match the explicit staging target.";
  if (localCategory === "SCHEMA") return "[STAGING_CHECK] The staging schema does not match the expected application schema.";
  for (const code of errorCodes(error)) {
    const diagnostic = SAFE_DATABASE_DIAGNOSTICS.get(code);
    if (diagnostic) return `[${diagnostic[0]}] ${diagnostic[1]} (${code}).`;
  }
  if (error?.message === "timeout expired") {
    const [category, message] = SAFE_DATABASE_DIAGNOSTICS.get("TIMEOUT_EXPIRED");
    return `[${category}] ${message} (TIMEOUT_EXPIRED).`;
  }
  if (phase === "guard") return "[STAGING_GUARD] Staging target, explicit confirmation, or production-separation validation failed.";
  if (phase === "configuration") return "[CONFIGURATION] A required staging setting, credential, or CA file is missing or invalid.";
  if (phase === "dns") return "[DNS] DNS resolution failed for the staging hostname.";
  if (phase === "tcp") return "[TCP] TCP connection to the staging endpoint failed.";
  if (phase === "sslrequest") return "[TLS_HANDSHAKE] PostgreSQL SSLRequest was rejected or returned an invalid response.";
  if (phase === "tls") return "[TLS_HANDSHAKE] TLS handshake or certificate verification failed.";
  if (phase === "authentication") return "[AUTHENTICATION] PostgreSQL driver connection failed; inspect earlier transport stages and runtime credentials.";
  if (phase === "sql") return "[STAGING_CHECK] Read-only PostgreSQL identity or SELECT verification failed.";
  if (phase === "connection") return "[CONNECTION] Connection failed with an unclassified transport error; no connection details were exposed.";
  if (phase === "internal") return "[STAGING_CHECK] A staging identity, permission, schema, or internal safety check failed.";
  return "[STAGING_OPERATION] The staging operation failed; diagnostic details were suppressed.";
}

function roleName(name, label) {
  if (typeof name !== "string" || !/^[a-z][a-z0-9_]{2,62}$/u.test(name)) throw new Error(`${label} must be a lowercase SQL role identifier.`);
  return name;
}

function quoteIdentifier(value) { return `"${value.replaceAll('"', '""')}"`; }

export function stagingBaselineDigest(schemaSql) {
  if (typeof schemaSql !== "string") throw new Error("Staging baseline SQL must be text.");
  const canonicalSql = schemaSql.replace(/\r\n?/gu, "\n");
  return createHash("sha256").update(canonicalSql, "utf8").digest("hex");
}

function stagingCheckError(message, category = "SCHEMA") {
  const error = new Error(message);
  error.safeDiagnosticCategory = category;
  return error;
}

function expectedConfig(env) {
  const target = assertStagingTarget(env, { requireOperation: true });
  const caFile = env.STAGING_DB_CA_FILE;
  if (typeof caFile !== "string" || !caFile) throw new Error("STAGING_DB_CA_FILE is required.");
  return { ...target, caFile };
}

export function createStagingPoolConfig(env, roleKind) {
  const target = expectedConfig(env);
  const role = roleKind === "admin"
    ? [env.STAGING_DB_ADMIN_USER, env.STAGING_DB_ADMIN_PASSWORD]
    : roleKind === "migrator"
      ? [env.STAGING_DB_MIGRATOR_ROLE, env.STAGING_DB_MIGRATOR_PASSWORD]
      : [env.STAGING_DB_RUNTIME_ROLE, env.STAGING_DB_RUNTIME_PASSWORD];
  if (!role[0] || !role[1]) throw new Error(`Staging ${roleKind} credentials are required.`);
  return {
    host: target.host,
    port: target.port,
    database: target.database,
    user: role[0],
    password: role[1],
    ssl: { ca: env.STAGING_DB_CA_CONTENT, rejectUnauthorized: true, servername: target.host },
    max: 1,
    connectionTimeoutMillis: 5000,
  };
}

async function assertConnectedTarget(client, expected, role, initOptions = null) {
  const validate = (result) => {
    if (result.rows[0]?.database !== expected.database || result.rows[0]?.role !== role) {
      const error = stagingCheckError("Connected PostgreSQL identity differs from the explicitly configured staging target or role.", "IDENTITY");
      throw error;
    }
  };
  if (initOptions) {
    return runInitStep(client, "SELECT current_database() AS database, current_user AS role", [], {
      role: initOptions.role,
      stage: "target_identity",
      onProgress: initOptions.onProgress,
      validate,
    });
  }
  const result = await client.query("SELECT current_database() AS database, current_user AS role");
  validate(result);
}

async function validateDedicatedRole(client, name, label, query = (sql, params) => client.query(sql, params)) {
  const role = roleName(name, label);
  const roleRow = await query("SELECT rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolinherit FROM pg_roles WHERE rolname = $1", [role]);
  if (roleRow.rowCount === 0) throw new Error(`${label} must be provisioned by the owner before running staging initialization.`);
  const current = roleRow.rows[0];
  if (!current.rolcanlogin || current.rolsuper || current.rolbypassrls || current.rolcreatedb || current.rolcreaterole) {
    throw new Error(`${label} has unsafe role attributes; refusing to alter an existing role.`);
  }
  const memberships = await query(`
    SELECT parent.rolname
    FROM pg_auth_members membership
    JOIN pg_roles parent ON parent.oid = membership.roleid
    JOIN pg_roles member ON member.oid = membership.member
    WHERE member.rolname = $1
  `, [role]);
  if (memberships.rowCount) throw new Error(`${label} must not inherit or assume other roles.`);
  return role;
}

async function withAdvisoryLock(pool, callback, { role, onProgress } = {}) {
  const initRole = role ?? "migration";
  let client;
  try { client = await pool.connect(); }
  catch (cause) {
    reportInitProgress(onProgress, "FAIL", initRole, "advisory_lock");
    const error = new Error("Could not acquire a staging database client.", { cause });
    const code = errorCodes(cause).find((candidate) => /^[0-9A-Z]{5}$/u.test(candidate));
    if (code) error.code = code;
    error.safeStagingInitContext = safeInitContext(initRole, "advisory_lock");
    throw error;
  }
  let acquired = false;
  let destroy = false;
  try {
    await runInitStep(client, STAGING_ADVISORY_LOCK_SQL, [], { role: initRole, stage: "advisory_lock", onProgress });
    acquired = true;
    return await callback(client, () => { destroy = true; });
  } catch (error) {
    if (error?.destroyClient) destroy = true;
    throw error;
  } finally {
    if (acquired) {
      try { await client.query(STAGING_ADVISORY_UNLOCK_SQL); }
      catch { destroy = true; reportInitProgress(onProgress, "FAIL", initRole, "advisory_lock"); }
    }
    client.release(destroy);
  }
}

async function validateInitRole(client, name, label, stage, onProgress) {
  reportInitProgress(onProgress, "START", "administrative", stage);
  try {
    await validateDedicatedRole(client, name, label);
    reportInitProgress(onProgress, "PASS", "administrative", stage);
  } catch (cause) {
    reportInitProgress(onProgress, "FAIL", "administrative", stage);
    const code = errorCodes(cause).find((candidate) => /^[0-9A-Z]{5}$/u.test(candidate));
    const error = new Error("A staging role validation step failed.", { cause });
    if (code) error.code = code;
    error.safeStagingInitContext = safeInitContext("administrative", stage);
    throw error;
  }
}

export async function provisionStagingRoles(adminPool, env, target, onProgress) {
  const adminUser = roleName(env.STAGING_DB_ADMIN_USER, "STAGING_DB_ADMIN_USER");
  const migrator = roleName(env.STAGING_DB_MIGRATOR_ROLE, "STAGING_DB_MIGRATOR_ROLE");
  const runtime = roleName(env.STAGING_DB_RUNTIME_ROLE, "STAGING_DB_RUNTIME_ROLE");
  if (new Set([adminUser, migrator, runtime]).size !== 3) throw new Error("Staging admin, migration, and runtime roles must be distinct.");

  await withAdvisoryLock(adminPool, async (client) => {
    await assertConnectedTarget(client, target, adminUser, { role: "administrative", onProgress });
    await runInitStep(client, "BEGIN", [], { role: "administrative", stage: "begin", onProgress });
    try {
      await validateInitRole(client, migrator, "Staging migration role", "validate_migration_role", onProgress);
      await validateInitRole(client, runtime, "Staging runtime role", "validate_runtime_role", onProgress);
      const marker = await runInitStep(client, `
        SELECT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_class AS c
          JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
          WHERE n.nspname = 'two_staging_meta'
            AND c.relname = 'baseline_install'
            AND c.relkind IN ('r','p')
        ) AS marker_exists
      `, [], { role: "administrative", stage: "inspect_existing_schema", onProgress });
      const existing = await runInitStep(client, `
        SELECT EXISTS (
          SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S','f')
        ) AS has_objects
      `, [], { role: "administrative", stage: "inspect_existing_schema", onProgress });
      if (!marker.rows[0]?.marker_exists && existing.rows[0]?.has_objects) {
        reportInitProgress(onProgress, "FAIL", "administrative", "inspect_existing_schema");
        const error = new Error("Refusing staging role setup on a non-empty public schema without the verified baseline marker.");
        error.safeStagingInitContext = safeInitContext("administrative", "inspect_existing_schema");
        throw error;
      }
      const database = quoteIdentifier(STAGING_DB_NAME);
      const migrationIdentifier = quoteIdentifier(migrator);
      const runtimeIdentifier = quoteIdentifier(runtime);
      await runInitStep(client, `GRANT CONNECT ON DATABASE ${database} TO ${migrationIdentifier}, ${runtimeIdentifier}`, [], { role: "administrative", stage: "grant_database_connect", onProgress });
      await runInitStep(client, `REVOKE CREATE ON SCHEMA public FROM PUBLIC, ${runtimeIdentifier}`, [], { role: "administrative", stage: "revoke_runtime_schema_create", onProgress });
      await runInitStep(client, `GRANT USAGE, CREATE ON SCHEMA public TO ${migrationIdentifier}`, [], { role: "administrative", stage: "grant_migrator_schema_create", onProgress });
      await runInitStep(client, `GRANT USAGE ON SCHEMA public TO ${runtimeIdentifier}`, [], { role: "administrative", stage: "grant_runtime_schema_usage", onProgress });
      await runInitStep(client, "COMMIT", [], { role: "administrative", stage: "commit", onProgress });
    } catch (error) {
      try { await runInitStep(client, "ROLLBACK", [], { role: "administrative", stage: "rollback", onProgress }); } catch { error.destroyClient = true; }
      throw error;
    }
  }, { role: "administrative", onProgress });
  return { migrator, runtime };
}

async function ensureBaseline(client, schemaSql, migrator, runtime, markDestroy, onProgress) {
  const migratorId = quoteIdentifier(migrator);
  const step = (sql, params = [], stage) => runInitStep(client, sql, params, { role: "migration", stage, onProgress });
  await step("BEGIN", [], "begin");
  try {
    await step(`CREATE SCHEMA IF NOT EXISTS two_staging_meta AUTHORIZATION ${migratorId}`, [], "create_metadata_schema");
    await step(`REVOKE ALL ON SCHEMA two_staging_meta FROM PUBLIC, ${quoteIdentifier(runtime)}`, [], "restrict_metadata_schema");
    await step(`CREATE TABLE IF NOT EXISTS two_staging_meta.baseline_install (id INTEGER PRIMARY KEY CHECK (id = 1), schema_sha256 TEXT NOT NULL, installed_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`, [], "create_baseline_marker");
    await runInitStep(client, `
        SELECT pg_catalog.pg_get_userbyid(c.relowner) = current_user AS owned_by_migrator,
        has_table_privilege(c.oid, 'SELECT') AS can_select,
        has_table_privilege(c.oid, 'INSERT') AS can_insert
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'two_staging_meta' AND c.relname = 'baseline_install' AND c.relkind IN ('r','p')
    `, [], {
      role: "migration", stage: "verify_baseline_marker_owner", onProgress,
      validate: (result) => {
        if (!result.rows[0]?.owned_by_migrator || !result.rows[0]?.can_select || !result.rows[0]?.can_insert) {
          const error = new Error("The baseline marker must be owned and writable by the migration role.");
          error.safeInitPolicyFailure = "baseline_marker_owner";
          throw error;
        }
      },
    });
    const digest = stagingBaselineDigest(schemaSql);
    const marker = await runInitStep(client, "SELECT schema_sha256 FROM two_staging_meta.baseline_install WHERE id = 1", [], {
      role: "migration", stage: "read_baseline_marker", onProgress,
      validate: (result) => {
        if (result.rowCount && result.rows[0].schema_sha256 !== digest) throw new Error("The recorded staging schema baseline differs from the frozen staging bootstrap baseline.");
      },
    });
    if (!marker.rowCount) {
      await runInitStep(client, `
        SELECT EXISTS (
          SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S','f')
        ) AS has_objects
      `, [], {
        role: "migration", stage: "inspect_baseline_target", onProgress,
        validate: (result) => {
          if (result.rows[0]?.has_objects) throw new Error("Refusing to apply the initial baseline to a non-empty public schema.");
        },
      });
      await step(schemaSql, [], "apply_schema_baseline");
      // Commit the initial empty journal with the new baseline, never repair it on resume.
      await step(CREATE_MIGRATION_JOURNAL_SQL, [], "create_migration_journal");
      await step(`REVOKE ALL ON TABLE public.schema_migrations FROM ${quoteIdentifier(runtime)}`, [], "revoke_runtime_journal_access");
      await step("INSERT INTO two_staging_meta.baseline_install (id, schema_sha256) VALUES (1, $1)", [digest], "write_baseline_marker");
    } else {
      const journal = await step(`SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relname='schema_migrations' AND c.relkind IN ('r','p')
          AND c.relowner=current_user::regrole AND NOT c.relrowsecurity) AS journal_owned`, [], "inspect_baseline_target");
      if (journal.rows[0]?.journal_owned !== true) throw stagingCheckError("Existing baseline has no verified migration journal.");
    }
    await step("COMMIT", [], "commit");
  } catch (error) {
    try { await step("ROLLBACK", [], "rollback"); } catch { markDestroy(); }
    throw error;
  }
}

export function verifyStagingCandidate(manifest, baseline, migrations) {
  const versions = validateStagingMigrations(migrations);
  const names = Object.keys(manifest.sha256);
  if (manifest.baseline !== STAGING_BASELINE_SHA256 || stagingBaselineDigest(baseline) !== STAGING_BASELINE_SHA256 ||
      names.length !== versions.length ||
      migrations.some(({ version, sql }, i) => names[i] !== version ||
        stagingBaselineDigest(sql) !== manifest.sha256[version])) {
    throw stagingCheckError("Staging candidate differs from the reviewed SQL manifest.", "SCHEMA");
  }
  return versions;
}

async function grantReleaseAccess(client, runtime) {
  const role = quoteIdentifier(runtime);
  // Narrow the inherited table grants to the operations used by these endpoints.
  await client.query("REVOKE ALL ON public.account_deletion_requests, public.safety_reports, public.partner_blocks FROM " + role);
  await client.query("GRANT SELECT, INSERT (user_id) ON public.account_deletion_requests TO " + role);
  await client.query("GRANT SELECT, INSERT ON public.partner_blocks, public.safety_reports TO " + role);
  await client.query("GRANT UPDATE (notified_at) ON public.safety_reports TO " + role);
  await client.query("GRANT SELECT, INSERT, UPDATE, DELETE ON public.vehicles TO " + role);
  await client.query("GRANT SELECT, INSERT, DELETE ON public.vehicle_files TO " + role);
}

async function grantRuntimeAccess(client, migrator, runtime, onProgress) {
  const runtimeId = quoteIdentifier(runtime);
  const step = (sql, stage) => runInitStep(client, sql, [], { role: "migration", stage, onProgress });
  await step(`GRANT USAGE ON SCHEMA public TO ${runtimeId}`, "grant_runtime_table_access");
  await step(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${runtimeId}`, "grant_runtime_table_access");
  await step(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${runtimeId}`, "grant_runtime_sequence_access");
  await step(`REVOKE ALL ON TABLE schema_migrations FROM ${runtimeId}`, "revoke_runtime_journal_access");
  await step(`ALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdentifier(migrator)} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${runtimeId}`, "set_migrator_default_table_privileges");
  await step(`ALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdentifier(migrator)} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${runtimeId}`, "set_migrator_default_sequence_privileges");
  await step(`REVOKE CREATE ON SCHEMA public FROM ${runtimeId}`, "revoke_runtime_schema_create");
}

export async function initializeStagingDatabase({ adminPool, migrationPool, env, schemaSql, migrations, onProgress }) {
  const target = assertStagingTarget(env, { requireOperation: true });
  const { migrator, runtime } = await provisionStagingRoles(adminPool, env, target, onProgress);
  const versions = sortMigrationFiles(migrations.map((migration) => migration.version));
  const sortedMigrations = versions.map((version) => migrations.find((migration) => migration.version === version));
  const outcomes = await withAdvisoryLock(migrationPool, async (client, markDestroy) => {
    await assertConnectedTarget(client, target, migrator, { role: "migration", onProgress });
    await ensureBaseline(client, schemaSql, migrator, runtime, markDestroy, onProgress);
    let applied;
    try {
      applied = await runMigrationQueueOnClient(client, sortedMigrations, {
        requireJournal: true,
        onStep: (status, stage, migration) => reportInitProgress(onProgress, status, "migration", stage, migration),
      });
    }
    catch (error) { if (error?.destroyClient) markDestroy(); throw error; }
    await runInitStep(client, "BEGIN", [], { role: "migration", stage: "begin", onProgress });
    try {
      await grantRuntimeAccess(client, migrator, runtime, onProgress);
      if (versions.includes("2026121401_messenger_push.sql")) {
        if (versions.includes("2026122004_safety.sql")) await grantReleaseAccess(client, runtime);
        for (const sql of messagingRuntimeGrants(runtime)) await client.query(sql);
        await inspectRuntimeAccess(client, runtime, migrator);
      }
      await runInitStep(client, "COMMIT", [], { role: "migration", stage: "commit", onProgress });
    } catch (error) {
      try { await runInitStep(client, "ROLLBACK", [], { role: "migration", stage: "rollback", onProgress }); } catch { markDestroy(); }
      throw error;
    }
    return applied;
  }, { role: "migration", onProgress });
  return { target: target.database, outcomes };
}

/** Apply only the fixed, ordered migration queue to an already initialized staging database. */
export async function applyStagingMigrationQueue({ migrationPool, env, migrations }) {
  const target = assertStagingTarget(env, { requireOperation: true });
  const migrator = roleName(env.STAGING_DB_MIGRATOR_ROLE, "STAGING_DB_MIGRATOR_ROLE");
  const runtime = roleName(env.STAGING_DB_RUNTIME_ROLE, "STAGING_DB_RUNTIME_ROLE");
  if (migrator === runtime) throw new Error("Staging runtime and migration roles must be distinct.");

  const versions = validateStagingMigrations(migrations);
  const sortedMigrations = versions.map((version) => migrations.find((migration) => migration.version === version));
  const outcomes = await withAdvisoryLock(migrationPool, async (client, markDestroy) => {
    await assertConnectedTarget(client, target, migrator);
    await validateDedicatedRole(client, migrator, "Staging migration role");
    await validateDedicatedRole(client, runtime, "Staging runtime role");

    const privileges = await client.query(`
      SELECT
        has_database_privilege($1, current_database(), 'CONNECT') AS migrator_can_connect,
        has_database_privilege($1, current_database(), 'CREATE') AS migrator_can_create_schema,
        has_schema_privilege($1, 'public', 'USAGE') AS migrator_can_use,
        has_schema_privilege($1, 'public', 'CREATE') AS migrator_can_create,
        has_database_privilege($2, current_database(), 'CONNECT') AS runtime_can_connect,
        has_schema_privilege($2, 'public', 'USAGE') AS runtime_can_use,
        has_schema_privilege($2, 'public', 'CREATE') AS runtime_can_create,
        pg_has_role($2, $1, 'MEMBER') AS runtime_can_assume_migrator,
        NOT EXISTS (
          SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r','p')
            AND c.relowner <> (SELECT oid FROM pg_roles WHERE rolname = $1)
        ) AS migrator_owns_all_tables,
        EXISTS (
          SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = $2)
        ) AS runtime_owns_tables
    `, [migrator, runtime]);
    const grantState = privileges.rows[0];
    if (!grantState?.migrator_can_connect || !grantState.migrator_can_use || !grantState.migrator_can_create ||
        !grantState.runtime_can_connect || !grantState.runtime_can_use || grantState.runtime_can_create ||
        grantState.runtime_can_assume_migrator || grantState.runtime_owns_tables || !grantState.migrator_owns_all_tables) {
      throw stagingCheckError("Staging roles do not have the required isolated migration and runtime grants.", "PERMISSIONS");
    }

    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    let ledger;
    try {
      ledger = await inspectStagingLedger(client, target, migrator, versions, migrator);
    } finally {
      try { await client.query("ROLLBACK"); } catch (error) { markDestroy(); throw error; }
    }
    if (!ledger.baselineVerified || !ledger.versionsKnown || !ledger.pendingMigrationVersions) {
      throw stagingCheckError("The staging baseline marker or migration journal is missing or inconsistent. Refusing queue-only migration.", "SCHEMA");
    }
    if (ledger.pendingMigrationVersions.includes("2026121301_messaging_membership.sql") && !grantState.migrator_can_create_schema) {
      throw stagingCheckError("The reviewed migration role cannot create the messaging schema.", "PERMISSIONS");
    }
    // The shared runner uses unqualified names. Refuse a shadow journal on the search path.
    const resolved = await client.query("SELECT 'schema_migrations'::regclass = 'public.schema_migrations'::regclass AS verified");
    if (resolved.rows[0]?.verified !== true) throw stagingCheckError("Journal resolution mismatch.", "SCHEMA");

    let applied;
    try { applied = await runMigrationQueueOnClient(client, sortedMigrations, { requireJournal: true }); }
    catch (error) { if (error?.destroyClient) markDestroy(); throw error; }
    await client.query("BEGIN");
    try {
      // Never re-grant ALL public tables or default privileges on a running database.
      if (versions.includes("2026121401_messenger_push.sql")) {
        if (versions.includes("2026122004_safety.sql")) await grantReleaseAccess(client, runtime);
        for (const sql of messagingRuntimeGrants(runtime)) await client.query(sql);
        await inspectRuntimeAccess(client, runtime, migrator);
      }
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { markDestroy(); }
      throw error;
    }
    return applied;
  });
  return { target: target.database, outcomes };
}

export async function checkStagingConnection(client, target, runtimeRole) {
  const result = await client.query("SELECT current_database() AS database, current_user AS role, 1 AS one");
  if (result.rows[0]?.database !== target.database || result.rows[0]?.role !== runtimeRole || result.rows[0]?.one !== 1) {
    throw stagingCheckError("Staging connection identity check failed.", "IDENTITY");
  }
  return { database: target.database, connected: true, selectOne: true };
}

export async function checkStagingPermissions(client, target, runtimeRole, migrationRole) {
  await assertConnectedTarget(client, target, runtimeRole);
  const role = await client.query(`
    SELECT r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole,
      EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid) AS has_memberships,
      EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND c.relowner = r.oid) AS owns_tables
    FROM pg_roles r WHERE r.rolname = $1
  `, [runtimeRole]);
  const current = role.rows[0];
  if (!current || current.rolsuper || current.rolbypassrls || current.rolcreatedb || current.rolcreaterole || current.has_memberships || current.owns_tables) {
    throw stagingCheckError("Staging runtime role has unsafe attributes, memberships, or table ownership.", "PERMISSIONS");
  }
  const migration = await client.query("SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = $1", [migrationRole]);
  const m = migration.rows[0];
  if (!m || m.rolsuper || m.rolbypassrls || m.rolcreatedb || m.rolcreaterole) throw stagingCheckError("Staging migration role has unsafe attributes.", "PERMISSIONS");
  const migrationMemberships = await client.query("SELECT 1 FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = $1) LIMIT 1", [migrationRole]);
  if (migrationMemberships.rowCount) throw stagingCheckError("Staging migration role must not be a member of other roles.", "PERMISSIONS");
  const migrationOwnership = await client.query(`
    SELECT count(*)::int AS table_count,
      count(*) FILTER (WHERE c.relowner = migration.oid)::int AS owned_table_count
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN pg_roles migration
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND migration.rolname = $1
  `, [migrationRole]);
  const ownership = migrationOwnership.rows[0];
  if (!ownership || Number(ownership.owned_table_count) !== Number(ownership.table_count)) {
    throw stagingCheckError("Staging migration role must own every table in the public application schema.", "PERMISSIONS");
  }
  const grants = await client.query(`SELECT has_schema_privilege($1, 'public', 'CREATE') AS can_create, pg_has_role($1, $2, 'MEMBER') AS can_assume_migrator`, [runtimeRole, migrationRole]);
  if (grants.rows[0]?.can_create || grants.rows[0]?.can_assume_migrator) throw stagingCheckError("Staging runtime role can create schema objects or assume the migration role.", "PERMISSIONS");
  const marker = await client.query(`
    WITH marker AS (
      SELECT c.oid, c.relowner
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'two_staging_meta' AND c.relname = 'baseline_install' AND c.relkind IN ('r','p')
    )
    SELECT EXISTS (SELECT 1 FROM marker) AS marker_exists,
      EXISTS (
        SELECT 1 FROM marker WHERE relowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)
      ) AS marker_owned_by_migrator,
      COALESCE((SELECT has_table_privilege($1, oid, 'SELECT') FROM marker), false) AS migrator_can_read_marker,
      COALESCE((SELECT has_table_privilege($1, oid, 'INSERT') FROM marker), false) AS migrator_can_write_marker
  `, [migrationRole]);
  const markerState = marker.rows[0];
  if (markerState?.marker_exists && (!markerState.marker_owned_by_migrator || !markerState.migrator_can_read_marker || !markerState.migrator_can_write_marker)) {
    throw stagingCheckError("The baseline marker is not owned and writable by the staging migration role.", "PERMISSIONS");
  }
  return {
    runtimeSafe: true,
    migrationRoleSafe: true,
    runtimeOwnsTables: false,
    migrationOwnsAllTables: true,
    baselineMarkerExists: Boolean(markerState?.marker_exists),
    baselineMarkerOwnedByMigrationRole: Boolean(markerState?.marker_owned_by_migrator),
    migrationRoleCanReadBaselineMarker: Boolean(markerState?.migrator_can_read_marker),
    migrationRoleCanWriteBaselineMarker: Boolean(markerState?.migrator_can_write_marker),
  };
}

export async function checkStagingSchema(client, target, runtimeRole, migrationRole) {
  await assertConnectedTarget(client, target, runtimeRole);
  const expectedColumns = {
    users: ["id", "email", "password_hash", "email_verified_at"],
    profiles: ["user_id", "display_name", "avatar_url", "avatar_key", "birthday", "birthday_visibility", "gender", "city"],
    couples: ["id", "name", "cover_photo_id"],
    couple_members: ["couple_id", "user_id", "role"],
    couple_invites: ["id", "couple_id", "code_hash", "link_token_hash", "created_by", "expires_at", "redeemed_at"],
    sessions: ["user_id", "token_hash", "expires_at"],
    email_verification_tokens: ["user_id", "token_hash", "expires_at"],
    password_reset_tokens: ["user_id", "token_hash", "expires_at", "used_at"],
    rate_limits: ["key_hash", "window_started_at", "hits"],
    couple_entries: ["id", "couple_id", "kind", "title", "created_by", "collection_category", "calendar_event_id", "sort_order", "details", "shopping_list_id", "task_list_id", "trip_id"],
    couple_shopping_lists: ["id", "couple_id", "name", "created_by", "created_at", "updated_at"],
    couple_task_lists: ["id", "couple_id", "name", "created_by", "created_at", "updated_at"],
    couple_habit_completions: ["id", "couple_id", "habit_id", "user_id", "completion_date", "created_at"],
    couple_photos: ["id", "couple_id", "entry_id", "calendar_event_id", "album_id", "sort_order", "object_key", "thumbnail_key", "visibility", "owner_user_id", "content_type", "byte_size", "is_favorite", "created_by"],
    couple_albums: ["id", "couple_id", "title", "description", "starts_on", "ends_on", "cover_photo_id", "calendar_event_id", "trip_id", "visibility", "owner_user_id", "created_by"],
    couple_album_photos: ["couple_id", "album_id", "photo_id", "sort_order", "created_at"],
    couple_photo_calendar_links: ["couple_id", "photo_id", "calendar_event_id", "occurrence_start", "created_by", "created_at"],
    couple_photo_uploads: ["id", "couple_id", "user_id", "pending_key", "declared_type", "visibility", "album_id", "entry_id", "calendar_event_id", "occurrence_start", "expires_at", "created_at"],
    object_storage_deletions: ["object_key", "attempts", "next_attempt_at"],
    user_preferences: ["id", "user_id", "category_key", "category_label", "answer", "visibility"],
    wishlist_items: ["id", "owner_user_id", "title", "url", "description", "image_key", "price", "currency", "priority", "category", "status", "visibility"],
    wishlist_surprises: ["id", "wishlist_item_id", "planner_user_id"],
    relationship_dates: ["id", "couple_id", "kind", "title", "event_date", "show_in_calendar", "show_on_home", "sensitive"],
    couple_children: ["id", "couple_id", "display_name", "birthday", "show_in_calendar"],
    vehicles: ["id", "owner_user_id", "couple_id", "make", "model", "osago", "kasko", "service", "revision", "created_at", "updated_at"],
    calendar_events: ["id", "owner_user_id", "couple_id", "title", "description", "category", "starts_at", "ends_at", "all_day", "location", "url", "recurrence", "reminders", "visibility", "time_zone", "trip_id"],
    couple_trips: ["id", "couple_id", "source_entry_id", "title", "country", "cities", "starts_on", "ends_on", "description", "status", "cover_photo_id", "created_by"],
    trip_itinerary_items: ["id", "couple_id", "trip_id", "place_entry_id", "trip_date", "title", "starts_at", "location", "description", "url", "sort_order", "completed", "calendar_event_id", "created_by"],
    trip_booking_attachments: ["id", "couple_id", "trip_id", "booking_id", "file_name", "content_type", "byte_size", "object_key", "created_by"],
    trip_bookings: ["departure", "arrival", "status", "id", "couple_id", "trip_id", "booking_type", "title", "starts_at", "ends_at", "address", "reference", "amount", "currency", "url", "comment", "created_by"],
    trip_packing_items: ["id", "couple_id", "trip_id", "category", "title", "quantity", "assignee_id", "ready", "sort_order", "created_by"],
    couple_finance_categories: ["id", "couple_id", "name", "created_by", "created_at"],
    couple_finance_expenses: ["id", "couple_id", "trip_id", "title", "amount", "currency", "category", "paid_on", "paid_by", "split_method", "comment", "created_by"],
    couple_finance_expense_splits: ["id", "couple_id", "expense_id", "user_id", "amount", "share_basis_points", "created_at"],
    couple_finance_settlements: ["id", "couple_id", "from_user_id", "to_user_id", "amount", "currency", "settled_on", "note", "created_by"],
    couple_finance_budgets: ["id", "couple_id", "trip_id", "name", "category", "amount", "currency", "starts_on", "ends_on", "created_by"],
    calendar_event_exceptions: ["event_id", "occurrence_start", "created_by", "override"],
    user_notification_settings: ["user_id", "events_enabled", "messages_enabled", "message_sounds", "birthdays_enabled", "anniversaries_enabled", "travel_enabled", "tasks_enabled", "time_zone", "quiet_hours_start", "quiet_hours_end", "updated_at"],
    user_notifications: ["id", "owner_user_id", "dedupe_key", "kind", "title", "body", "calendar_event_id", "entry_id", "target_date", "created_at", "read_at"],
    user_push_subscriptions: ["session_id", "id", "user_id", "endpoint_hash", "encrypted_subscription", "encryption_iv", "encryption_tag", "created_at", "updated_at"],
    notification_user_queue: ["user_id", "next_run_at", "lease_until", "lease_token", "failures", "updated_at"],
    notification_delivery_outbox: ["id", "user_id", "subscription_id", "delivery_key", "kind", "scheduled_at", "next_attempt_at", "attempts", "lease_until", "lease_token", "delivered_at", "dead_at", "last_status", "created_at", "updated_at"],
  };
  const columns = await client.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'");
  const available = new Set(columns.rows.map(({ table_name, column_name }) => `${table_name}.${column_name}`));
  const missing = [];
  for (const [table, names] of Object.entries(expectedColumns)) for (const column of names) if (!available.has(`${table}.${column}`)) missing.push(`${table}.${column}`);
  if (missing.length) throw new Error(`Staging schema is incomplete (${missing.length} required columns missing).`);
  // Minimum application operations. INSERT ... ON CONFLICT and locking reads also require UPDATE.
  const tableAccess = await client.query(`
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname=ANY($1::text[])
      AND has_table_privilege($2,c.oid,'SELECT') AND has_table_privilege($2,c.oid,'INSERT')
      AND (c.relname=ANY($3::text[]) OR has_table_privilege($2,c.oid,'UPDATE'))
      AND (c.relname=ANY($4::text[]) OR has_table_privilege($2,c.oid,'DELETE'))`,
    [Object.keys(expectedColumns), runtimeRole,
      ["couple_habit_completions", "couple_photo_calendar_links", "couple_finance_expense_splits",
        "couple_finance_settlements", "trip_booking_attachments", "wishlist_surprises"],
      ["profiles", "users", "relationship_dates", "user_notification_settings", "user_notifications"]]);
  if (tableAccess.rowCount !== Object.keys(expectedColumns).length) throw stagingCheckError("Public table privileges incomplete.", "PERMISSIONS");
  const guards = await client.query(`
    SELECT t.tgname, p.proname, p.prosrc FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
    JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND t.tgenabled IN ('O','A') AND NOT t.tgisinternal
      AND p.pronamespace=n.oid AND p.proowner=(SELECT oid FROM pg_roles WHERE rolname=$1)
      AND (c.relname,t.tgname) IN (
        ('couple_members','couple_members_limit'),
        ('couple_finance_expenses','couple_finance_expense_member_guard'),
        ('couple_finance_expense_splits','couple_finance_split_member_guard'),
        ('couple_finance_settlements','couple_finance_settlement_member_guard'))`, [migrationRole]);
  if (guards.rowCount !== 4 || guards.rows.some(({ tgname, proname, prosrc }) =>
    proname !== (tgname === "couple_members_limit" ? "enforce_couple_member_limit" : "two_validate_finance_member_scope") ||
    !prosrc.includes("pg_advisory_xact_lock(hashtextextended(NEW.couple_id::text,340))") || /FOR KEY SHARE/iu.test(prosrc))) {
    throw stagingCheckError("Staging membership guards do not match the candidate.", "SCHEMA");
  }
  const collectionConstraints = await client.query(`SELECT tbl.relname AS table_name, c.contype, c.convalidated, pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c JOIN pg_class tbl ON tbl.oid=c.conrelid JOIN pg_namespace ns ON ns.oid=tbl.relnamespace
    WHERE ns.nspname='public' AND tbl.relname = ANY($1::text[])`, [["couple_entries", "couple_shopping_lists", "couple_task_lists", "couple_habit_completions", "couple_trips", "trip_itinerary_items", "trip_bookings", "trip_packing_items", "couple_finance_categories", "couple_finance_expenses", "couple_finance_expense_splits", "couple_finance_settlements", "couple_finance_budgets"]]);
  const collectionDefinitions = collectionConstraints.rows.filter((row) => row.convalidated).map((row) => `${row.table_name}:${row.contype}:${row.definition}`.toLowerCase().replace(/\s+/gu, " "));
  const requiredCollectionConstraints = [
    [/couple_entries:u:unique \(couple_id, id\)/u, "pair-scoped collection entry key"],
    [/couple_entries:f:foreign key \(couple_id, shopping_list_id\) references (?:public\.)?couple_shopping_lists\(couple_id, id\) on delete set null \(shopping_list_id\)/u, "pair-scoped shopping list reference"],
    [/couple_entries:f:foreign key \(couple_id, task_list_id\) references (?:public\.)?couple_task_lists\(couple_id, id\) on delete set null \(task_list_id\)/u, "pair-scoped task list reference"],
    [/couple_shopping_lists:u:unique \(couple_id, id\)/u, "pair-scoped shopping list key"],
    [/couple_task_lists:u:unique \(couple_id, id\)/u, "pair-scoped task list key"],
    [/couple_task_lists:p:primary key \(id\)/u, "task list primary key"],
    [/couple_task_lists:f:foreign key \(couple_id\) references (?:public\.)?couples\(id\) on delete cascade/u, "task list couple ownership"],
    [/couple_task_lists:c:check .*char_length\(btrim\(name\)\).*100/u, "task list name bounds"],
    [/couple_habit_completions:u:unique \(habit_id, user_id, completion_date\)/u, "unique member habit completion per day"],
    [/couple_habit_completions:f:foreign key \(couple_id, habit_id\) references (?:public\.)?couple_entries\(couple_id, id\) on delete cascade/u, "habit entry couple scope"],
    [/couple_habit_completions:f:foreign key \(couple_id, user_id\) references (?:public\.)?couple_members\(couple_id, user_id\) on delete cascade/u, "habit member couple scope"],
    [/couple_trips:p:primary key \(id\)/u, "trip primary key"],
    [/trip_itinerary_items:f:foreign key \(couple_id, trip_id\) references (?:public\.)?couple_trips\(couple_id, id\) on delete cascade/u, "itinerary pair scope"],
    [/trip_bookings:f:foreign key \(couple_id, trip_id\) references (?:public\.)?couple_trips\(couple_id, id\) on delete cascade/u, "booking pair scope"],
    [/trip_packing_items:f:foreign key \(couple_id, trip_id\) references (?:public\.)?couple_trips\(couple_id, id\) on delete cascade/u, "packing pair scope"],
    [/couple_finance_expenses:f:foreign key \(couple_id, trip_id\) references (?:public\.)?couple_trips\(couple_id, id\) on delete set null \(trip_id\)/u, "trip expense pair scope"],
    [/couple_finance_expense_splits:f:foreign key \(couple_id, expense_id\) references (?:public\.)?couple_finance_expenses\(couple_id, id\) on delete cascade/u, "expense split pair scope"],
    [/couple_finance_budgets:f:foreign key \(couple_id, trip_id\) references (?:public\.)?couple_trips\(couple_id, id\) on delete set null \(trip_id\)/u, "trip budget pair scope"],
  ];
  for (const [pattern, name] of requiredCollectionConstraints) if (!collectionDefinitions.some((definition) => pattern.test(definition))) missing.push(name);
  const taskListIndexes = await client.query(
    "SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public' AND indexname = ANY($1::text[])",
    [["couple_task_lists_name_ci_unique", "couple_entries_task_list_order_idx"]]
  );
  const taskListIndexDefinitions = new Map(taskListIndexes.rows.map((row) => [row.indexname, String(row.indexdef).toLowerCase().replace(/\s+/gu, " ")]));
  if (!/create unique index .* on public\.couple_task_lists using btree \(couple_id, lower\(name\)\)/u.test(taskListIndexDefinitions.get("couple_task_lists_name_ci_unique") ?? "")) missing.push("case-insensitive couple task list index");
  if (!/create index .* on public\.couple_entries using btree \(couple_id, task_list_id, starts_at, completed_at, created_at desc\).*where \(kind = 'collection'::text\).*collection_category = 'task'::text/u.test(taskListIndexDefinitions.get("couple_entries_task_list_order_idx") ?? "")) missing.push("couple task entry ordering index");
  const tripFinanceIndexNames = [
    "couple_trips_source_entry_unique", "couple_trips_dates_idx", "calendar_events_trip_unique", "couple_albums_trip_unique",
    "couple_entries_trip_tasks_idx", "trip_itinerary_order_idx", "trip_bookings_trip_dates_idx", "trip_packing_order_idx",
    "couple_finance_categories_name_ci_unique", "couple_finance_expenses_period_idx", "couple_finance_expenses_trip_idx",
    "couple_finance_splits_member_idx", "couple_finance_settlements_member_idx", "couple_finance_budgets_active_idx", "couple_finance_budgets_trip_idx",
  ];
  const tripFinanceIndexes = await client.query(`SELECT i.relname AS indexname,ix.indisvalid,ix.indisready,ix.indisunique
    FROM pg_index ix JOIN pg_class i ON i.oid=ix.indexrelid JOIN pg_namespace n ON n.oid=i.relnamespace
    WHERE n.nspname='public' AND i.relname=ANY($1::text[])`, [tripFinanceIndexNames]);
  const tripFinanceIndexMap = new Map(tripFinanceIndexes.rows.map((row) => [row.indexname, row]));
  for (const name of tripFinanceIndexNames) if (!tripFinanceIndexMap.get(name)?.indisvalid || !tripFinanceIndexMap.get(name)?.indisready) missing.push(`${name} valid index`);
  for (const name of ["couple_trips_source_entry_unique", "calendar_events_trip_unique", "couple_albums_trip_unique", "couple_finance_categories_name_ci_unique"]) {
    if (!tripFinanceIndexMap.get(name)?.indisunique) missing.push(`${name} unique index`);
  }
  const coverPhotoConstraint = await client.query(`SELECT convalidated, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE conrelid='public.couples'::regclass AND conname='couples_cover_photo_scope_fk' AND contype='f'`);
  if (!coverPhotoConstraint.rows.some((row) => row.convalidated && /FOREIGN KEY \(id, cover_photo_id\) REFERENCES (?:public\.)?couple_photos\(couple_id, id\) ON DELETE SET NULL \(cover_photo_id\)/iu.test(row.definition))) {
    throw new Error("Staging schema is missing the pair-scoped couple cover photo constraint.");
  }
  const memoriesConstraints = await client.query(`SELECT tbl.relname AS table_name,c.contype,c.convalidated,pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c JOIN pg_class tbl ON tbl.oid=c.conrelid JOIN pg_namespace ns ON ns.oid=tbl.relnamespace
    WHERE ns.nspname='public' AND tbl.relname=ANY($1::text[])`, [["couple_photos", "couple_albums", "couple_album_photos", "couple_photo_calendar_links", "couple_photo_uploads"]]);
  const memoriesDefinitions = memoriesConstraints.rows.filter((row) => row.convalidated).map((row) => `${row.table_name}:${row.contype}:${row.definition}`.toLowerCase().replace(/\s+/gu, " "));
  const requiredMemoriesConstraints = [
    [/couple_photos:c:check .*visibility.*private.*shared|couple_photos:c:check .*visibility.*shared.*private/u, "photo visibility constraint"],
    [/couple_photos:c:check .*visibility.*private.*owner_user_id.*not null/u, "private photo owner constraint"],
    [/couple_photos:c:check .*thumbnail_key.*couple_id.*thumbnails/u, "photo thumbnail pair scope"],
    [/couple_albums:c:check .*visibility.*private.*owner_user_id.*not null/u, "private album owner constraint"],
    [/couple_album_photos:p:primary key \(couple_id, album_id, photo_id\)/u, "multi-album composite key"],
    [/couple_album_photos:f:foreign key \(couple_id, photo_id\) references (?:public\.)?couple_photos\(couple_id, id\) on delete cascade/u, "multi-album photo pair scope"],
    [/couple_photo_calendar_links:f:foreign key \(couple_id, calendar_event_id\) references (?:public\.)?calendar_events\(couple_id, id\) on delete cascade/u, "calendar memory event pair scope"],
    [/couple_photo_uploads:f:foreign key \(couple_id, calendar_event_id\) references (?:public\.)?calendar_events\(couple_id, id\) on delete set null \(calendar_event_id\)/u, "pending upload event pair scope"],
  ];
  const missingMemoriesConstraints = requiredMemoriesConstraints.filter(([pattern]) => !memoriesDefinitions.some((definition) => pattern.test(definition))).map(([, name]) => name);
  if (missingMemoriesConstraints.length) throw new Error(`Staging memories constraints are incomplete (${missingMemoriesConstraints.length} required constraints missing).`);
  const memoriesIndexNames = ["couple_photos_visibility_owner_idx", "couple_albums_visibility_owner_idx", "couple_album_photos_order_idx", "couple_photo_calendar_series_unique", "couple_photo_calendar_occurrence_unique", "couple_photo_uploads_expiry_idx"];
  const memoriesIndexes = await client.query(`SELECT indexClass.relname AS indexname,pgIndex.indisvalid,pgIndex.indisready,pgIndex.indisunique
    FROM pg_index pgIndex JOIN pg_class indexClass ON indexClass.oid=pgIndex.indexrelid JOIN pg_namespace ns ON ns.oid=indexClass.relnamespace
    WHERE ns.nspname='public' AND indexClass.relname=ANY($1::text[])`, [memoriesIndexNames]);
  const memoriesIndexMap = new Map(memoriesIndexes.rows.map((row) => [row.indexname, row]));
  for (const name of memoriesIndexNames) if (!memoriesIndexMap.get(name)?.indisvalid || !memoriesIndexMap.get(name)?.indisready) throw new Error(`Staging memories index check failed (${name}).`);
  for (const name of ["couple_photo_calendar_series_unique", "couple_photo_calendar_occurrence_unique"]) if (!memoriesIndexMap.get(name)?.indisunique) throw new Error(`Staging memories unique index check failed (${name}).`);
  const notificationIndexNames = ["user_push_subscriptions_user_idx", "notification_user_queue_due_idx", "notification_user_queue_lease_idx", "notification_delivery_outbox_due_idx", "notification_delivery_outbox_lease_idx", "notification_delivery_outbox_user_idx"];
  const notificationIndexes = await client.query(`SELECT indexClass.relname AS indexname,pgIndex.indisvalid,pgIndex.indisready
    FROM pg_index pgIndex JOIN pg_class indexClass ON indexClass.oid=pgIndex.indexrelid JOIN pg_namespace ns ON ns.oid=indexClass.relnamespace
    WHERE ns.nspname='public' AND indexClass.relname=ANY($1::text[])`, [notificationIndexNames]);
  const notificationIndexMap = new Map(notificationIndexes.rows.map((row) => [row.indexname, row]));
  for (const name of notificationIndexNames) if (!notificationIndexMap.get(name)?.indisvalid || !notificationIndexMap.get(name)?.indisready) throw new Error(`Staging notification index check failed (${name}).`);
  const memoriesTriggers = await client.query(`SELECT tbl.relname AS table_name,t.tgname AS trigger_name,p.proname AS function_name,t.tgenabled
    FROM pg_trigger t JOIN pg_class tbl ON tbl.oid=t.tgrelid JOIN pg_namespace ns ON ns.oid=tbl.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE ns.nspname='public' AND t.tgname=ANY($1::text[]) AND NOT t.tgisinternal`, [["two_sync_legacy_photo_album", "two_sync_photo_album_from_legacy", "two_validate_photo_visibility", "two_validate_album_photo_link", "two_validate_photo_album_cover", "two_validate_photo_upload_scope", "two_validate_shared_photo_cover", "two_validate_shared_trip_cover"]]);
  const memoriesTriggerSet = new Set(memoriesTriggers.rows.filter((row) => row.tgenabled !== "D").map((row) => `${row.table_name}:${row.trigger_name}:${row.function_name}`));
  const requiredMemoriesTriggers = ["couple_album_photos:two_sync_legacy_photo_album:two_sync_legacy_photo_album", "couple_photos:two_sync_photo_album_from_legacy:two_sync_photo_album_from_legacy", "couple_photos:two_validate_photo_visibility:two_validate_photo_visibility", "couple_album_photos:two_validate_album_photo_link:two_validate_album_photo_link", "couple_albums:two_validate_photo_album_cover:two_validate_photo_album_cover", "couple_photo_uploads:two_validate_photo_upload_scope:two_validate_photo_upload_scope", "couples:two_validate_shared_photo_cover:two_validate_shared_photo_cover", "couple_trips:two_validate_shared_trip_cover:two_validate_shared_trip_cover"];
  const missingMemoriesTriggers = requiredMemoriesTriggers.filter((name) => !memoriesTriggerSet.has(name));
  if (missingMemoriesTriggers.length) throw new Error(`Staging memories triggers are incomplete (${missingMemoriesTriggers.length} required triggers missing).`);
  const expiredUploadsFunction = await client.query("SELECT to_regprocedure('public.two_enqueue_expired_photo_uploads()') IS NOT NULL AS exists");
  if (!expiredUploadsFunction.rows[0]?.exists) throw new Error("Staging schema is missing the expired photo upload cleanup function.");
  await checkStagingPermissions(client, target, runtimeRole, migrationRole);
  return { schemaCompatible: true, ledgerChecked: false, requiredTables: Object.keys(expectedColumns).length };
}

export async function checkStagingRls(client, target, runtimeRole, migrationRole) {
  await assertConnectedTarget(client, target, runtimeRole);
  const tableState = await client.query(`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname = ANY($1::text[])`, [RLS_TABLES]);
  const state = new Map(tableState.rows.map((row) => [row.relname, row]));
  const missing = RLS_TABLES.filter((name) => !state.get(name)?.relrowsecurity || !state.get(name)?.relforcerowsecurity);
  const policyRows = await client.query("SELECT tablename, policyname FROM pg_policies WHERE schemaname='public' AND tablename = ANY($1::text[])", [RLS_TABLES]);
  const policySet = new Set(policyRows.rows.map((row) => `${row.tablename}.${row.policyname}`));
  const expectedPolicies = [
    "profiles.two_profiles_select", "profiles.two_profiles_insert", "profiles.two_profiles_update", "profiles.two_profiles_delete",
    "couples.two_couples_select", "couples.two_couples_insert", "couples.two_couples_update", "couples.two_couples_delete",
    "couple_members.two_members_select", "couple_members.two_members_insert", "couple_members.two_members_update", "couple_members.two_members_delete",
    "couple_invites.two_invites_select", "couple_invites.two_invites_insert", "couple_invites.two_invites_update", "couple_invites.two_invites_delete",
    "couple_entries.two_entries_isolation", "couple_photos.two_photos_isolation", "couple_albums.two_couple_albums_access",
    "couple_album_photos.two_couple_album_photos_access", "couple_photo_calendar_links.two_photo_calendar_links_access",
    "couple_photo_uploads.two_photo_uploads_select", "couple_photo_uploads.two_photo_uploads_insert",
    "couple_photo_uploads.two_photo_uploads_update", "couple_photo_uploads.two_photo_uploads_delete",
    "couple_shopping_lists.two_couple_shopping_lists_access",
    "couple_task_lists.two_couple_task_lists_access",
    "couple_habit_completions.two_couple_habit_completions_select",
    "couple_habit_completions.two_couple_habit_completions_insert",
    "couple_habit_completions.two_couple_habit_completions_update",
    "couple_habit_completions.two_couple_habit_completions_delete",
    "object_storage_deletions.two_storage_deletions_select", "object_storage_deletions.two_storage_deletions_insert",
    "object_storage_deletions.two_storage_deletions_update", "object_storage_deletions.two_storage_deletions_delete",
    "user_preferences.two_preferences_select", "user_preferences.two_preferences_owner_write",
    "wishlist_items.two_wishlist_select", "wishlist_items.two_wishlist_owner_write",
    "wishlist_surprises.two_wishlist_surprises_planner",
    "relationship_dates.two_relationship_dates_isolation", "couple_children.two_children_isolation",
    "vehicles.two_vehicles_access", "vehicles.two_vehicles_creator",
    "user_notifications.two_vehicle_inbox_source", "notification_delivery_outbox.two_vehicle_delivery_protocol",
    "calendar_events.two_calendar_events_isolation",
    "calendar_events.two_calendar_events_partner_select",
    "calendar_event_exceptions.two_calendar_event_exceptions_access",
    "user_notification_settings.two_notification_settings_owner",
    "user_notifications.two_user_notifications_owner",
    "user_push_subscriptions.two_push_subscriptions_owner", "user_push_subscriptions.two_push_subscriptions_worker",
    "notification_user_queue.two_notification_user_queue_worker", "notification_user_queue.two_notification_user_queue_self_insert",
    "notification_delivery_outbox.two_notification_delivery_outbox_worker",
    "couple_trips.two_couple_trips_access", "trip_itinerary_items.two_trip_itinerary_access",
    "trip_booking_attachments.two_trip_booking_attachments_access", "trip_bookings.two_trip_bookings_access", "trip_packing_items.two_trip_packing_access",
    "couple_finance_categories.two_finance_categories_access", "couple_finance_expenses.two_finance_expenses_access",
    "couple_finance_expense_splits.two_finance_splits_access", "couple_finance_settlements.two_finance_settlements_access",
    "couple_finance_budgets.two_finance_budgets_access",
  ];
  for (const policy of expectedPolicies) if (!policySet.has(policy)) missing.push(policy);
  const trigger = await client.query(`SELECT t.tgname, p.proname, pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid WHERE n.nspname='public' AND c.relname='couple_members' AND t.tgname='couple_members_limit' AND NOT t.tgisinternal AND t.tgenabled <> 'D'`);
  if (!trigger.rows.some((row) => row.proname === "enforce_couple_member_limit" && /before insert or update of couple_id on (?:public\.)?couple_members/iu.test(row.definition))) missing.push("couple_members_limit trigger");
  if (missing.length) throw new Error(`Staging RLS check failed (${missing.length} policy/table/trigger checks).`);
  const safeRoles = await checkStagingPermissions(client, target, runtimeRole, migrationRole);
  const access = await inspectRuntimeAccess(client, runtimeRole, migrationRole);
  return { ...access, allPairTablesForced: true, policiesChecked: expectedPolicies.length, ...safeRoles };
}

export function validateStagingMigrations(migrations) {
  const versions = sortMigrationFiles(migrations.map((migration) => migration.version));
  if (versions.length === 0 || new Set(versions.map(name => name.slice(0, 10))).size !== versions.length || versions.some((version, index) => version !== migrations[index]?.version)) {
    throw new Error("Staging migration list must be non-empty and already sorted.");
  }
  for (const migration of migrations) if (typeof migration.sql !== "string" || !migration.sql.trim()) throw new Error("Staging migration SQL must be loaded from the fixed migrations directory.");
  return versions;
}
