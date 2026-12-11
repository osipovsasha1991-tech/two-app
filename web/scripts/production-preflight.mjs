import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import { assertExplicitProductionReadOnlyPreflightTarget } from "./db-target-guard.mjs";
import { inspectProductionDatabaseReadOnly, renderProductionPreflight, safePreflightErrorMessage } from "./production-preflight-core.mjs";

if (process.argv.length !== 2) {
  console.error("Production read-only preflight accepts no command-line arguments.");
  process.exitCode = 2;
} else {
  let pool;
  let client;
  let destroyClient = false;
  try {
    // This command intentionally does not load dotenv or .env.local.
    const target = assertExplicitProductionReadOnlyPreflightTarget(process.env);
    for (const name of ["DB_USER", "DB_PASSWORD"]) {
      if (!process.env[name]) throw new Error(`${name} is not configured.`);
    }
    const migrationsDirectory = path.join(process.cwd(), "database", "migrations");
    const migrationFiles = (await readdir(migrationsDirectory)).filter((file) => file.endsWith(".sql")).sort();
    const ca = await readFile(path.join(process.cwd(), "certs", "root.crt"), "utf8");
    console.log("WARNING: production target accepted for a bounded READ ONLY preflight; no migration or schema command will run.");
    console.log("Connecting to confirmed database default_db; host and credentials are suppressed.");
    pool = new Pool({
      host: target.host,
      port: target.port,
      database: target.database,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      ssl: { ca, rejectUnauthorized: true },
      application_name: "two-production-readonly-preflight",
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 5000,
      max: 1,
    });
    client = await pool.connect();
    const result = await inspectProductionDatabaseReadOnly(client, migrationFiles);
    console.log(renderProductionPreflight(result));
    if (!result.readyForMigration) process.exitCode = 1;
  } catch (error) {
    destroyClient = true;
    if (error?.safeStage) {
      console.error(safePreflightErrorMessage(error));
    } else {
      // Only guard-controlled diagnostics are allowed here; do not print the exception or its cause.
      const message = typeof error?.message === "string" && /^[A-Z0-9_ .:-]{1,180}$/u.test(error.message)
        ? error.message : "Production preflight configuration failed. Details were suppressed.";
      console.error(`Production preflight refused: ${message}`);
    }
    process.exitCode = 1;
  } finally {
    if (client) client.release(destroyClient);
    if (pool) {
      try { await pool.end(); }
      catch { console.error("Production preflight cleanup failed. Connection details were suppressed."); process.exitCode = 1; }
    }
  }
}
