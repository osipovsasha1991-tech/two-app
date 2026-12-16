import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import { assertLocalIntegrationTestTarget, LOCAL_INTEGRATION_DB } from "../src/lib/local-integration-config-core.mjs";
import { runMigrationQueueOnClient, sortMigrationFiles } from "./migration-queue-core.mjs";
import { checkStagingDatabaseState, checkStagingRls, checkStagingSchema, verifyStagingCandidate,
  STAGING_ADVISORY_LOCK_SQL, STAGING_ADVISORY_UNLOCK_SQL, STAGING_BASELINE_SQL_FILE } from "./staging-db-core.mjs";
import { inspectRuntimeAccess, messagingRuntimeGrants } from "./staging-access.mjs";
import { validateProductionSchedulerConfig } from "./production-supervisor.mjs";

const { migratorRole, runtimeRole } = LOCAL_INTEGRATION_DB;
let phase = "guard";
const pass = label => console.info("[LOCAL_REHEARSAL] PASS " + label);

async function transaction(client, work, readOnly = false) {
  await client.query(readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
  try {
    const value = await work();
    await client.query(readOnly ? "ROLLBACK" : "COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function context(client, user, couple, invite = "") {
  await client.query(`SELECT set_config('app.user_id',$1,true), set_config('app.couple_id',$2,true),
    set_config('app.invitation_hash',$3,true), set_config('app.space_created','0',true),
    set_config('app.is_owner','0',true)`, [user, couple, invite]);
}

async function seed(client) {
  const owner = randomUUID(), partner = randomUUID(), couple = randomUUID();
  const hash = () => createHash("sha256").update(randomUUID()).digest("hex");
  const invitation = hash();
  await transaction(client, async () => {
    for (const id of [owner, partner]) {
      await client.query("INSERT INTO users (id,email,password_hash,email_verified_at) VALUES ($1,$2,'fixture',now())", [id, id + "@example.invalid"]);
    }
    await context(client, owner, "");
    await client.query("INSERT INTO couples (id,name) VALUES ($1,'Local pair')", [couple]);
    await client.query("INSERT INTO couple_members (couple_id,user_id,role) VALUES ($1,$2,'owner')", [couple, owner]);
    await client.query("INSERT INTO couple_entries (couple_id,kind,title,created_by) VALUES ($1,'memory','Historical record',$2)", [couple, owner]);
    await client.query(`INSERT INTO couple_invites (couple_id,code_hash,link_token_hash,created_by,expires_at)
      VALUES ($1,$2,$3,$4,now()+interval '1 hour')`, [couple, invitation, hash(), owner]);
  });
  await transaction(client, async () => {
    await context(client, partner, couple, invitation);
    await client.query("INSERT INTO couple_members (couple_id,user_id,role) VALUES ($1,$2,'member')", [couple, partner]);
    await client.query("UPDATE couple_invites SET redeemed_at=now(),redeemed_by=$1 WHERE code_hash=$2", [partner, invitation]);
  });
  return { owner, partner, couple };
}

async function boot(maintenance) {
  const port = maintenance ? "16201" : "16202";
  const args = maintenance ? ["scripts/maintenance.mjs"] : ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1"];
  // Do not pass migration credentials, delivery settings or app secrets to either child.
  const child = spawn(process.execPath, args, { stdio: "ignore", env: {
    NODE_ENV: "production", PORT: port, NEXT_TELEMETRY_DISABLED: "1", TWO_DEPLOYMENT_ENV: "local-integration",
  } });
  const done = once(child, "exit");
  const get = path => fetch("http://127.0.0.1:" + port + path, { redirect: "error", signal: AbortSignal.timeout(3000) });
  try {
    for (let n = 0; n < 100 && child.exitCode === null; n++) {
      const health = await get("/api/health").catch(() => null);
      if (health?.status === 204) {
        if (maintenance) assert.equal((await get("/api/auth/me")).status, 503);
        return;
      }
      await delay(250);
    }
    throw new Error("Local server not ready.");
  } finally {
    child.kill("SIGTERM");
    await done;
  }
}

async function rehearse() {
  const env = process.env;
  const target = assertLocalIntegrationTestTarget(env);
  assert.equal(env.TWO_DEPLOYMENT_ENV, "local-integration");
  assert.equal(env.TWO_LOCAL_INTEGRATION_EXECUTION, "container");
  assert.equal(env.TWO_TEST_DB_USER, migratorRole);
  assert.equal(env.TWO_TEST_DB_RUNTIME_USER, runtimeRole);
  const interrupt = process.argv[2] === "--interrupt";
  assert.equal(process.argv.length, interrupt ? 3 : 2);
  assert.throws(() => assertLocalIntegrationTestTarget({ ...env, TWO_TEST_DB_NAME: "two_stage" }));
  assert.throws(() => validateProductionSchedulerConfig({ TWO_DEPLOYMENT_ENV: "staging" }), /cannot run in staging/);
  const manifest = JSON.parse(await readFile("database/staging-5-2c.json", "utf8"));
  const baseline = await readFile(STAGING_BASELINE_SQL_FILE, "utf8");
  const versions = sortMigrationFiles((await readdir("database/migrations")).filter(name => name.endsWith(".sql")));
  const migrations = await Promise.all(versions.map(async version => {
    const sql = await readFile("database/migrations/" + version, "utf8");
    return { version, sql };
  }));
  verifyStagingCandidate(manifest, baseline, migrations);
  const config = { host: target.host, port: target.port, database: target.database,
    connectionTimeoutMillis: 5000, statement_timeout: 15000,
    ssl: { ca: await readFile(env.TWO_TEST_DB_CA_FILE, "utf8"), rejectUnauthorized: true } };
  const db = new Client({ ...config, user: migratorRole, password: env.TWO_TEST_DB_PASSWORD });
  const app = new Client({ ...config, user: runtimeRole, password: env.TWO_TEST_DB_RUNTIME_PASSWORD });
  const state = client => transaction(client, () => checkStagingDatabaseState(client, target,
    client === db ? migratorRole : runtimeRole, versions, migratorRole), true);
  const upgrade = async (count, expected) => {
    const results = await runMigrationQueueOnClient(db, migrations.slice(0, count), { requireJournal: true });
    assert.deepEqual(results.filter(item => item.status === "applied").map(item => item.version), versions.slice(count - expected, count));
    assert.deepEqual((await state(db)).registeredMigrationVersions, versions.slice(0, count));
    pass("applied=" + expected + " skipped=" + (count - expected));
  };
  const observe = async count => {
    phase = "boot-" + count;
    await boot(true);
    await boot(false);
    const snapshot = await state(db);
    assert.deepEqual(snapshot.registeredMigrationVersions, versions.slice(0, count));
    const hidden = await state(app);
    assert.equal(hidden.migrationLedgerStatus, "access-denied");
    assert.equal(hidden.migrationJournalExists, true);
    assert.equal(hidden.canInitialize, false);
    assert.equal(hidden.versionsKnown, false);
    assert.equal("pendingMigrationVersions" in hidden, false);
    pass("boot, maintenance, unchanged ledger, hidden from runtime at " + count);
  };
  try {
    phase = "empty-target";
    await db.connect();
    await app.connect();
    for (const client of [db, app]) {
      const check = await client.query(`SELECT NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole) AS safe
        FROM pg_roles WHERE rolname=current_user`);
      assert.equal(check.rows[0].safe, true);
      assert.equal((await state(client)).canInitialize, true);
    }
    await assert.rejects(transaction(app, () => checkStagingDatabaseState(app, { database: "two_stage" }, runtimeRole, versions, migratorRole), true), /identity/);
    await assert.rejects(transaction(app, () => checkStagingDatabaseState(app, target, migratorRole, versions, migratorRole), true), /identity/);
    await db.query(STAGING_ADVISORY_LOCK_SQL);
    assert.equal((await state(db)).canInitialize, true);
    phase = "historical-baseline";
    await transaction(db, async () => {
      await db.query("CREATE SCHEMA two_staging_meta AUTHORIZATION two_test_migrator");
      await db.query("REVOKE ALL ON SCHEMA two_staging_meta FROM PUBLIC,two_test_runtime");
      await db.query(`CREATE TABLE two_staging_meta.baseline_install (id integer primary key check(id=1),
          schema_sha256 text not null, installed_at timestamptz not null default now())`);
      await db.query(baseline);
      await db.query("INSERT INTO two_staging_meta.baseline_install (id,schema_sha256) VALUES (1,$1)", [manifest.baseline]);
    });
    assert.equal((await state(app)).migrationLedgerStatus, "journal-missing");
    phase = "historical-16";
    const history = await runMigrationQueueOnClient(db, migrations.slice(0, 16));
    assert.equal(history.filter(item => item.status === "applied").length, 16);
    await db.query("REVOKE ALL ON TABLE public.schema_migrations FROM two_test_runtime");
    const old = await app.query("SELECT FROM information_schema.tables WHERE table_schema='public' AND table_name='schema_migrations'");
    assert.equal(old.rowCount, 0);
    await assert.rejects(app.query("SELECT version FROM public.schema_migrations"), { code: "42501" });
    assert.deepEqual((await state(db)).pendingMigrationVersions, versions.slice(16));
    const a = await seed(app), b = await seed(app);
    pass("historical data, old false negative, SQLSTATE 42501, authority and prefix");
    await observe(16);
    if (interrupt) {
      phase = "interruption";
      await assert.rejects(runMigrationQueueOnClient(db, migrations.slice(0, 17), {
        requireJournal: true,
        onStep(status, stage) {
          if (stage === "apply_migration_sql" && status === "PASS") throw new Error("Injected interruption.");
        },
      }), error => error.cause?.cause?.message === "Injected interruption.");
      const column = await db.query("SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='calendar_event_exceptions' AND column_name='override'");
      assert.equal(column.rowCount, 0);
      assert.deepEqual((await state(db)).registeredMigrationVersions, versions.slice(0, 16));
      pass("DDL and ledger rolled back after interrupted version 17");
    }
    phase = "upgrade-to-web";
    await upgrade(30, 14);
    await observe(30);
    await assert.rejects(transaction(app, () => checkStagingSchema(app, target, runtimeRole, migratorRole), true), /membership guards/);
    phase = "finance-before";
    const payment = recipient => transaction(app, async () => {
      await context(app, a.partner, a.couple);
      return app.query(`INSERT INTO couple_finance_settlements
        (couple_id,from_user_id,to_user_id,amount,currency,settled_on,created_by)
        VALUES ($1,$2,$3,10,'RUB',CURRENT_DATE,$2) RETURNING id`, [a.couple, a.partner, recipient]);
    });
    const guard = { code: "23514", constraint: "couple_finance_settlement_member_scope" };
    await assert.rejects(payment(a.owner), guard);
    phase = "finance-after";
    await upgrade(31, 1);
    await assert.rejects(transaction(app, () => checkStagingSchema(app, target, runtimeRole, migratorRole), true), /membership guards/);
    assert.equal((await payment(a.owner)).rowCount, 1);
    await assert.rejects(payment(b.owner), guard);
    pass("partner failed before 31, succeeds after, foreign participant denied");
    phase = "upgrade-to-candidate";
    await upgrade(versions.length, versions.length - 31);
    await upgrade(versions.length, 0);
    await observe(versions.length);
    phase = "runtime-access";
    // Remove the test-only grants to exercise the exact, separately provisioned application ACL.
    await transaction(db, async () => {
      await db.query("REVOKE USAGE ON SCHEMA messaging FROM two_test_runtime");
      await db.query("REVOKE ALL ON ALL TABLES IN SCHEMA messaging FROM two_test_runtime");
      await assert.rejects(inspectRuntimeAccess(db, runtimeRole, migratorRole), /privileges/);
      for (const sql of messagingRuntimeGrants(runtimeRole)) await db.query(sql);
      await inspectRuntimeAccess(db, runtimeRole, migratorRole);
    });
    phase = "schema";
    await transaction(app, async () => {
      await checkStagingSchema(app, target, runtimeRole, migratorRole);
      phase = "rls";
      await checkStagingRls(app, target, runtimeRole, migratorRole);
      for (const pair of [a, b]) {
        for (const user of [pair.owner, pair.partner]) {
          await context(app, user, pair.couple);
          const entries = await app.query("SELECT couple_id,title FROM couple_entries");
          assert.deepEqual(entries.rows, [{ couple_id: pair.couple, title: "Historical record" }]);
          const members = await app.query("SELECT user_id,membership_id FROM couple_members WHERE couple_id=$1", [pair.couple]);
          assert.equal(members.rowCount, 2);
          assert.equal(new Set(members.rows.map(item => item.membership_id)).size, 2);
          const payments = await app.query("SELECT id FROM couple_finance_settlements");
          assert.equal(payments.rowCount, pair === a ? 1 : 0);
        }
      }
    }, true);
    await db.query(STAGING_ADVISORY_UNLOCK_SQL);
    pass("public and messaging ACL, FORCE RLS, two preserved isolated pairs");
  } finally {
    await Promise.allSettled([db.end(), app.end()]);
  }
}

try { await rehearse(); }
catch (error) {
  const code = /^[0-9A-Z]{5}$/u.test(error.code) ? error.code : "CHECK";
  const line = error.stack?.match(/(?:staging-db-core|staging-access|local-staging-rehearsal)\.mjs:\d+/u)?.[0];
  console.error("[LOCAL_REHEARSAL] FAIL", phase, code, line ?? "unknown");
  process.exitCode = 1;
}
