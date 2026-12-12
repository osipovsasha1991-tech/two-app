import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { Pool } from "pg";
import { assertLocalIntegrationTestTarget, LOCAL_INTEGRATION_DB } from "../src/lib/local-integration-config-core.mjs";
import { baselineSha256, baselineTableNames, verifyBaselineResume } from "./local-baseline-core.mjs";
import { runMigrationQueueOnClient, sortMigrationFiles } from "./migration-queue-core.mjs";

const confirmDisposable = "I_UNDERSTAND_THIS_DATABASE_IS_FOR_TESTS_ONLY";

function safeSqlState(error) {
  const pending = [error];
  const seen = new Set();
  while (pending.length && seen.size < 12) {
    const item = pending.shift();
    if (!item || (typeof item !== "object" && typeof item !== "function") || seen.has(item)) continue;
    seen.add(item);
    if (typeof item.code === "string" && /^[0-9A-Z]{5}$/u.test(item.code)) return item.code;
    if (item.cause) pending.push(item.cause);
    if (Array.isArray(item.errors)) pending.push(...item.errors);
  }
  return "unknown";
}

async function localDatabaseInit(env = process.env) {
  if (env.TWO_TEST_DB_DISPOSABLE !== confirmDisposable) throw new Error("Explicit disposable test database confirmation is required.");
  const target = assertLocalIntegrationTestTarget(env);
  if (env.TWO_LOCAL_INTEGRATION_EXECUTION !== "container" || env.TWO_TEST_DB_USER !== LOCAL_INTEGRATION_DB.migratorRole) {
    throw new Error("The local initializer is restricted to the isolated container migration role.");
  }
  const ca = await readFile(env.TWO_TEST_DB_CA_FILE, "utf8");
  const pool = new Pool({
    host: target.host,
    port: target.port,
    database: target.database,
    user: env.TWO_TEST_DB_USER,
    password: env.TWO_TEST_DB_PASSWORD,
    ssl: { ca, rejectUnauthorized: true },
    max: 1,
    connectionTimeoutMillis: 5000,
    query_timeout: 15000,
    statement_timeout: 12000,
  });
  let client;
  let locked = false;
  let transactionOpen = false;
  let destroy = false;
  let stage = "target_identity";
  let migration = "baseline";
  const log = (status, currentStage, version = migration) => console.info(`[LOCAL_DB_INIT] ${status} role=migrator stage=${currentStage} migration=${version}`);
  try {
    stage = "connect";
    client = await pool.connect();
    stage = "target_identity";
    const identity = await client.query(`SELECT current_database() AS database, current_user AS role,
        r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole,
        has_database_privilege(current_user, current_database(), 'CONNECT') AS can_connect,
        has_database_privilege(current_user, current_database(), 'CREATE') AS can_create_in_database,
        has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_in_public
      FROM pg_roles r WHERE r.rolname=current_user`);
    const row = identity.rows[0];
    assert.equal(row?.database, target.database, "Connected database must match the fixed local target.");
    assert.equal(row?.role, LOCAL_INTEGRATION_DB.migratorRole);
    assert.equal(row?.rolsuper, false);
    assert.equal(row?.rolbypassrls, false);
    assert.equal(row?.rolcreatedb, false);
    assert.equal(row?.rolcreaterole, false);
    assert.equal(row?.can_connect, true);
    assert.equal(row?.can_create_in_database, true);
    assert.equal(row?.can_create_in_public, true);
    log("PASS", stage);

    stage = "advisory_lock";
    await client.query("SELECT pg_advisory_lock(hashtext('two-schema-migrations'))");
    locked = true;
    log("PASS", stage);

    stage = "inspect_empty_baseline";
    const journal = await client.query("SELECT to_regclass('public.schema_migrations') AS name");
    const bootstrapSql = await readFile(new URL("../database/test-bootstrap.sql", import.meta.url), "utf8");
    if (!journal.rows[0]?.name) {
      const actualTables = await client.query("SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public' AND tablename <> 'schema_migrations' ORDER BY tablename");
      if (actualTables.rowCount === 0) {
        stage = "apply_test_baseline";
        migration = "test-bootstrap.sql";
        const digest = baselineSha256(bootstrapSql);
        await client.query("BEGIN");
        transactionOpen = true;
        await client.query(bootstrapSql);
        await client.query("CREATE SCHEMA two_local_meta AUTHORIZATION two_test_migrator");
        await client.query("REVOKE ALL ON SCHEMA two_local_meta FROM PUBLIC, two_test_runtime");
        await client.query("CREATE TABLE two_local_meta.baseline_install (id integer PRIMARY KEY CHECK(id=1), schema_sha256 text NOT NULL)");
        await client.query("INSERT INTO two_local_meta.baseline_install(id,schema_sha256) VALUES (1,$1)", [digest]);
        await client.query("COMMIT");
        transactionOpen = false;
        log("PASS", stage, migration);
      } else {
        stage = "verify_existing_test_baseline";
        const markerTable = await client.query(`SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='two_local_meta' AND c.relname='baseline_install' AND c.relkind IN ('r','p')`);
        if (!markerTable.rowCount) throw new Error("Refusing to continue with an unjournaled schema and no local baseline marker.");
        const marker = await client.query("SELECT schema_sha256 FROM two_local_meta.baseline_install WHERE id=1");
        const check = verifyBaselineResume({ markerHash: marker.rows[0]?.schema_sha256, expectedHash: baselineSha256(bootstrapSql),
          actualTableNames: actualTables.rows.map((row) => row.tablename), expectedTableNames: baselineTableNames(bootstrapSql) });
        if (!check.ok) throw new Error("Existing local baseline does not exactly match the recorded test bootstrap.");
        log("PASS", stage, "test-bootstrap.sql");
      }
    } else {
      log("PASS", "existing_migration_journal");
    }

    stage = "load_migration_queue";
    const directory = new URL("../database/migrations/", import.meta.url);
    const entries = await readdir(directory, { withFileTypes: true });
    const versions = sortMigrationFiles(entries.filter((entry) => entry.isFile() && entry.name.endsWith(".sql")).map((entry) => entry.name));
    const migrations = await Promise.all(versions.map(async (version) => ({
      version,
      sql: await readFile(new URL(`../database/migrations/${version}`, import.meta.url), "utf8"),
    })));
    log("PASS", stage, `${versions.length}-files`);

    const outcomes = await runMigrationQueueOnClient(client, migrations, {
      onStep: (status, currentStage, version) => {
        stage = currentStage;
        migration = version;
        log(status, currentStage, version);
      },
    });
    const applied = await client.query("SELECT version FROM schema_migrations ORDER BY version");
    assert.deepEqual(applied.rows.map((item) => item.version), versions, "The local migration ledger must exactly match all migration files.");
    stage = "grant_runtime_data_access";
    await client.query("BEGIN");
    transactionOpen = true;
    await client.query("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO two_test_runtime");
    await client.query("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO two_test_runtime");
    await client.query("REVOKE ALL ON TABLE schema_migrations FROM two_test_runtime");
    await client.query("ALTER DEFAULT PRIVILEGES FOR ROLE two_test_migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO two_test_runtime");
    await client.query("ALTER DEFAULT PRIVILEGES FOR ROLE two_test_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO two_test_runtime");
    await client.query("COMMIT");
    transactionOpen = false;
    log("PASS", stage);

    stage = "verify_runtime_role";
    const runtime = await client.query(`SELECT r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole,
        pg_has_role('two_test_runtime', 'two_test_migrator', 'MEMBER') AS can_assume_migrator,
        has_schema_privilege('two_test_runtime', 'public', 'CREATE') AS can_create_schema,
        has_table_privilege('two_test_runtime', 'public.schema_migrations', 'SELECT') AS can_read_ledger,
        EXISTS (SELECT 1 FROM pg_tables t WHERE t.schemaname='public' AND t.tableowner='two_test_runtime') AS owns_tables
      FROM pg_roles r WHERE r.rolname='two_test_runtime'`);
    const runtimeRow = runtime.rows[0];
    assert.equal(runtimeRow?.rolsuper, false);
    assert.equal(runtimeRow?.rolbypassrls, false);
    assert.equal(runtimeRow?.rolcreatedb, false);
    assert.equal(runtimeRow?.rolcreaterole, false);
    assert.equal(runtimeRow?.can_assume_migrator, false);
    assert.equal(runtimeRow?.can_create_schema, false);
    assert.equal(runtimeRow?.can_read_ledger, false);
    assert.equal(runtimeRow?.owns_tables, false);
    log("PASS", stage);
    console.info(`[LOCAL_DB_INIT] COMPLETE database=${target.database} applied=${outcomes.filter((item) => item.status === "applied").length} skipped=${outcomes.filter((item) => item.status === "skipped").length}`);
  } catch (error) {
    if (transactionOpen) {
      try { await client.query("ROLLBACK"); transactionOpen = false; log("PASS", "rollback"); }
      catch { destroy = true; log("FAIL", "rollback"); }
    }
    const version = error?.safeStagingInitContext?.migration ?? migration;
    const failedStage = error?.safeStagingInitContext?.stage ?? stage;
    console.error(`[LOCAL_DB_INIT] FAIL role=migrator stage=${failedStage} migration=${version} sqlstate=${safeSqlState(error)}`);
    throw new Error("Local PostgreSQL integration initialization failed; inspect the safe stage and SQLSTATE above.");
  } finally {
    if (locked && client) {
      try { await client.query("SELECT pg_advisory_unlock(hashtext('two-schema-migrations'))"); log("PASS", "advisory_unlock"); }
      catch { destroy = true; log("FAIL", "advisory_unlock"); }
    }
    client?.release(destroy);
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { await localDatabaseInit(); }
  catch { process.exitCode = 1; }
}

export { localDatabaseInit };
