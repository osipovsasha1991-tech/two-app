import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  applyApprovedProductionMigration,
  applyApprovedProductionMigrations,
  MIGRATION_ADVISORY_LOCK_SQL,
  MIGRATION_ADVISORY_UNLOCK_SQL,
  PRODUCTION_MIGRATION_FILE,
  parseMigrationMode,
  restoreProductionMigrationsFlagFromInvoker,
  restoreOneTimeFlagFromInvoker,
} from "../scripts/migration-runner.mjs";
import { runMigrationQueueOnClient, sortMigrationFiles } from "../scripts/migration-queue-core.mjs";

const fixedMigrationSql = await readFile(new URL("../database/migrations/2026120701_invites_rate_limits.sql", import.meta.url), "utf8");

function makeHarness({ alreadyApplied = false, failCreate = false, failSql = false, failCommit = false, failRollback = false, failUnlock = false } = {}) {
  const events = [];
  const client = {
    id: "single-client",
    async query(sql, params) {
      events.push({ type: "query", client: this.id, sql, params });
      if (sql === "SELECT 1 FROM schema_migrations WHERE version = $1") {
        return { rowCount: alreadyApplied ? 1 : 0, rows: alreadyApplied ? [{ "?column?": 1 }] : [] };
      }
      if (sql.startsWith("CREATE TABLE IF NOT EXISTS schema_migrations") && failCreate) {
        throw new Error("simulated journal creation error");
      }
      if (sql === MIGRATION_ADVISORY_UNLOCK_SQL && failUnlock) throw new Error("simulated unlock error");
      if (sql === fixedMigrationSql && failSql) throw new Error("simulated SQL error");
      if (sql === "COMMIT" && failCommit) throw new Error("simulated commit error");
      if (sql === "ROLLBACK" && failRollback) throw new Error("simulated rollback error");
      return { rowCount: 1, rows: [] };
    },
    release(destroy) { events.push({ type: "release", client: this.id, destroy: Boolean(destroy) }); },
  };
  const pool = {
    async connect() { events.push({ type: "connect" }); return client; },
  };
  return { events, pool };
}

test("production command accepts only the fixed mode and never a migration filename or SQL argument", () => {
  assert.equal(parseMigrationMode([]), "nonproduction-all");
  assert.equal(parseMigrationMode(["--production-once"]), "production-once");
  assert.equal(parseMigrationMode(["--production-all"]), "production-all");
  assert.throws(() => parseMigrationMode(["--production-all", "other.sql"]), /cannot be passed as arguments/);
  assert.throws(() => parseMigrationMode(["--production-once", "other.sql"]), /cannot be passed as arguments/);
  assert.throws(() => parseMigrationMode(["--production-once", "SELECT 1"]), /cannot be passed as arguments/);
  assert.throws(() => parseMigrationMode(["other.sql"]), /cannot be passed as arguments/);
});

test("the one-time production flag is not accepted from dotenv-loaded settings", () => {
  const env = { ALLOW_PRODUCTION_MIGRATION_ONCE: "1" };
  restoreOneTimeFlagFromInvoker(env, undefined);
  assert.equal(env.ALLOW_PRODUCTION_MIGRATION_ONCE, undefined);
  restoreOneTimeFlagFromInvoker(env, "1");
  assert.equal(env.ALLOW_PRODUCTION_MIGRATION_ONCE, "1");
});

test("the production queue flag is not accepted from dotenv-loaded settings", () => {
  const env = { ALLOW_PRODUCTION_MIGRATIONS: "1" };
  restoreProductionMigrationsFlagFromInvoker(env, undefined);
  assert.equal(env.ALLOW_PRODUCTION_MIGRATIONS, undefined);
  restoreProductionMigrationsFlagFromInvoker(env, "1");
  assert.equal(env.ALLOW_PRODUCTION_MIGRATIONS, "1");
});

