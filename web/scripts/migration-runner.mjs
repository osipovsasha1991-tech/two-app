import { readdir, readFile } from "node:fs/promises";
import { runMigrationQueueOnClient, sortMigrationFiles } from "./migration-queue-core.mjs";

export const PRODUCTION_MIGRATION_FILE = "2026120701_invites_rate_limits.sql";
export const MIGRATION_ADVISORY_LOCK_SQL = "SELECT pg_advisory_lock(hashtext('two-schema-migrations'))";
export const MIGRATION_ADVISORY_UNLOCK_SQL = "SELECT pg_advisory_unlock(hashtext('two-schema-migrations'))";

export function parseMigrationMode(args) {
  if (args.length === 0) return "nonproduction-all";
  if (args.length === 1 && args[0] === "--production-once") return "production-once";
  if (args.length === 1 && args[0] === "--production-all") return "production-all";
  throw new Error("Only fixed migration modes are accepted; migration names and SQL cannot be passed as arguments.");
}

export function restoreOneTimeFlagFromInvoker(env, invocationValue) {
  if (invocationValue === undefined) delete env.ALLOW_PRODUCTION_MIGRATION_ONCE;
  else env.ALLOW_PRODUCTION_MIGRATION_ONCE = invocationValue;
}

export function restoreProductionMigrationsFlagFromInvoker(env, invocationValue) {
  if (invocationValue === undefined) delete env.ALLOW_PRODUCTION_MIGRATIONS;
  else env.ALLOW_PRODUCTION_MIGRATIONS = invocationValue;
}

/** Execute only the hard-coded production migration using one client and one journal transaction. */
export async function applyApprovedProductionMigration(pool, databaseName) {
  console.warn(`WARNING: production database ${JSON.stringify(databaseName)}; migration ${PRODUCTION_MIGRATION_FILE}. Only this migration will be considered.`);
  const migrationSql = await readFile(new URL(`../database/migrations/${PRODUCTION_MIGRATION_FILE}`, import.meta.url), "utf8");

  let client;
  let lockAcquired = false;
  let destroyClient = false;
  try {
    client = await pool.connect();
    try {
      await client.query(MIGRATION_ADVISORY_LOCK_SQL);
      lockAcquired = true;
    } catch (error) {
      destroyClient = true;
      throw error;
    }

    let transactionOpen = true;
    try {
      await client.query("BEGIN");

      await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);

      const alreadyApplied = await client.query(
        "SELECT 1 FROM schema_migrations WHERE version = $1",
        [PRODUCTION_MIGRATION_FILE]
      );
      if (alreadyApplied.rowCount) {
        const error = new Error(`Refusing to rerun ${PRODUCTION_MIGRATION_FILE}: it is already recorded in schema_migrations.`);
        error.code = "MIGRATION_ALREADY_RECORDED";
        throw error;
      }

      await client.query(migrationSql);
      await client.query(
        "INSERT INTO schema_migrations (version) VALUES ($1)",
        [PRODUCTION_MIGRATION_FILE]
      );
      await client.query("COMMIT");
      transactionOpen = false;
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
  } finally {
    if (client) {
      if (lockAcquired) {
        try {
          await client.query(MIGRATION_ADVISORY_UNLOCK_SQL);
        } catch {
          // Destroying the connection releases any session-level lock if explicit unlock fails.
          destroyClient = true;
        }
      }
      client.release(destroyClient);
    }
  }
}

/** Discover and apply every numbered migration in the fixed migrations directory. */
export async function applyApprovedProductionMigrations(pool, databaseName) {
  const migrationsDirectory = new URL("../database/migrations/", import.meta.url);
  const directoryEntries = await readdir(migrationsDirectory, { withFileTypes: true });
  const sqlEntries = directoryEntries.filter((entry) => entry.name.endsWith(".sql"));
  if (sqlEntries.some((entry) => !entry.isFile())) {
    throw new Error("Production migration directory contains a non-file SQL entry.");
  }

  const versions = sortMigrationFiles(sqlEntries.map((entry) => entry.name));
  const migrations = [];
  for (const version of versions) {
    const sql = await readFile(new URL(`../database/migrations/${version}`, import.meta.url), "utf8");
    if (!sql.trim()) throw new Error(`Production migration ${version} is empty.`);
    migrations.push({ version, sql });
  }

  console.warn([
    `WARNING: production database ${JSON.stringify(databaseName)}.`,
    "The following migration versions will be checked in order; versions already in schema_migrations will be skipped:",
    ...(versions.length ? versions.map((version) => `  - ${version}`) : ["  (no migration files found)" ]),
  ].join("\n"));
  if (migrations.length === 0) return [];

  let client;
  let lockAcquired = false;
  let destroyClient = false;
  try {
    client = await pool.connect();
    try {
      await client.query(MIGRATION_ADVISORY_LOCK_SQL);
      lockAcquired = true;
    } catch (error) {
      destroyClient = true;
      throw error;
    }

    try {
      return await runMigrationQueueOnClient(client, migrations);
    } catch (error) {
      if (error?.destroyClient) destroyClient = true;
      throw error;
    }
  } finally {
    if (client) {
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
}

\n