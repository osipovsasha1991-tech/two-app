import { createHash } from "node:crypto";
import { runMigrationQueueOnClient, sortMigrationFiles } from "./migration-queue-core.mjs";
import { assertStagingTarget, STAGING_DB_NAME } from "../src/lib/staging-config-core.mjs";
import { classifyStagingDatabaseState, compareMigrationLedger } from "./staging-preflight-core.mjs";

export const STAGING_ADVISORY_LOCK_SQL = "SELECT pg_advisory_lock(hashtext('two-schema-migrations'))";
export const STAGING_ADVISORY_UNLOCK_SQL = "SELECT pg_advisory_unlock(hashtext('two-schema-migrations'))";
const RLS_TABLES = ["profiles", "couples", "couple_members", "couple_invites", "couple_entries", "couple_photos", "couple_albums", "object_storage_deletions", "user_preferences", "wishlist_items", "wishlist_surprises", "relationship_dates", "couple_children", "calendar_events", "calendar_event_exceptions", "user_notification_settings", "user_notifications"];
const SAFE_PERMISSION_STEPS = new Map([
  ["admin-grant-connect", "GRANT CONNECT on two_stage"],
  ["admin-revoke-runtime-create", "REVOKE CREATE from the runtime role on public"],
  ["admin-grant-migrator-create", "GRANT USAGE, CREATE to the migration role on public"],
  ["admin-grant-runtime-usage", "GRANT USAGE to the runtime role on public"],
  ["migration-baseline", "apply the schema baseline as the migration role"],
]);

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

function stagingCheckError(message, category = "SCHEMA") {
  const error = new Error(message);
  error.safeDiagnosticCategory = category;
  return error;
}