test("production migration warns before connecting and uses one client for lock and transaction", async () => {
  const { events, pool } = makeHarness();
  const originalWarn = console.warn;
  console.warn = (message) => events.push({ type: "warning", message });
  try {
    // Extra arguments cannot replace the migration contents; the helper loads its fixed file itself.
    await applyApprovedProductionMigration(pool, "default_db", "SELECT injected SQL");
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(events[0].type, "warning");
  assert.match(events[0].message, /default_db/);
  assert.match(events[0].message, new RegExp(PRODUCTION_MIGRATION_FILE));
  assert.doesNotMatch(events[0].message, /db\.prod\.example|password|token/i);
  assert.equal(events[1].type, "connect");

  const queries = events.filter((event) => event.type === "query");
  const sqls = queries.map((event) => event.sql);
  const begin = sqls.indexOf("BEGIN");
  const createJournal = sqls.findIndex((sql) => sql.startsWith("CREATE TABLE IF NOT EXISTS schema_migrations"));
  const versionCheck = sqls.indexOf("SELECT 1 FROM schema_migrations WHERE version = $1");
  const migration = sqls.indexOf(fixedMigrationSql);
  const record = sqls.indexOf("INSERT INTO schema_migrations (version) VALUES ($1)");
  const commit = sqls.indexOf("COMMIT");
  assert.ok(sqls.indexOf(MIGRATION_ADVISORY_LOCK_SQL) < begin);
  assert.ok(begin < createJournal && createJournal < versionCheck && versionCheck < migration && migration < record && record < commit);
  assert.ok(sqls.indexOf(MIGRATION_ADVISORY_UNLOCK_SQL) > commit);
  assert.ok(queries.every((event) => event.client === "single-client"));
  assert.equal(events.at(-1).type, "release");
  assert.equal(events.at(-1).destroy, false);
  assert.deepEqual(queries.find((event) => event.sql === "SELECT 1 FROM schema_migrations WHERE version = $1").params, [PRODUCTION_MIGRATION_FILE]);
  assert.deepEqual(queries.find((event) => event.sql === "INSERT INTO schema_migrations (version) VALUES ($1)").params, [PRODUCTION_MIGRATION_FILE]);
  assert.equal(applyApprovedProductionMigration.length, 2);
  assert.ok(!sqls.includes("SELECT injected SQL"));
});

test("an already recorded production migration is refused and rolled back", async () => {
  const { events, pool } = makeHarness({ alreadyApplied: true });
  await assert.rejects(
    applyApprovedProductionMigration(pool, "default_db"),
    /already recorded in schema_migrations/
  );
  const sqls = events.filter((event) => event.type === "query").map((event) => event.sql);
  assert.ok(sqls.includes("ROLLBACK"));
  assert.ok(sqls.includes(MIGRATION_ADVISORY_UNLOCK_SQL));
  assert.ok(!sqls.includes(fixedMigrationSql));
  assert.ok(!sqls.includes("INSERT INTO schema_migrations (version) VALUES ($1)"));
});

test("journal creation happens inside the transaction and failure rolls back", async () => {
  const { events, pool } = makeHarness({ failCreate: true });
  await assert.rejects(applyApprovedProductionMigration(pool, "default_db"), /simulated journal creation error/);
  const queries = events.filter((event) => event.type === "query");
  const sqls = queries.map((event) => event.sql);
  assert.ok(sqls.indexOf("BEGIN") < sqls.findIndex((sql) => sql.startsWith("CREATE TABLE IF NOT EXISTS schema_migrations")));
  assert.ok(sqls.includes("ROLLBACK"));
  assert.ok(sqls.includes(MIGRATION_ADVISORY_UNLOCK_SQL));
  assert.ok(!sqls.includes("SELECT 1 FROM schema_migrations WHERE version = $1"));
  assert.ok(!sqls.includes(fixedMigrationSql));
  assert.ok(!sqls.includes("INSERT INTO schema_migrations (version) VALUES ($1)"));
  assert.ok(queries.every((event) => event.client === "single-client"));
});

test("a SQL failure rolls back without inserting the migration record and releases the lock", async () => {
  const { events, pool } = makeHarness({ failSql: true });
  await assert.rejects(
    applyApprovedProductionMigration(pool, "default_db"),
    /simulated SQL error/
  );
  const sqls = events.filter((event) => event.type === "query").map((event) => event.sql);
  assert.ok(sqls.includes("ROLLBACK"));
  assert.ok(sqls.includes(MIGRATION_ADVISORY_UNLOCK_SQL));
  assert.ok(!sqls.includes("INSERT INTO schema_migrations (version) VALUES ($1)"));
  assert.ok(!sqls.includes("COMMIT"));
});

test("a COMMIT failure attempts rollback and keeps the journal transaction on one client", async () => {
  const { events, pool } = makeHarness({ failCommit: true });
  await assert.rejects(applyApprovedProductionMigration(pool, "default_db"), /simulated commit error/);
  const queries = events.filter((event) => event.type === "query");
  const sqls = queries.map((event) => event.sql);
  assert.ok(sqls.indexOf("INSERT INTO schema_migrations (version) VALUES ($1)") < sqls.indexOf("COMMIT"));
  assert.ok(sqls.indexOf("COMMIT") < sqls.indexOf("ROLLBACK"));
  assert.ok(sqls.includes(MIGRATION_ADVISORY_UNLOCK_SQL));
  assert.ok(queries.every((event) => event.client === "single-client"));
});

test("a rollback failure destroys the client", async () => {
  const { events, pool } = makeHarness({ failSql: true, failRollback: true });
  await assert.rejects(applyApprovedProductionMigration(pool, "default_db"), /simulated SQL error/);
  assert.ok(events.some((event) => event.type === "query" && event.sql === "ROLLBACK"));
  assert.deepEqual(events.at(-1), { type: "release", client: "single-client", destroy: true });
});

test("an advisory unlock error destroys the client instead of returning it to the pool", async () => {
  const { events, pool } = makeHarness({ failUnlock: true });
  await applyApprovedProductionMigration(pool, "default_db");
  assert.ok(events.some((event) => event.type === "query" && event.sql === MIGRATION_ADVISORY_UNLOCK_SQL));
  assert.deepEqual(events.at(-1), { type: "release", client: "single-client", destroy: true });
});

function makeQueueClient({ alreadyApplied = [], failSql = null } = {}) {
  const events = [];
  const applied = new Set(alreadyApplied);
  let pending = null;
  let failingSql = failSql;
  const client = {
    id: "queue-client",
    async query(sql, params) {
      events.push({ client: this.id, sql, params });
      if (sql === "BEGIN") pending = new Set();
      if (sql === "SELECT 1 FROM schema_migrations WHERE version = $1") {
        return { rowCount: applied.has(params[0]) ? 1 : 0, rows: [] };
      }
      if (sql.startsWith("-- migration ") && sql === failingSql) throw new Error(`simulated failure: ${sql}`);
      if (sql === "INSERT INTO schema_migrations (version) VALUES ($1)") pending.add(params[0]);
      if (sql === "COMMIT") {
        for (const version of pending ?? []) applied.add(version);
        pending = null;
      }
      if (sql === "ROLLBACK") pending = null;
      return { rowCount: 1, rows: [] };
    },
  };
  return { client, events, applied, setFailSql(value) { failingSql = value; } };
}

test("migration filenames are sorted deterministically and reject paths", () => {
  assert.deepEqual(sortMigrationFiles([
    "2026120703_last.sql",
    "2026120701_first.sql",
    "2026120702_middle.sql",
  ]), [
    "2026120701_first.sql",
    "2026120702_middle.sql",
    "2026120703_last.sql",
  ]);
  assert.throws(() => sortMigrationFiles(["../outside.sql"]), /invalid SQL filename/);
});

test("production queue discovers the fixed directory and applies its files with one locked client", async () => {
  const { events, pool } = makeHarness();
  const originalWarn = console.warn;
  console.warn = (message) => events.push({ type: "warning", message });
  try {
    await applyApprovedProductionMigrations(pool, "default_db", [{ version: "attacker.sql", sql: "SELECT injected SQL" }]);
  } finally {
    console.warn = originalWarn;
  }
  const warning = events.find((event) => event.type === "warning");
  const queryEvents = events.filter((event) => event.type === "query");
  assert.match(warning.message, new RegExp(PRODUCTION_MIGRATION_FILE));
  assert.ok(events.indexOf(warning) < events.findIndex((event) => event.type === "connect"));
  assert.ok(queryEvents.some((event) => event.sql === fixedMigrationSql));
  assert.ok(!queryEvents.some((event) => event.sql === "SELECT injected SQL"));
  assert.ok(queryEvents.every((event) => event.client === "single-client"));
  const sqls = queryEvents.map((event) => event.sql);
  const begin = sqls.indexOf("BEGIN");
  const createJournal = sqls.findIndex((sql) => sql.startsWith("CREATE TABLE IF NOT EXISTS schema_migrations"));
  const migration = sqls.indexOf(fixedMigrationSql);
  const record = sqls.indexOf("INSERT INTO schema_migrations (version) VALUES ($1)");
  const commit = sqls.indexOf("COMMIT");
  assert.ok(sqls.indexOf(MIGRATION_ADVISORY_LOCK_SQL) < begin);
  assert.ok(begin < createJournal && createJournal < migration && migration < record && record < commit);
  assert.ok(sqls.indexOf(MIGRATION_ADVISORY_UNLOCK_SQL) > commit);
  assert.equal(applyApprovedProductionMigrations.length, 2);
});

test("production queue destroys its client when rollback or unlock fails", async () => {
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const rollbackFailure = makeHarness({ failSql: true, failRollback: true });
    await assert.rejects(applyApprovedProductionMigrations(rollbackFailure.pool, "default_db"), /queue was stopped/);
    assert.deepEqual(rollbackFailure.events.at(-1), { type: "release", client: "single-client", destroy: true });

    const unlockFailure = makeHarness({ failUnlock: true });
    await applyApprovedProductionMigrations(unlockFailure.pool, "default_db");
    assert.deepEqual(unlockFailure.events.at(-1), { type: "release", client: "single-client", destroy: true });
  } finally {
    console.warn = originalWarn;
  }
});

