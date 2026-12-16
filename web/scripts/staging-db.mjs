import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import {
  checkStagingConnection,
  checkStagingDatabaseState,
  checkStagingPermissions,
  checkStagingRls,
  checkStagingSchema,
  createStagingPoolConfig,
  formatStagingDatabaseDiagnostic,
  applyStagingMigrationQueue,
  initializeStagingDatabase,
  STAGING_BASELINE_SQL_FILE,
  verifyStagingCandidate,
} from "./staging-db-core.mjs";
import { assertStagingTarget } from "../src/lib/staging-config-core.mjs";
import { runStagingConnectionDiagnostics } from "./staging-connection-diagnostics.mjs";

const modes = new Set(["connection", "diagnose", "permissions", "state", "ledger", "init", "migrate", "schema", "rls"]);
const [mode, ...extra] = process.argv.slice(2);
if (!modes.has(mode) || extra.length) {
  console.error("[CONFIGURATION] Use one fixed staging database command mode; arguments cannot contain SQL or a target.");
  process.exitCode = 1;
} else {
  await runStagingDatabaseMode(mode);
}

async function runStagingDatabaseMode(selectedMode) {
  const env = process.env;
  let phase = "guard";
  let target;
  let adminPool;
  let migrationPool;
  let runtimePool;
  let client;
  let destroyClient = false;
  let transactionOpen = false;

  try {
    if (selectedMode === "diagnose") {
      console.warn("WARNING: running guarded, staging-only connection diagnostics; no production target is permitted.");
      const result = await runStagingConnectionDiagnostics({ env });
      if (!result.ok) process.exitCode = 1;
      return;
    }

    target = assertStagingTarget(env, { requireOperation: true });
    phase = "configuration";
    const caPath = path.resolve(process.cwd(), env.STAGING_DB_CA_FILE || "");
    const certDirectory = path.resolve(process.cwd(), "certs") + path.sep;
    if (!caPath.startsWith(certDirectory)) throw new Error("Invalid staging CA path.");
    env.STAGING_DB_CA_CONTENT = await readFile(caPath, "utf8");

    console.warn(`WARNING: staging-only PostgreSQL operation '${selectedMode}' for database ${target.database}; no production target is permitted.`);
    const pool = (role) => new Pool(createStagingPoolConfig(env, role));

    let schemaSql;
    let migrations;
    let migrationVersions;
    if (["init", "migrate", "ledger", "state"].includes(selectedMode)) {
      const migrationsDirectory = path.resolve(process.cwd(), "database", "migrations");
      const names = (await readdir(migrationsDirectory)).filter((name) => name.endsWith(".sql")).sort();
      migrations = await Promise.all(names.map(async (version) => ({
        version,
        sql: await readFile(path.join(migrationsDirectory, version), "utf8"),
      })));
      schemaSql = await readFile(path.resolve(process.cwd(), STAGING_BASELINE_SQL_FILE), "utf8");
      const manifest = JSON.parse(await readFile(path.resolve(process.cwd(), "database/staging-5-2c.json"), "utf8"));
      migrationVersions = verifyStagingCandidate(manifest, schemaSql, migrations);
    }
    if (selectedMode === "init" || selectedMode === "migrate") {
      migrationPool = pool("migrator");
      phase = "connection";
      let result;
      if (selectedMode === "init") {
        adminPool = pool("admin");
        result = await initializeStagingDatabase({
          adminPool,
          migrationPool,
          env,
          schemaSql,
          migrations,
          onProgress: ({ status, role, stage, migration }) => {
            const migrationLabel = migration ? ` migration=${migration}` : "";
            console.log(`[STAGING_INIT] ${status} role=${role} stage=${stage}${migrationLabel}`);
          },
        });
        console.log(`Staging initialization complete for ${result.target}.`);
      } else {
        result = await applyStagingMigrationQueue({ migrationPool, env, migrations });
        console.log(`Staging migration queue complete for ${result.target}.`);
      }
      for (const outcome of result.outcomes) console.log(`${outcome.status}: ${outcome.version}`);
      return;
    }

    const ledgerMode = selectedMode === "ledger";
    if (!env.STAGING_DB_RUNTIME_ROLE || !env.STAGING_DB_MIGRATOR_ROLE ||
        env.STAGING_DB_RUNTIME_ROLE === env.STAGING_DB_MIGRATOR_ROLE) throw new Error("Distinct staging roles required.");
    runtimePool = new Pool({
      ...createStagingPoolConfig(env, ledgerMode ? "migrator" : "runtime"),
      options: "-c default_transaction_read_only=on -c statement_timeout=10000",
    });
    phase = "connection";
    client = await runtimePool.connect();
    phase = "internal";
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    transactionOpen = true;
    const runtime = env.STAGING_DB_RUNTIME_ROLE;
    const migration = env.STAGING_DB_MIGRATOR_ROLE;
    if (selectedMode === "connection") console.log(JSON.stringify(await checkStagingConnection(client, target, runtime)));
    else if (selectedMode === "permissions") console.log(JSON.stringify(await checkStagingPermissions(client, target, runtime, migration)));
    else if (selectedMode === "state" || ledgerMode) {
      const state = await checkStagingDatabaseState(client, target, ledgerMode ? migration : runtime, migrationVersions, migration);
      console.log(JSON.stringify(state));
      if (!["current", "pending"].includes(state.migrationLedgerStatus) && (ledgerMode || !state.canInitialize)) process.exitCode = 1;
    }
    else if (selectedMode === "schema") console.log(JSON.stringify(await checkStagingSchema(client, target, runtime, migration)));
    else console.log(JSON.stringify(await checkStagingRls(client, target, runtime, migration)));
    await client.query("ROLLBACK");
    transactionOpen = false;
  } catch (error) {
    if (client && transactionOpen) {
      try { await client.query("ROLLBACK"); }
      catch { destroyClient = true; }
    }
    console.error(formatStagingDatabaseDiagnostic(error, phase));
    process.exitCode = 1;
  } finally {
    if (client) client.release(destroyClient);
    for (const connectionPool of [runtimePool, migrationPool, adminPool]) {
      if (connectionPool) {
        try { await connectionPool.end(); }
        catch {
          if (!process.exitCode) console.error("[CONNECTION] Could not close a staging PostgreSQL pool cleanly.");
          process.exitCode = 1;
        }
      }
    }
    delete env.STAGING_DB_CA_CONTENT;
  }
}