async function runPermissionStep(client, sql, safePermissionStep) {
  try {
    return await client.query(sql);
  } catch (error) {
    if (errorCodes(error).includes("42501")) {
      const safeError = new Error("A staging initialization privilege was denied.");
      safeError.code = "42501";
      safeError.safePermissionStep = safePermissionStep;
      throw safeError;
    }
    throw error;
  }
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

async function assertConnectedTarget(client, expected, role) {
  const result = await client.query("SELECT current_database() AS database, current_user AS role");
  if (result.rows[0]?.database !== expected.database || result.rows[0]?.role !== role) {
    throw stagingCheckError("Connected PostgreSQL identity differs from the explicitly configured staging target or role.", "IDENTITY");
  }
}

async function validateDedicatedRole(client, name, label) {
  const role = roleName(name, label);
  const roleRow = await client.query("SELECT rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolinherit FROM pg_roles WHERE rolname = $1", [role]);
  if (roleRow.rowCount === 0) throw new Error(`${label} must be provisioned by the owner before running staging initialization.`);
  const current = roleRow.rows[0];
  if (!current.rolcanlogin || current.rolsuper || current.rolbypassrls || current.rolcreatedb || current.rolcreaterole) {
    throw new Error(`${label} has unsafe role attributes; refusing to alter an existing role.`);
  }
  const memberships = await client.query(`
    SELECT parent.rolname
    FROM pg_auth_members membership
    JOIN pg_roles parent ON parent.oid = membership.roleid
    JOIN pg_roles member ON member.oid = membership.member
    WHERE member.rolname = $1
  `, [role]);
  if (memberships.rowCount) throw new Error(`${label} must not inherit or assume other roles.`);
  return role;
}

async function withAdvisoryLock(pool, callback) {
  const client = await pool.connect();
  let acquired = false;
  let destroy = false;
  try {
    await client.query(STAGING_ADVISORY_LOCK_SQL);
    acquired = true;
    return await callback(client, () => { destroy = true; });
  } catch (error) {
    if (error?.destroyClient) destroy = true;
    throw error;
  } finally {
    if (acquired) {
      try { await client.query(STAGING_ADVISORY_UNLOCK_SQL); }
      catch { destroy = true; }
    }
    client.release(destroy);
  }
}

export async function provisionStagingRoles(adminPool, env, target) {
  const adminUser = roleName(env.STAGING_DB_ADMIN_USER, "STAGING_DB_ADMIN_USER");
  const migrator = roleName(env.STAGING_DB_MIGRATOR_ROLE, "STAGING_DB_MIGRATOR_ROLE");
  const runtime = roleName(env.STAGING_DB_RUNTIME_ROLE, "STAGING_DB_RUNTIME_ROLE");
  if (new Set([adminUser, migrator, runtime]).size !== 3) throw new Error("Staging admin, migration, and runtime roles must be distinct.");

  await withAdvisoryLock(adminPool, async (client) => {
    await assertConnectedTarget(client, target, adminUser);
    await client.query("BEGIN");
    try {
      await validateDedicatedRole(client, migrator, "Staging migration role");
      await validateDedicatedRole(client, runtime, "Staging runtime role");
      const marker = await client.query("SELECT to_regclass('two_staging_meta.baseline_install') AS marker");
      const existing = await client.query(`
        SELECT EXISTS (
          SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S','f')
        ) AS has_objects
      `);
      if (!marker.rows[0]?.marker && existing.rows[0]?.has_objects) {
        throw new Error("Refusing staging role setup on a non-empty public schema without the verified baseline marker.");
      }
      const database = quoteIdentifier(STAGING_DB_NAME);
      const migrationIdentifier = quoteIdentifier(migrator);
      const runtimeIdentifier = quoteIdentifier(runtime);
      await runPermissionStep(client, `GRANT CONNECT ON DATABASE ${database} TO ${migrationIdentifier}, ${runtimeIdentifier}`, "admin-grant-connect");
      await runPermissionStep(client, `REVOKE CREATE ON SCHEMA public FROM PUBLIC, ${runtimeIdentifier}`, "admin-revoke-runtime-create");
      await runPermissionStep(client, `GRANT USAGE, CREATE ON SCHEMA public TO ${migrationIdentifier}`, "admin-grant-migrator-create");
      await runPermissionStep(client, `GRANT USAGE ON SCHEMA public TO ${runtimeIdentifier}`, "admin-grant-runtime-usage");
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { error.destroyClient = true; }
      throw error;
    }
  });
  return { migrator, runtime };
}

async function ensureBaseline(client, schemaSql, migrator, runtime, markDestroy) {
  const migratorId = quoteIdentifier(migrator);
  await client.query("BEGIN");
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS two_staging_meta AUTHORIZATION ${migratorId}`);
    await client.query(`REVOKE ALL ON SCHEMA two_staging_meta FROM PUBLIC, ${quoteIdentifier(runtime)}`);
    await client.query(`CREATE TABLE IF NOT EXISTS two_staging_meta.baseline_install (id INTEGER PRIMARY KEY CHECK (id = 1), schema_sha256 TEXT NOT NULL, installed_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    const digest = createHash("sha256").update(schemaSql).digest("hex");
    const marker = await client.query("SELECT schema_sha256 FROM two_staging_meta.baseline_install WHERE id = 1");
    if (marker.rowCount) {
      if (marker.rows[0].schema_sha256 !== digest) throw new Error("The recorded staging schema baseline differs from the reviewed local baseline.");
    } else {
      const existing = await client.query(`
        SELECT EXISTS (
          SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S','f')
        ) AS has_objects
      `);
      if (existing.rows[0]?.has_objects) throw new Error("Refusing to apply the initial baseline to a non-empty public schema.");
      try { await client.query(schemaSql); }
      catch (error) {
        if (errorCodes(error).includes("42501")) {
          const safeError = new Error("The migration role was denied a privilege while applying the schema baseline.");
          safeError.code = "42501";
          safeError.safePermissionStep = "migration-baseline";
          throw safeError;
        }
        throw error;
      }
      await client.query("INSERT INTO two_staging_meta.baseline_install (id, schema_sha256) VALUES (1, $1)", [digest]);
    }
    await client.query("COMMIT");
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { markDestroy(); }
    throw error;
  }
}

async function grantRuntimeAccess(client, migrator, runtime) {
  const runtimeId = quoteIdentifier(runtime);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${runtimeId}`);
  await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${runtimeId}`);
  await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${runtimeId}`);
  await client.query(`REVOKE ALL ON TABLE schema_migrations FROM ${runtimeId}`);
  await client.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdentifier(migrator)} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${runtimeId}`);
  await client.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdentifier(migrator)} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${runtimeId}`);
  await client.query(`REVOKE CREATE ON SCHEMA public FROM ${runtimeId}`);
}

export async function initializeStagingDatabase({ adminPool, migrationPool, env, schemaSql, migrations }) {
  const target = assertStagingTarget(env, { requireOperation: true });
  const { migrator, runtime } = await provisionStagingRoles(adminPool, env, target);
  const versions = sortMigrationFiles(migrations.map((migration) => migration.version));
  const sortedMigrations = versions.map((version) => migrations.find((migration) => migration.version === version));
  const outcomes = await withAdvisoryLock(migrationPool, async (client, markDestroy) => {
    await assertConnectedTarget(client, target, migrator);
    await ensureBaseline(client, schemaSql, migrator, runtime, markDestroy);
    let applied;
    try { applied = await runMigrationQueueOnClient(client, sortedMigrations); }
    catch (error) { if (error?.destroyClient) markDestroy(); throw error; }
    await client.query("BEGIN");
    try {
      await grantRuntimeAccess(client, migrator, runtime);
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { markDestroy(); }
      throw error;
    }
    return applied;
  });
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

    const objects = await client.query(`
      SELECT
        to_regclass('two_staging_meta.baseline_install') AS baseline_marker,
        to_regclass('public.schema_migrations') AS migration_journal
    `);
    if (!objects.rows[0]?.baseline_marker || !objects.rows[0]?.migration_journal) {
      throw stagingCheckError("The staging baseline marker or migration journal is missing; refusing to initialize an existing database through the queue-only command.", "SCHEMA");
    }
    const marker = await client.query("SELECT schema_sha256 FROM two_staging_meta.baseline_install WHERE id = 1");
    if (marker.rowCount !== 1 || !/^[a-f0-9]{64}$/u.test(marker.rows[0]?.schema_sha256 ?? "")) {
      throw stagingCheckError("The staging baseline marker is missing or malformed.", "SCHEMA");
    }

    const ledger = await client.query("SELECT version FROM schema_migrations ORDER BY version");
    const knownVersions = new Set(versions);
    const unknownVersions = ledger.rows.map(({ version }) => version).filter((version) => !knownVersions.has(version));
    if (unknownVersions.length) throw stagingCheckError("The staging migration journal contains versions absent from the reviewed local queue.", "SCHEMA");

    let applied;
    try { applied = await runMigrationQueueOnClient(client, sortedMigrations); }
    catch (error) { if (error?.destroyClient) markDestroy(); throw error; }
    await client.query("BEGIN");
    try {
      await grantRuntimeAccess(client, migrator, runtime);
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

export async function checkStagingDatabaseState(client, target, runtimeRole, localMigrationVersions = null) {
  const identity = await client.query("SELECT current_database() AS database, current_user AS role, 1 AS one");
  if (identity.rows[0]?.database !== target.database || identity.rows[0]?.role !== runtimeRole || identity.rows[0]?.one !== 1) {
    throw stagingCheckError("Staging connection identity check failed.", "IDENTITY");
  }
  const stateResult = await client.query(`
    SELECT
      EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S','f')
      ) AS has_public_objects,
      EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'schema_migrations' AND table_type = 'BASE TABLE'
      ) AS has_journal,
      EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'two_staging_meta' AND c.relname = 'baseline_install' AND c.relkind IN ('r','p')
      ) AS has_baseline_marker
  `);
  const state = classifyStagingDatabaseState(stateResult.rows[0]);
  let migrationLedger = null;
  if (stateResult.rows[0]?.has_journal && Array.isArray(localMigrationVersions)) {
    const localVersions = sortMigrationFiles(localMigrationVersions);
    const registeredResult = await client.query("SELECT version FROM schema_migrations ORDER BY version");
    migrationLedger = compareMigrationLedger(localVersions, registeredResult.rows.map(({ version }) => version));
  }
  return {
    database: target.database,
    connected: true,
    runtimeRoleVerified: true,
    publicSchemaHasObjects: Boolean(stateResult.rows[0]?.has_public_objects),
    migrationJournalExists: Boolean(stateResult.rows[0]?.has_journal),
    baselineMarkerExists: Boolean(stateResult.rows[0]?.has_baseline_marker),
    schemaState: state.kind,
    canInitialize: state.canInitialize,
    ...(migrationLedger ? {
      registeredMigrationVersions: migrationLedger.registered,
      pendingMigrationVersions: migrationLedger.pending,
      unknownMigrationVersions: migrationLedger.unknown,
      migrationLedgerConsistent: migrationLedger.consistent,
    } : {}),
  };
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
  return { runtimeSafe: true, migrationRoleSafe: true, runtimeOwnsTables: false, migrationOwnsAllTables: true };
}

export async function checkStagingSchema(client, target, runtimeRole, migrationRole) {
  await assertConnectedTarget(client, target, runtimeRole);
  const expectedColumns = {
    users: ["id", "email", "password_hash", "email_verified_at"],
    profiles: ["user_id", "display_name", "avatar_url", "avatar_key", "birthday", "birthday_visibility", "gender", "city"],
    couples: ["id", "name"],
    couple_members: ["couple_id", "user_id", "role"],
    couple_invites: ["id", "couple_id", "code_hash", "link_token_hash", "created_by", "expires_at", "redeemed_at"],
    sessions: ["user_id", "token_hash", "expires_at"],
    email_verification_tokens: ["user_id", "token_hash", "expires_at"],
    password_reset_tokens: ["user_id", "token_hash", "expires_at", "used_at"],
    rate_limits: ["key_hash", "window_started_at", "hits"],
    couple_entries: ["id", "couple_id", "kind", "title", "created_by", "collection_category", "calendar_event_id", "sort_order", "details"],
    couple_photos: ["id", "couple_id", "entry_id", "calendar_event_id", "album_id", "sort_order", "object_key", "content_type", "byte_size", "is_favorite", "created_by"],
    couple_albums: ["id", "couple_id", "title", "description", "starts_on", "ends_on", "cover_photo_id", "calendar_event_id", "created_by"],
    object_storage_deletions: ["object_key", "attempts", "next_attempt_at"],
    user_preferences: ["id", "user_id", "category_key", "category_label", "answer", "visibility"],
    wishlist_items: ["id", "owner_user_id", "title", "url", "description", "image_key", "price", "currency", "priority", "category", "status", "visibility"],
    wishlist_surprises: ["id", "wishlist_item_id", "planner_user_id"],
    relationship_dates: ["id", "couple_id", "kind", "title", "event_date", "show_in_calendar", "show_on_home", "sensitive"],
    couple_children: ["id", "couple_id", "display_name", "birthday", "show_in_calendar"],
    calendar_events: ["id", "owner_user_id", "couple_id", "title", "description", "category", "starts_at", "ends_at", "all_day", "location", "url", "recurrence", "reminders", "visibility", "time_zone"],
    calendar_event_exceptions: ["event_id", "occurrence_start", "created_by"],
    user_notification_settings: ["user_id", "events_enabled", "birthdays_enabled", "anniversaries_enabled", "travel_enabled", "tasks_enabled", "updated_at"],
    user_notifications: ["id", "owner_user_id", "dedupe_key", "kind", "title", "body", "calendar_event_id", "entry_id", "target_date", "created_at", "read_at"],
  };
  const columns = await client.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'");
  const available = new Set(columns.rows.map(({ table_name, column_name }) => `${table_name}.${column_name}`));
  const missing = [];
  for (const [table, names] of Object.entries(expectedColumns)) for (const column of names) if (!available.has(`${table}.${column}`)) missing.push(`${table}.${column}`);
  if (missing.length) throw new Error(`Staging schema is incomplete (${missing.length} required columns missing).`);
  await checkStagingPermissions(client, target, runtimeRole, migrationRole);
  return { schemaCompatible: true, requiredTables: Object.keys(expectedColumns).length };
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
    "object_storage_deletions.two_storage_deletions_select", "object_storage_deletions.two_storage_deletions_insert",
    "object_storage_deletions.two_storage_deletions_update", "object_storage_deletions.two_storage_deletions_delete",
    "user_preferences.two_preferences_select", "user_preferences.two_preferences_owner_write",
    "wishlist_items.two_wishlist_select", "wishlist_items.two_wishlist_owner_write",
    "wishlist_surprises.two_wishlist_surprises_planner",
    "relationship_dates.two_relationship_dates_isolation", "couple_children.two_children_isolation",
    "calendar_events.two_calendar_events_isolation",
    "calendar_events.two_calendar_events_partner_select",
    "calendar_event_exceptions.two_calendar_event_exceptions_access",
    "user_notification_settings.two_notification_settings_owner",
    "user_notifications.two_user_notifications_owner",
  ];
  for (const policy of expectedPolicies) if (!policySet.has(policy)) missing.push(policy);
  const trigger = await client.query(`SELECT t.tgname, p.proname, pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid WHERE n.nspname='public' AND c.relname='couple_members' AND t.tgname='couple_members_limit' AND NOT t.tgisinternal AND t.tgenabled <> 'D'`);
  if (!trigger.rows.some((row) => row.proname === "enforce_couple_member_limit" && /before insert or update of couple_id on (?:public\.)?couple_members/iu.test(row.definition))) missing.push("couple_members_limit trigger");
  if (missing.length) throw new Error(`Staging RLS check failed (${missing.length} policy/table/trigger checks).`);
  const safeRoles = await checkStagingPermissions(client, target, runtimeRole, migrationRole);
  return { allPairTablesForced: true, policiesChecked: expectedPolicies.length, ...safeRoles };
}

export function validateStagingMigrations(migrations) {
  const versions = sortMigrationFiles(migrations.map((migration) => migration.version));
  if (versions.length === 0 || versions.some((version, index) => version !== migrations[index]?.version)) {
    throw new Error("Staging migration list must be non-empty and already sorted.");
  }
  for (const migration of migrations) if (typeof migration.sql !== "string" || !migration.sql.trim()) throw new Error("Staging migration SQL must be loaded from the fixed migrations directory.");
  return versions;
}
