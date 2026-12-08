import dotenv from "dotenv";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import {
  assertExplicitProductionMigrationTarget,
  assertExplicitProductionMigrationsTarget,
  assertNonProductionDbTarget,
} from "./db-target-guard.mjs";
import {
  applyApprovedProductionMigration,
  applyApprovedProductionMigrations,
  MIGRATION_ADVISORY_LOCK_SQL,
  MIGRATION_ADVISORY_UNLOCK_SQL,
  PRODUCTION_MIGRATION_FILE,
  parseMigrationMode,
  restoreProductionMigrationsFlagFromInvoker,
  restoreOneTimeFlagFromInvoker,
} from "./migration-runner.mjs";

const oneTimeProductionFlagFromInvoker = process.env.ALLOW_PRODUCTION_MIGRATION_ONCE;
const productionMigrationsFlagFromInvoker = process.env.ALLOW_PRODUCTION_MIGRATIONS;
dotenv.config({ path: ".env.local" });
// The one-time authorization is accepted only from the invoking process, never from .env.local.
restoreOneTimeFlagFromInvoker(process.env, oneTimeProductionFlagFromInvoker);
restoreProductionMigrationsFlagFromInvoker(process.env, productionMigrationsFlagFromInvoker);
const mode = parseMigrationMode(process.argv.slice(2));
const productionMode = mode === "production-once" || mode === "production-all";

const target = productionMode
  ? mode === "production-once"
    ? assertExplicitProductionMigrationTarget(process.env)
    : assertExplicitProductionMigrationsTarget(process.env)
  : (() => {
      if (process.env.ALLOW_PRODUCTION_MIGRATION_ONCE === "1" || process.env.ALLOW_PRODUCTION_MIGRATIONS === "1") {
        throw new Error("Production migration flags are accepted only with their fixed production command.");
      }
      return assertNonProductionDbTarget(process.env, "migrate");
    })();

for (const name of ["DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD"]) {
  if (!process.env[name]) throw new Error(`${name} is not configured`);
}

const pool = new Pool({
  host: target.host,
  port: target.port,
  database: target.database,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  ssl: { ca: await readFile(path.join(process.cwd(), "certs", "root.crt"), "utf8"), rejectUnauthorized: true },
  max: 1,
});

try {
  if (productionMode) {
    if (mode === "production-once") {
      await applyApprovedProductionMigration(pool, target.database);
      console.log(`Applied fixed production migration ${PRODUCTION_MIGRATION_FILE}.`);
    } else {
      const outcomes = await applyApprovedProductionMigrations(pool, target.database);
      for (const outcome of outcomes) console.log(`${outcome.status === "applied" ? "Applied" : "Skipped already recorded"} ${outcome.version}.`);
      console.log("Production migration queue completed.");
    }
  } else {
    const client = await pool.connect();
    let lockAcquired = false;
    let destroyClient = false;
    try {
      try {
        await client.query(MIGRATION_ADVISORY_LOCK_SQL);
        lockAcquired = true;
      } catch (error) {
        destroyClient = true;
        throw error;
      }
      const directory = path.join(process.cwd(), "database", "migrations");
      const files = (await readdir(directory)).filter((file) => file.endsWith(".sql")).sort();
      for (const file of files) {
        let transactionOpen = true;
        try {
          await client.query("BEGIN");
          await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
          const alreadyApplied = await client.query("SELECT 1 FROM schema_migrations WHERE version = $1", [file]);
          if (alreadyApplied.rowCount) {
            await client.query("COMMIT");
            transactionOpen = false;
            continue;
          }
          await client.query(await readFile(path.join(directory, file), "utf8"));
          await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [file]);
          await client.query("COMMIT");
          transactionOpen = false;
          console.log(`Applied ${file}`);
        } catch (error) {
          if (transactionOpen) {
            try {
              await client.query("ROLLBACK");
              transactionOpen = false;
            } catch {
              destroyClient = true;
            }
          }
          throw error;
        }
      }
      console.log("Non-production database migrations are up to date.");
    } finally {
      if (lockAcquired) {
        try {
          await client.query(MIGRATION_ADVISORY_UNLOCK_SQL);
        } catch {
          destroyClient = true;
        }
      }
      client.release(destroyClient);
    }
  }
} catch (error) {
  if (!productionMode) throw error;
  if (error?.code === "MIGRATION_ALREADY_RECORDED") {
    console.error(error.message);
  } else {
    console.error("Production migration aborted; database error details suppressed.");
  }
  process.exitCode = 1;
} finally {
  try {
    await pool.end();
  } catch {
    if (!productionMode) throw new Error("Could not close the migration database pool.");
    console.error("Production migration cleanup failed; database details suppressed.");
    process.exitCode = 1;
  }
}
