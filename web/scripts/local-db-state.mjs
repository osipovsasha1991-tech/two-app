import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { Pool } from "pg";
import { assertLocalIntegrationTestTarget } from "../src/lib/local-integration-config-core.mjs";
import { sortMigrationFiles } from "./migration-queue-core.mjs";

async function checkLocalDatabaseState(env = process.env) {
  const target = assertLocalIntegrationTestTarget(env);
  if (env.TWO_LOCAL_INTEGRATION_EXECUTION !== "container" || env.TWO_TEST_DB_USER !== "two_test_migrator") {
    throw new Error("Local schema inspection is restricted to the isolated container migration role.");
  }
  const certificate = await readFile(env.TWO_TEST_DB_CA_FILE, "utf8");
  const pool = new Pool({ host: target.host, port: target.port, database: target.database, user: env.TWO_TEST_DB_USER,
    password: env.TWO_TEST_DB_PASSWORD, ssl: { ca: certificate, rejectUnauthorized: true }, max: 1,
    connectionTimeoutMillis: 5000, query_timeout: 10000, statement_timeout: 8000 });
  const client = await pool.connect();
  let open = false;
  let destroy = false;
  try {
    await client.query("BEGIN READ ONLY");
    open = true;
    const identity = await client.query("SELECT current_database() AS database");
    assert.equal(identity.rows[0]?.database, target.database);
    const actual = await client.query("SELECT version FROM schema_migrations ORDER BY version");
    const files = sortMigrationFiles((await readdir(new URL("../database/migrations/", import.meta.url))).filter((name) => name.endsWith(".sql")));
    assert.deepEqual(actual.rows.map((row) => row.version), files, "Schema migration journal must contain every current migration.");
    await client.query("ROLLBACK");
    open = false;
    console.info(`[LOCAL_DB_STATE] PASS database=${target.database} migrationCount=${actual.rows.length} mode=read-only`);
    return actual.rows.map((row) => row.version);
  } catch {
    if (open) { try { await client.query("ROLLBACK"); open = false; } catch { destroy = true; } }
    console.error("[LOCAL_DB_STATE] FAIL target or schema state is incomplete; details suppressed.");
    throw new Error("Local database state check failed.");
  } finally {
    client.release(destroy || open);
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { await checkLocalDatabaseState(); }
  catch { process.exitCode = 1; }
}

export { checkLocalDatabaseState };