test("queue skips applied versions and applies new versions in sorted order on one client", async () => {
  const { client, events } = makeQueueClient({ alreadyApplied: ["2026120701_first.sql"] });
  const versions = sortMigrationFiles(["2026120702_second.sql", "2026120701_first.sql"]);
  const outcomes = await runMigrationQueueOnClient(client, versions.map((version) => ({
    version,
    sql: `-- migration ${version}`,
  })));
  assert.deepEqual(outcomes, [
    { version: "2026120701_first.sql", status: "skipped" },
    { version: "2026120702_second.sql", status: "applied" },
  ]);
  const sqls = events.map((event) => event.sql);
  assert.ok(sqls.indexOf("-- migration 2026120701_first.sql") === -1);
  assert.ok(sqls.indexOf("-- migration 2026120702_second.sql") > sqls.indexOf("SELECT 1 FROM schema_migrations WHERE version = $1", 0));
  assert.ok(events.every((event) => event.client === "queue-client"));
});

test("queue stops after failure, rolls back without recording that version, and resumes at the first pending version", async () => {
  const firstVersion = "2026120701_first.sql";
  const secondVersion = "2026120702_second.sql";
  const thirdVersion = "2026120703_third.sql";
  const entries = [firstVersion, secondVersion, thirdVersion].map((version) => ({ version, sql: `-- migration ${version}` }));
  const harness = makeQueueClient({ failSql: `-- migration ${secondVersion}` });

  await assert.rejects(runMigrationQueueOnClient(harness.client, entries), /queue was stopped/);
  assert.deepEqual([...harness.applied], [firstVersion]);
  assert.ok(!harness.events.some((event) => event.sql === `-- migration ${thirdVersion}`));
  assert.ok(harness.events.some((event) => event.sql === "ROLLBACK"));

  harness.setFailSql(null);
  harness.events.length = 0;
  const outcomes = await runMigrationQueueOnClient(harness.client, entries);
  assert.deepEqual(outcomes, [
    { version: firstVersion, status: "skipped" },
    { version: secondVersion, status: "applied" },
    { version: thirdVersion, status: "applied" },
  ]);
  assert.ok(!harness.events.some((event) => event.sql === `-- migration ${firstVersion}`));
  assert.ok(harness.events.findIndex((event) => event.sql === `-- migration ${secondVersion}`) < harness.events.findIndex((event) => event.sql === `-- migration ${thirdVersion}`));
});

\n