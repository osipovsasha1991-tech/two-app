const CREATE_MIGRATION_JOURNAL_SQL = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`;

export function sortMigrationFiles(fileNames) {
  if (!Array.isArray(fileNames)) throw new Error("Migration file list must be an array.");
  const sorted = [...fileNames];
  if (sorted.some((name) => typeof name !== "string" || !/^\d{10}_[a-z0-9][a-z0-9_-]*\.sql$/iu.test(name))) {
    throw new Error("Migration directory contains an invalid SQL filename.");
  }
  return sorted.sort();
}

/** Apply or skip a preloaded, ordered queue. Callers must hold the shared advisory lock. */
export async function runMigrationQueueOnClient(client, migrations) {
  const outcomes = [];

  for (const { version, sql } of migrations) {
    let transactionOpen = true;
    try {
      await client.query("BEGIN");
      await client.query(CREATE_MIGRATION_JOURNAL_SQL);

      const alreadyApplied = await client.query(
        "SELECT 1 FROM schema_migrations WHERE version = $1",
        [version]
      );
      if (alreadyApplied.rowCount) {
        await client.query("COMMIT");
        transactionOpen = false;
        outcomes.push({ version, status: "skipped" });
        continue;
      }

      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [version]);
      await client.query("COMMIT");
      transactionOpen = false;
      outcomes.push({ version, status: "applied" });
    } catch (error) {
      let destroyClient = false;
      if (transactionOpen) {
        try {
          await client.query("ROLLBACK");
          transactionOpen = false;
        } catch {
          destroyClient = true;
        }
      }
      const queueError = new Error(`Migration ${version} failed; the queue was stopped.`, { cause: error });
      queueError.destroyClient = destroyClient;
      throw queueError;
    }
  }

  return outcomes;
}
