export const CREATE_MIGRATION_JOURNAL_SQL = `CREATE TABLE IF NOT EXISTS schema_migrations (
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
export async function runMigrationQueueOnClient(client, migrations, { onStep, requireJournal = false } = {}) {
  const outcomes = [];

  for (const { version, sql } of migrations) {
    let transactionOpen = true;
    let failedStage = "begin";
    const execute = async (stage, statement, params = []) => {
      onStep?.("START", stage, version);
      try {
        const result = await client.query(statement, params);
        onStep?.("PASS", stage, version);
        return result;
      } catch (cause) {
        onStep?.("FAIL", stage, version);
        const pending = [cause];
        const seen = new Set();
        let code;
        while (pending.length && seen.size < 12) {
          const item = pending.shift();
          if (!item || (typeof item !== "object" && typeof item !== "function") || seen.has(item)) continue;
          seen.add(item);
          if (typeof item.code === "string" && /^[0-9A-Z]{5}$/u.test(item.code)) { code = item.code; break; }
          if (item.cause) pending.push(item.cause);
          if (Array.isArray(item.errors)) pending.push(...item.errors);
        }
        const error = new Error("A staging migration step failed.", { cause });
        if (code) error.code = code;
        error.safeStagingInitContext = { role: "migration", stage, migration: version };
        throw error;
      }
    };
    try {
      await execute("begin", "BEGIN");
      failedStage = "create_migration_journal";
      if (!requireJournal) await execute(failedStage, CREATE_MIGRATION_JOURNAL_SQL);

      failedStage = "check_migration_version";
      const alreadyApplied = await execute(failedStage,
        "SELECT 1 FROM schema_migrations WHERE version = $1",
        [version]
      );
      if (alreadyApplied.rowCount) {
        failedStage = "commit";
        await execute(failedStage, "COMMIT");
        transactionOpen = false;
        outcomes.push({ version, status: "skipped" });
        continue;
      }

      failedStage = "apply_migration_sql";
      await execute(failedStage, sql);
      failedStage = "record_migration_version";
      await execute(failedStage, "INSERT INTO schema_migrations (version) VALUES ($1)", [version]);
      failedStage = "commit";
      await execute(failedStage, "COMMIT");
      transactionOpen = false;
      outcomes.push({ version, status: "applied" });
    } catch (error) {
      let destroyClient = false;
      if (transactionOpen) {
        try {
          onStep?.("START", "rollback", version);
          await client.query("ROLLBACK");
          onStep?.("PASS", "rollback", version);
          transactionOpen = false;
        } catch {
          onStep?.("FAIL", "rollback", version);
          destroyClient = true;
        }
      }
      const queueError = new Error(`Migration ${version} failed; the queue was stopped.`, { cause: error });
      queueError.destroyClient = destroyClient;
      queueError.safeStagingInitContext = error?.safeStagingInitContext ?? { role: "migration", stage: failedStage, migration: version };
      if (error?.code && /^[0-9A-Z]{5}$/u.test(error.code)) queueError.code = error.code;
      throw queueError;
    }
  }

  return outcomes;
}
