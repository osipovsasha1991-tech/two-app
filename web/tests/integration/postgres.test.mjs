import { hasBetaSeat } from "../../src/lib/staging-beta-core.mjs";
import { exerciseLocalCleanup } from "./local-cleanup.mjs";
import { inspect } from "../../scripts/messenger-preflight.mjs";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { Pool } from "pg";
import { randomBytes } from "node:crypto";
import { encrypt, keyring, wrap } from "../../src/lib/messaging/crypto.mjs";
import { runMigrationQueueOnClient, sortMigrationFiles } from "../../scripts/migration-queue-core.mjs";
import { processObjectDeletionBatch } from "../../src/lib/storage-cleanup-core.mjs";

const enabled = process.env.TWO_ENABLE_PG_INTEGRATION_TESTS === "1";
const confirmDisposable = "I_UNDERSTAND_THIS_DATABASE_IS_FOR_TESTS_ONLY";

function parseTargets(name, raw) {
  if (!raw) throw new Error(`${name} must be explicitly configured for PostgreSQL integration tests.`);
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error(`${name} must be valid JSON.`); }
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${name} must contain at least one exact target.`);
  return value.map((target) => {
    if (!target || typeof target.host !== "string" || !target.host || typeof target.database !== "string" || !target.database || !/^[1-9]\d{0,4}$/u.test(String(target.port)) || Number(target.port) > 65535) throw new Error(`${name} contains a malformed target.`);
    if (target.host !== target.host.trim() || target.database !== target.database.trim()) throw new Error(`${name} cannot contain surrounding whitespace.`);
    return { host: target.host, port: Number(target.port), database: target.database };
  });
}

function getTestConfig() {
  if (process.env.TWO_TEST_DB_DISPOSABLE !== confirmDisposable) throw new Error("TWO_TEST_DB_DISPOSABLE must explicitly confirm a disposable test database.");
  const required = [
    "TWO_TEST_DB_HOST", "TWO_TEST_DB_PORT", "TWO_TEST_DB_NAME", "TWO_TEST_DB_USER", "TWO_TEST_DB_PASSWORD",
    "TWO_TEST_DB_RUNTIME_USER", "TWO_TEST_DB_RUNTIME_PASSWORD", "TWO_TEST_DB_RUNTIME_ROLE",
  ];
  for (const name of required) if (!process.env[name]) throw new Error(`${name} is required when PostgreSQL integration tests are enabled.`);
  for (const name of ["TWO_TEST_DB_USER", "TWO_TEST_DB_RUNTIME_USER", "TWO_TEST_DB_RUNTIME_ROLE"]) {
    if (!/^[a-z_][a-z0-9_]{0,62}$/u.test(process.env[name])) throw new Error(`${name} must be a canonical PostgreSQL role name.`);
  }
  if (process.env.TWO_TEST_DB_RUNTIME_USER !== process.env.TWO_TEST_DB_RUNTIME_ROLE ||
      process.env.TWO_TEST_DB_RUNTIME_USER === process.env.TWO_TEST_DB_USER) {
    throw new Error("The test runtime login must be a separate role from the migration login.");
  }
  if (!/^[1-9]\d{0,4}$/u.test(process.env.TWO_TEST_DB_PORT) || Number(process.env.TWO_TEST_DB_PORT) > 65535) throw new Error("TWO_TEST_DB_PORT must be a canonical port number.");
  const target = { host: process.env.TWO_TEST_DB_HOST, port: Number(process.env.TWO_TEST_DB_PORT), database: process.env.TWO_TEST_DB_NAME };
  if (target.host !== target.host.trim() || target.database !== target.database.trim()) throw new Error("The test database target cannot contain surrounding whitespace.");
  const testTargets = parseTargets("TWO_TEST_DB_ALLOWLIST", process.env.TWO_TEST_DB_ALLOWLIST);
  const productionTargets = parseTargets("PRODUCTION_DB_TARGETS", process.env.PRODUCTION_DB_TARGETS);
  const matches = (item) => item.host === target.host && item.port === target.port && item.database === target.database;
  if (!testTargets.some(matches)) throw new Error("The test database is not in TWO_TEST_DB_ALLOWLIST.");
  if (productionTargets.some(matches)) throw new Error("The test database matches a production target.");
  return target;
}

function quoteRoleName(role) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/u.test(role)) throw new Error("A test database role name is invalid.");
  return `"${role}"`;
}

async function setContext(client, userId, coupleId = "", { owner = false, invitationHash = "", storageWorker = false } = {}) {
  await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
  await client.query("SELECT set_config('app.couple_id', $1, true)", [coupleId]);
  await client.query("SELECT set_config('app.is_owner', $1, true)", [owner ? "1" : "0"]);
  await client.query("SELECT set_config('app.invitation_hash', $1, true)", [invitationHash]);
  await client.query("SELECT set_config('app.space_created', '0', true)");
  await client.query("SELECT set_config('app.signup_user_id', '', true)");
  await client.query("SELECT set_config('app.storage_worker', $1, true)", [storageWorker ? "1" : "0"]);
}

async function addInvite(client, coupleId, userId) {
  const codeHash = createHash("sha256").update(randomUUID()).digest("hex");
  const tokenHash = createHash("sha256").update(randomUUID()).digest("hex");
  await client.query(
    `INSERT INTO couple_invites (couple_id, code_hash, link_token_hash, created_by, expires_at)
     VALUES ($1, $2, $3, $4, NOW() + INTERVAL '1 hour')`,
    [coupleId, codeHash, tokenHash, userId]
  );
  return codeHash;
}

async function joinUsingInvite(pool, userId, inviteHash) {
  const client = await pool.connect();
  let destroy = false;
  try {
    await client.query("BEGIN");
    await setContext(client, userId, "", { invitationHash: inviteHash });
    const found = await client.query(
      "SELECT id, couple_id FROM couple_invites WHERE code_hash = $1 AND redeemed_at IS NULL AND expires_at > NOW()",
      [inviteHash]
    );
    if (!found.rowCount) { await client.query("ROLLBACK"); return false; }
    const { id: inviteId, couple_id: coupleId } = found.rows[0];
    await client.query("SELECT set_config('app.couple_id', $1, true)", [coupleId]);
    await client.query("SELECT id FROM couples WHERE id = $1 FOR UPDATE", [coupleId]);
    // Same lock as couples/join. Owner-only UPDATE policy can filter the row
    // in the SELECT FOR UPDATE above for both incoming users.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))",[coupleId]);
    const count = await client.query("SELECT count(*)::int AS count FROM couple_members WHERE couple_id = $1", [coupleId]);
    if (count.rows[0].count >= 2) { await client.query("ROLLBACK"); return false; }
    await client.query("INSERT INTO couple_members (couple_id, user_id, role) VALUES ($1, $2, 'member')", [coupleId, userId]);
    // A concurrent session must see the membership lock even when UPDATE RLS hid the couple row.
    const other = await pool.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1::text,340)) AS acquired", [coupleId]);
    assert.equal(other.rows[0].acquired, false);
    await client.query("UPDATE couple_invites SET redeemed_by = $1, redeemed_at = NOW() WHERE id = $2", [userId, inviteId]);
    await client.query("COMMIT");
    return true;
  } catch (error) {
    let rolledBack = true;
    try { await client.query("ROLLBACK"); } catch { destroy = true; rolledBack = false; }
    if (rolledBack && error?.code === "23514" && error?.message === "A TWO space can have at most two members") return false;
    throw error;
  } finally { client.release(destroy); }
}

// Two real PostgreSQL transactions compete for the last beta place. Keep
// fixtures in a fresh schema on the local disposable target, never in public.
async function exerciseBetaCapacity(pool, runtimePool, role) {
  const name = "beta_test_" + randomBytes(10).toString("hex");
  const env = {
    TWO_DEPLOYMENT_ENV: "staging", APP_URL: "https://stage.only-two.ru", DB_NAME: "two_stage",
    STAGING_BETA_ENABLED: "1", STAGING_SMTP_ALLOWED_RECIPIENTS: '["apple@example.invalid"]',
  };
  await pool.query(`CREATE SCHEMA ${name}`);
  try {
    await pool.query(`CREATE TABLE ${name}.users (email text NOT NULL UNIQUE)`);
    await pool.query(`GRANT USAGE ON SCHEMA ${name} TO ${role}`);
    await pool.query(`GRANT SELECT, INSERT ON ${name}.users TO ${role}`);
    await pool.query(`INSERT INTO ${name}.users VALUES ('apple@example.invalid')`);
    await pool.query(`INSERT INTO ${name}.users SELECT n || '@two.invalid' FROM generate_series(1,19) AS n`);
    async function apply(email) {
      const client = await runtimePool.connect();
      let done = false;
      try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await client.query(`SET LOCAL search_path TO ${name}, pg_catalog`);
        await client.query("SET LOCAL lock_timeout = '10s'");
        const allowed = await hasBetaSeat(client, env);
        if (allowed) await client.query("INSERT INTO users (email) VALUES ($1)", [email]);
        await client.query(allowed ? "COMMIT" : "ROLLBACK");
        done = true;
        return allowed;
      } finally { client.release(!done); }
    }
    const results = await Promise.allSettled([apply("a@two.invalid"), apply("b@two.invalid")]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
    assert.equal(results.filter(result => result.value).length, 1);
    assert.equal(await apply("c@two.invalid"), false);
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${name}.users`)).rows[0].n, 21);
  } finally {
    await pool.query(`DROP TABLE IF EXISTS ${name}.users`);
    await pool.query(`DROP SCHEMA ${name}`);
  }
}

test("PostgreSQL integration: migrations, RLS isolation, concurrent membership, and outbox", {
  skip: !enabled && "Set TWO_ENABLE_PG_INTEGRATION_TESTS=1 and an exact disposable TWO_TEST_DB_* target to run this test.",
}, async () => {
  const target = getTestConfig();
  let ssl = false;
  if (process.env.TWO_TEST_DB_SSL === "1") {
    if (!process.env.TWO_TEST_DB_CA_FILE) throw new Error("TWO_TEST_DB_CA_FILE is required when TWO_TEST_DB_SSL=1.");
    ssl = { ca: await readFile(process.env.TWO_TEST_DB_CA_FILE, "utf8"), rejectUnauthorized: true };
  } else if (process.env.TWO_TEST_DB_SSL !== undefined && process.env.TWO_TEST_DB_SSL !== "0") {
    throw new Error("TWO_TEST_DB_SSL must be 0 or 1.");
  }

  const pool = new Pool({ host: target.host, port: target.port, database: target.database, user: process.env.TWO_TEST_DB_USER, password: process.env.TWO_TEST_DB_PASSWORD, ssl, max: 4, connectionTimeoutMillis: 5000 });
  let runtimePool;
  const fixtureUsers = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const coupleIds = [randomUUID(), randomUUID()];
  const outboxKeys = [];
  const calendarFixtures = {};
  const albumFixtures = {};
  const memoriesFixtures = {};
  const collectionFixtures = {};
  let fixtureUsersCreated = false;
  let firstCoupleOwnerIndex = 0;
  try {
    const current = await pool.query("SELECT current_database() AS database");
    assert.equal(current.rows[0].database, target.database, "Connected database must match the exact allowlisted test target.");

    const journal = await pool.query("SELECT to_regclass('public.schema_migrations') AS name");
    const publicTables = await pool.query(
      "SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'schema_migrations'"
    );
    if (!journal.rows[0].name) {
      if (publicTables.rows[0].count !== 0) throw new Error("Refusing to bootstrap a non-empty test database without a migration journal.");
      const bootstrap = await readFile(new URL("../../database/test-bootstrap.sql", import.meta.url), "utf8");
      const client = await pool.connect();
      let lockAcquired = false;
      let destroy = false;
      try {
        await client.query("SELECT pg_advisory_lock(hashtext('two-schema-migrations'))");
        lockAcquired = true;
        await client.query("BEGIN");
        try { await client.query(bootstrap); await client.query("COMMIT"); }
        catch (error) { try { await client.query("ROLLBACK"); } catch { destroy = true; } throw error; }
        const directory = new URL("../../database/migrations/", import.meta.url);
        const entries = await readdir(directory, { withFileTypes: true });
        const versions = sortMigrationFiles(entries.filter((entry) => entry.isFile() && entry.name.endsWith(".sql")).map((entry) => entry.name));
        const migrations = await Promise.all(versions.map(async (version) => ({ version, sql: await readFile(new URL(`../../database/migrations/${version}`, import.meta.url), "utf8") })));
        const previousReleaseLastVersion = "2026121303_rich_messaging.sql";
        const previousReleaseIndex = versions.indexOf(previousReleaseLastVersion);
        assert.ok(previousReleaseIndex >= 0, "The known previous release migration must remain in the queue.");
        const priorRelease = migrations.slice(0, previousReleaseIndex + 1);
        const priorOutcomes = await runMigrationQueueOnClient(client, priorRelease);
        assert.deepEqual(priorOutcomes.map((item) => item.status), priorRelease.map(() => "applied"), "The previous release schema must build from the test baseline.");
        const pushRelease = migrations.slice(0, previousReleaseIndex + 2);
        const probe = phase => inspect(client, pushRelease.map(item => item.version), phase, target.database, process.env.TWO_TEST_DB_USER, ()=>{});
        await probe("before");
        const legacy=randomUUID();
        await client.query("BEGIN");
        await setContext(client,legacy);
        await client.query("SELECT set_config('app.notification_worker','1',true)");
        await client.query("INSERT INTO users(id,email,password_hash) VALUES($1,$2,'test')",[legacy,legacy+"@example.invalid"]);
        await client.query("INSERT INTO user_notification_settings(user_id,events_enabled) VALUES($1,false)",[legacy]);
        const insertDevice=`INSERT INTO user_push_subscriptions(user_id,endpoint_hash,encrypted_subscription,encryption_iv,encryption_tag)
          VALUES($1,$2,$3,$4,$5) RETURNING id`;
        const device=async()=> (await client.query(insertDevice,[legacy,randomBytes(32),randomBytes(32),randomBytes(12),randomBytes(16)])).rows[0].id;
        const existing=await device();
        const enqueue=(kind,id)=>client.query("INSERT INTO notification_delivery_outbox(user_id,subscription_id,delivery_key,kind,scheduled_at) VALUES($1,$2,$3,$3,now())",[legacy,id,kind]);
        await enqueue("birthday",existing);
        await client.query("COMMIT");
        const upgradeOutcomes = await runMigrationQueueOnClient(client, pushRelease);
        assert.deepEqual(upgradeOutcomes.map((item) => item.version), pushRelease.map(item => item.version), "Upgrade must process every migration in filename order.");
        assert.ok(upgradeOutcomes.slice(0, previousReleaseIndex + 1).every((item) => item.status === "skipped"), "Already registered previous-release versions must be skipped.");
        assert.ok(upgradeOutcomes.slice(previousReleaseIndex + 1).every((item) => item.status === "applied"), "Only changes after the previous release should be applied.");
        await probe("after");
        await client.query("BEGIN");
        await setContext(client,legacy);
        await client.query("SELECT set_config('app.notification_worker','1',true)");
        const preserved=()=>client.query(`SELECT 1 FROM user_push_subscriptions s JOIN user_notification_settings n USING(user_id)
          JOIN notification_delivery_outbox o ON o.subscription_id=s.id WHERE s.id=$1 AND s.session_id IS NULL
          AND NOT n.events_enabled AND n.messages_enabled AND NOT n.message_sounds AND o.kind='birthday'`,[existing]);
        assert.equal((await preserved()).rowCount,1);
        const fresh=await device(); // old client column list on the expanded schema
        await enqueue("task",fresh);
        const session=(await client.query("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 hour') RETURNING id",[legacy,randomBytes(32).toString("hex")])).rows[0].id;
        await client.query("UPDATE user_push_subscriptions SET session_id=$1 WHERE id=$2",[session,fresh]);
        await client.query("DELETE FROM sessions WHERE id=$1",[session]);
        assert.equal((await client.query("SELECT FROM notification_delivery_outbox WHERE subscription_id=$1",[fresh])).rowCount,0);
        assert.equal((await preserved()).rowCount,1);
        await enqueue("message",existing);
        await client.query("COMMIT");
        await assert.rejects(probe("rollback"),/legacy worker compatibility/);
        await client.query("DELETE FROM users WHERE id=$1",[legacy]);
        await probe("rollback");
        const backendUpgrade = await runMigrationQueueOnClient(client,migrations.slice(0,32));
        assert.deepEqual(backendUpgrade.filter(item=>item.status==="applied").map(item=>item.version),
          ["2026121501_finance_member_scope.sql","2026121502_serialize_member_limit.sql"]);
        const calendarUpgrade = await runMigrationQueueOnClient(client, migrations.slice(0,34));
        assert.deepEqual(calendarUpgrade.map(item=>item.version),versions.slice(0,34));
        assert.deepEqual(calendarUpgrade.filter(item=>item.status==="applied").map(item=>item.version),
          ["2026121701_calendar_partner_reminders.sql","2026121801_calendar_rollback_safety.sql"]);
        const vehicleUpgrade = await runMigrationQueueOnClient(client, migrations);
        assert.deepEqual(vehicleUpgrade.map(item=>item.version),versions);
        assert.deepEqual(vehicleUpgrade.filter(item=>item.status==="applied").map(item=>item.version),
          ["2026121901_vehicles.sql", "2026121902_vehicle_files_and_reminders.sql", "2026121903_shared_space_name.sql", "2026122001_account_deletion_requests.sql", "2026122002_vehicle_file_authorship.sql", "2026122003_account_erasure.sql", "2026122004_safety.sql"]);
        const rerunOutcomes = await runMigrationQueueOnClient(client, migrations);
        assert.ok(rerunOutcomes.every((item) => item.status === "skipped"), "A repeated full queue must be idempotently skipped.");
      } catch (error) { if (error?.destroyClient) destroy = true; throw error; }
      finally {
        if (lockAcquired) {
          try { await client.query("SELECT pg_advisory_unlock(hashtext('two-schema-migrations'))"); }
          catch { destroy = true; }
        }
        client.release(destroy);
      }
    } else {
      const client = await pool.connect();
      let lockAcquired = false;
      let destroy = false;
      try {
        await client.query("SELECT pg_advisory_lock(hashtext('two-schema-migrations'))");
        lockAcquired = true;
        const directory = new URL("../../database/migrations/", import.meta.url);
        const entries = await readdir(directory, { withFileTypes: true });
        const versions = sortMigrationFiles(entries.filter((entry) => entry.isFile() && entry.name.endsWith(".sql")).map((entry) => entry.name));
        const migrations = await Promise.all(versions.map(async (version) => ({ version, sql: await readFile(new URL(`../../database/migrations/${version}`, import.meta.url), "utf8") })));
        const outcomes = await runMigrationQueueOnClient(client, migrations);
        assert.equal(outcomes.length, versions.length, "The queue must account for every migration version.");
        assert.ok(outcomes.every((item) => item.status === "applied" || item.status === "skipped"));
      } catch (error) { if (error?.destroyClient) destroy = true; throw error; }
      finally {
        if (lockAcquired) {
          try { await client.query("SELECT pg_advisory_unlock(hashtext('two-schema-migrations'))"); }
          catch { destroy = true; }
        }
        client.release(destroy);
      }
    }

    const versions = await pool.query("SELECT version FROM schema_migrations ORDER BY version");
    const migrationFiles = sortMigrationFiles((await readdir(new URL("../../database/migrations/", import.meta.url))).filter((name) => name.endsWith(".sql")));
    assert.deepEqual(versions.rows.map((row) => row.version), migrationFiles);
    const linkCheck = await pool.query(`
      SELECT a.atttypid::regtype::text AS type, i.indisunique AS is_unique,
             i.indisvalid AS valid,
             lower(regexp_replace(pg_get_expr(i.indpred, i.indrelid), '[()]', '', 'g')) AS predicate
      FROM pg_attribute a
      JOIN pg_index i ON i.indrelid = 'public.couple_invites'::regclass AND i.indexrelid = 'public.couple_invites_link_token_hash_unique'::regclass
      WHERE a.attrelid = 'public.couple_invites'::regclass AND a.attname = 'link_token_hash' AND NOT a.attisdropped
    `);
    assert.equal(linkCheck.rows[0]?.type, "text");
    assert.equal(linkCheck.rows[0]?.is_unique, true);
    assert.equal(linkCheck.rows[0]?.valid, true);
    assert.match(linkCheck.rows[0]?.predicate ?? "", /link_token_hash is not null/u);

    const runtimeRole = quoteRoleName(process.env.TWO_TEST_DB_RUNTIME_ROLE);
    const migrationRole = quoteRoleName(process.env.TWO_TEST_DB_USER);
    await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${runtimeRole}`);
    await pool.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${runtimeRole}`);
    await pool.query(`REVOKE ALL ON TABLE schema_migrations FROM ${runtimeRole}`);
    await pool.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${migrationRole} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${runtimeRole}`);
    await pool.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${migrationRole} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${runtimeRole}`);
    runtimePool = new Pool({
      host: target.host,
      port: target.port,
      database: target.database,
      user: process.env.TWO_TEST_DB_RUNTIME_USER,
      password: process.env.TWO_TEST_DB_RUNTIME_PASSWORD,
      ssl,
      max: 4,
      connectionTimeoutMillis: 5000,
    });
    const runtimeIdentity = await runtimePool.query(`
      SELECT current_user,
             r.rolsuper,
             r.rolbypassrls,
             has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_schema,
             pg_has_role(current_user, $1, 'MEMBER') AS can_assume_migrator,
             has_table_privilege(current_user, 'public.schema_migrations', 'SELECT') AS can_read_migration_journal,
             EXISTS (SELECT 1 FROM pg_tables t WHERE t.schemaname='public' AND t.tableowner=current_user) AS owns_tables
      FROM pg_roles r WHERE r.rolname=current_user
    `, [process.env.TWO_TEST_DB_USER]);
    assert.equal(runtimeIdentity.rows[0]?.current_user, process.env.TWO_TEST_DB_RUNTIME_ROLE);
    assert.equal(runtimeIdentity.rows[0]?.rolsuper, false, "runtime role must not be a superuser");
    assert.equal(runtimeIdentity.rows[0]?.rolbypassrls, false, "runtime role must not bypass RLS");
    assert.equal(runtimeIdentity.rows[0]?.can_create_schema, false, "runtime role must not create schema objects");
    assert.equal(runtimeIdentity.rows[0]?.can_assume_migrator, false, "runtime role must not assume the migration role");
    assert.equal(runtimeIdentity.rows[0]?.can_read_migration_journal, false, "runtime role must not read the migration ledger");
    assert.equal(runtimeIdentity.rows[0]?.owns_tables, false, "runtime role must not own application tables");

    if (target.host === "postgres" && target.database === "two_local_test") {
      await exerciseBetaCapacity(pool, runtimePool, runtimeRole);
    }

    for (const id of fixtureUsers) await pool.query("INSERT INTO users (id, email, password_hash, email_verified_at) VALUES ($1, $2, 'integration-only', NOW())", [id, `${id}@integration.invalid`]);
    fixtureUsersCreated = true;

    const deletion = await runtimePool.connect();
    try {
      await deletion.query("BEGIN");
      await setContext(deletion, fixtureUsers[0]);
      const enqueue = "INSERT INTO account_deletion_requests (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING";
      assert.equal((await deletion.query(enqueue, [fixtureUsers[0]])).rowCount, 1);
      assert.equal((await deletion.query(enqueue, [fixtureUsers[0]])).rowCount, 0);
      assert.equal((await deletion.query("SELECT FROM account_deletion_requests WHERE due_at-requested_at=interval '168 hours'")).rowCount, 1);
      await setContext(deletion, fixtureUsers[1]);
      assert.equal((await deletion.query("SELECT FROM account_deletion_requests")).rowCount, 0);
      await assert.rejects(deletion.query(enqueue, [fixtureUsers[0]]), { code:"42501" });
    } finally {
      await deletion.query("ROLLBACK");
      deletion.release();
    }

    const setup = await pool.connect();
    let firstCoupleId;
    let competingInvites;
    try {
      await setup.query("BEGIN");
      await setContext(setup, fixtureUsers[0]);
      firstCoupleId = (await setup.query("INSERT INTO couples (id, name) VALUES ($1, 'RLS test A') RETURNING id", [coupleIds[0]])).rows[0].id;
      await setup.query("INSERT INTO couple_members (couple_id, user_id, role) VALUES ($1, $2, 'owner')", [firstCoupleId, fixtureUsers[0]]);
      await setup.query("INSERT INTO couple_entries (couple_id, kind, title, created_by) VALUES ($1, 'memory', 'Private A', $2)", [firstCoupleId, fixtureUsers[0]]);
      albumFixtures.first = (await setup.query("INSERT INTO couple_albums (couple_id, title, created_by) VALUES ($1, 'Album A', $2) RETURNING id", [firstCoupleId, fixtureUsers[0]])).rows[0].id;
      await setup.query("INSERT INTO couple_photos (couple_id, album_id, object_key, content_type, byte_size, created_by) VALUES ($1, $2, $3, 'image/png', 8, $4)", [firstCoupleId, albumFixtures.first, `couples/${firstCoupleId}/${randomUUID()}`, fixtureUsers[0]]);
      // Exercise the actual route SQL under runtime RLS without creating S3 objects.
      await setup.query("SAVEPOINT album_pages");
      const source = await readFile(new URL("../../src/app/api/couples/photos/route.ts", import.meta.url), "utf8");
      const sql = source.match(/SELECT to_char\(COALESCE\(p\.taken_at[\s\S]*?LIMIT \$10::integer/u)?.[0];
      assert.ok(sql);
      const synthetic = await setup.query(`INSERT INTO couple_photos (couple_id,object_key,content_type,byte_size,visibility,owner_user_id,created_by,taken_at)
        SELECT $1,'couples/'||$1::uuid||'/'||gen_random_uuid(),'image/png',8,'shared',$2,$2,
          '2026-01-01 12:00:00.123456+00'::timestamptz + (i % 3) * interval '1 microsecond'
        FROM generate_series(1,105) i RETURNING id`, [firstCoupleId, fixtureUsers[0]]);
      await setup.query(`INSERT INTO couple_album_photos(couple_id,album_id,photo_id,sort_order)
      SELECT $1,$2,id,(row_number() OVER (ORDER BY id)/19)::int FROM unnest($3::uuid[]) AS photos(id)`,
      [firstCoupleId, albumFixtures.first, synthetic.rows.map(row => row.id)]);
      for (const album of [albumFixtures.first, null]) {
        const page = async (limit, last) => (await setup.query(sql, [firstCoupleId, album, null, null, false,
          null, "", last?.cursorTime ?? null, last?.id ?? null, limit, fixtureUsers[0], false, last?.albumSortOrder ?? null, null])).rows;
        const full = await page(200);
        assert.ok(full.length >= 105);
        const pages = [];
        for (let i = 0; i < 3; i++) pages.push(...await page(48, pages.at(-1)));
        assert.deepEqual(pages.map(row => row.id), full.map(row => row.id));
      }
      await setup.query("ROLLBACK TO SAVEPOINT album_pages");
      memoriesFixtures.privateAlbum = (await setup.query(`INSERT INTO couple_albums (couple_id,title,visibility,owner_user_id,created_by)
        VALUES ($1,'Personal A','private',$2,$2) RETURNING id`, [firstCoupleId, fixtureUsers[0]])).rows[0].id;
      memoriesFixtures.privatePhoto = randomUUID();
      await setup.query(`INSERT INTO couple_photos (id,couple_id,object_key,content_type,byte_size,visibility,owner_user_id,created_by)
        VALUES ($1,$2,$3,'image/png',8,'private',$4,$4)`, [memoriesFixtures.privatePhoto, firstCoupleId, `couples/${firstCoupleId}/${randomUUID()}`, fixtureUsers[0]]);
      await setup.query("INSERT INTO couple_album_photos (couple_id,album_id,photo_id) VALUES ($1,$2,$3)", [firstCoupleId, memoriesFixtures.privateAlbum, memoriesFixtures.privatePhoto]);
      calendarFixtures.sharedPersonal = (await setup.query(`INSERT INTO calendar_events (owner_user_id, title, starts_at, visibility, created_by)
        VALUES ($1, 'Shared personal event', '2026-12-10T10:00:00Z', 'partner', $1) RETURNING id`, [fixtureUsers[0]])).rows[0].id;
      calendarFixtures.privatePersonal = (await setup.query(`INSERT INTO calendar_events (owner_user_id, title, starts_at, visibility, created_by)
        VALUES ($1, 'Private personal event', '2026-12-11T10:00:00Z', 'private', $1) RETURNING id`, [fixtureUsers[0]])).rows[0].id;
      calendarFixtures.coupleRecurring = (await setup.query(`INSERT INTO calendar_events (couple_id, title, starts_at, visibility, created_by, recurrence)
        VALUES ($1, 'Couple recurring event', '2026-12-01T10:00:00Z', 'partner', $2, '{"frequency":"weekly","interval":1,"until":"2026-12-31"}') RETURNING id`, [firstCoupleId, fixtureUsers[0]])).rows[0].id;
      collectionFixtures.event = (await setup.query("INSERT INTO calendar_events (couple_id, title, starts_at, created_by) VALUES ($1, 'Date idea calendar event', '2026-12-20T18:00:00Z', $2) RETURNING id", [firstCoupleId, fixtureUsers[0]])).rows[0].id;
      collectionFixtures.entry = (await setup.query(`INSERT INTO couple_entries (couple_id, kind, title, collection_category, calendar_event_id, created_by)
        VALUES ($1, 'collection', 'Collection date idea', 'date_idea', $2, $3) RETURNING id`, [firstCoupleId, collectionFixtures.event, fixtureUsers[0]])).rows[0].id;
      await setup.query("INSERT INTO calendar_event_exceptions (event_id, occurrence_start, created_by) VALUES ($1, '2026-12-08T10:00:00Z', $2)", [calendarFixtures.coupleRecurring, fixtureUsers[0]]);
      await setup.query(`INSERT INTO couple_photos (couple_id, calendar_event_id, is_favorite, object_key, content_type, byte_size, caption, created_by)
        VALUES ($1, $2, TRUE, $3, 'image/png', 8, 'Event memory', $4)`, [firstCoupleId, calendarFixtures.coupleRecurring, `couples/${firstCoupleId}/${randomUUID()}`, fixtureUsers[0]]);
      competingInvites = [await addInvite(setup, firstCoupleId, fixtureUsers[0]), await addInvite(setup, firstCoupleId, fixtureUsers[0])];
      await setContext(setup, fixtureUsers[3]);
      const otherCouple = (await setup.query("INSERT INTO couples (id, name) VALUES ($1, 'RLS test B') RETURNING id", [coupleIds[1]])).rows[0].id;
      await setup.query("SELECT set_config('app.couple_id', $1, true)", [otherCouple]);
      await setup.query("INSERT INTO couple_members (couple_id, user_id, role) VALUES ($1, $2, 'owner')", [otherCouple, fixtureUsers[3]]);
      await setup.query("INSERT INTO couple_entries (couple_id, kind, title, created_by) VALUES ($1, 'memory', 'Private B', $2)", [otherCouple, fixtureUsers[3]]);
      albumFixtures.second = (await setup.query("INSERT INTO couple_albums (couple_id, title, created_by) VALUES ($1, 'Album B', $2) RETURNING id", [otherCouple, fixtureUsers[3]])).rows[0].id;
      await setup.query("INSERT INTO couple_photos (couple_id, album_id, object_key, content_type, byte_size, created_by) VALUES ($1, $2, $3, 'image/png', 8, $4)", [otherCouple, albumFixtures.second, `couples/${otherCouple}/${randomUUID()}`, fixtureUsers[3]]);
      calendarFixtures.otherCouple = (await setup.query("INSERT INTO calendar_events (couple_id, title, starts_at, created_by) VALUES ($1, 'Other couple event', '2026-12-12T10:00:00Z', $2) RETURNING id", [otherCouple, fixtureUsers[3]])).rows[0].id;
      await setup.query("COMMIT");
    } catch (error) {
      try { await setup.query("ROLLBACK"); } catch { setup.release(true); }
      throw error;
    } finally { setup.release(); }

    const joined = await Promise.all([
      joinUsingInvite(runtimePool, fixtureUsers[1], competingInvites[0]),
      joinUsingInvite(runtimePool, fixtureUsers[2], competingInvites[1]),
    ]);
    assert.equal(joined.filter(Boolean).length, 1, "Two concurrent invite redemptions must not exceed the two-member limit.");
    const partnerIndex = joined[0] ? 1 : 2;
    const shopping = await runtimePool.connect();
    try {
      await shopping.query("BEGIN");
      const partner = fixtureUsers[partnerIndex];
      await setContext(shopping, partner, firstCoupleId);
      const list = await shopping.query("INSERT INTO couple_shopping_lists(couple_id, name, created_by) VALUES ($1,'Pagination',$2) RETURNING id", [firstCoupleId, partner]);
      const listId = list.rows[0].id;
      await shopping.query(`INSERT INTO couple_entries(couple_id,kind,title,collection_category,shopping_list_id,created_by,sort_order)
        SELECT $1,'collection','Product '||i,'shopping',$2,$3,i FROM generate_series(1,201) i`, [firstCoupleId, listId, partner]);
      const route = await readFile(new URL("../../src/app/api/couples/entries/route.ts", import.meta.url), "utf8");
      const sql = route.match(/SELECT entry\.id, entry\.kind[\s\S]*?LIMIT 200 OFFSET \$5::bigint/u)?.[0];
      assert.ok(sql);
      const page = offset => shopping.query(sql, [firstCoupleId, "collection", "shopping", listId, offset]);
      assert.equal((await page(0)).rowCount, 200);
      await setContext(shopping, fixtureUsers[0], firstCoupleId, { owner: true });
      assert.deepEqual((await page(200)).rows.map(item => item.title), ["Product 201"]);
      await setContext(shopping, fixtureUsers[3], coupleIds[1], { owner: true });
      assert.equal((await page(200)).rowCount, 0);
    } finally {
      try { await shopping.query("ROLLBACK"); } finally { shopping.release(); }
    }
    const finance = await runtimePool.connect();
    try {
      await finance.query("BEGIN");
      await setContext(finance, fixtureUsers[partnerIndex], firstCoupleId);
      assert.equal((await finance.query("SELECT user_id FROM couple_members WHERE couple_id=$1 FOR KEY SHARE",[firstCoupleId])).rowCount,0);
      await finance.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))",[firstCoupleId]);
      assert.equal((await finance.query("SELECT user_id FROM couple_members WHERE couple_id=$1",[firstCoupleId])).rowCount,2);
      const transfer = (recipient) => finance.query(`INSERT INTO couple_finance_settlements
        (couple_id,from_user_id,to_user_id,amount,currency,settled_on,created_by)
        VALUES ($1,$2,$3,10,'RUB',CURRENT_DATE,$2)`, [firstCoupleId, fixtureUsers[partnerIndex], recipient]);
      assert.equal((await transfer(fixtureUsers[0])).rowCount, 1);
      await assert.rejects(transfer(fixtureUsers[3]), { code: "23514", constraint: "couple_finance_settlement_member_scope" });
    } finally {
      try { await finance.query("ROLLBACK"); } finally { finance.release(); }
    }
    const chatId=randomUUID();
    const chat=await runtimePool.connect();
    try {
      await chat.query("BEGIN");
      await setContext(chat,fixtureUsers[0],firstCoupleId,{owner:true});
      const policies=await chat.query("SELECT relrowsecurity AND relforcerowsecurity secure FROM pg_class WHERE relnamespace='messaging'::regnamespace AND relkind='r'");
      assert.equal(policies.rows.length,7);
      assert.ok(policies.rows.every(r=>r.secure));
      const seats=(await chat.query("SELECT user_id,membership_id FROM couple_members WHERE couple_id=$1 ORDER BY user_id",[firstCoupleId])).rows;
      const [a,b]=seats;
      await chat.query("INSERT INTO messaging.conversations(id,couple_id,first_user,second_user,first_join,second_join) VALUES($1,$2,$3,$4,$5,$6)",
        [chatId,firstCoupleId,a.user_id,b.user_id,a.membership_id,b.membership_id]);
      const ring=keyring({TWO_MESSAGING_KEK:randomBytes(32).toString("base64url")});
      const dek=randomBytes(32), mid=randomUUID(), text="synthetic-"+randomUUID();
      await chat.query("INSERT INTO messaging.conversation_keys(conversation_id,kek_version,wrapped) VALUES($1,1,$2)",[chatId,wrap(ring,chatId,dek)]);
      await chat.query("UPDATE messaging.conversations SET last_seq=1 WHERE id=$1",[chatId]);
      const insert="INSERT INTO messaging.messages(id,conversation_id,sender_id,client_message_id,seq,sealed) VALUES($1,$2,$3,$4,1,$5)";
      const bytes=encrypt(dek,chatId,mid,fixtureUsers[0],"1",text);
      await chat.query("SAVEPOINT spoof");
      await assert.rejects(chat.query(insert,[mid,chatId,fixtureUsers[partnerIndex],randomUUID(),bytes]),{code:"42501"});
      await chat.query("ROLLBACK TO spoof");
      await chat.query(insert,[mid,chatId,fixtureUsers[0],randomUUID(),bytes]);
      for (const [index,couple,count] of [[0,firstCoupleId,1],[partnerIndex,firstCoupleId,1],[3,coupleIds[1],0],[3,firstCoupleId,0]]) {
        await setContext(chat,fixtureUsers[index],couple);
        const history=await chat.query("SELECT * FROM messaging.messages WHERE conversation_id=$1",[chatId]);
        assert.equal(history.rowCount,count);
        if(count) assert.equal(history.rows[0].sealed.includes(Buffer.from(text)),false);
        assert.equal((await chat.query("SELECT * FROM messaging.conversation_keys WHERE conversation_id=$1",[chatId])).rowCount,count);
      }
      await chat.query("COMMIT");
    } finally {await chat.query("ROLLBACK");chat.release();}
    for (let index = 0; index < fixtureUsers.length; index += 1) {
      const profile = await runtimePool.connect();
      let destroy = false;
      try {
        await profile.query("BEGIN");
        await setContext(profile, fixtureUsers[index], index === 0 || index === partnerIndex ? firstCoupleId : index === 3 ? coupleIds[1] : "");
        const birthday = index === 0 ? "1990-01-02" : index === partnerIndex ? "1995-06-07" : null;
        const birthdayVisibility = index === 0 || index === partnerIndex ? "private" : "partner";
        await profile.query("INSERT INTO profiles (user_id, display_name, birthday, birthday_visibility) VALUES ($1, $2, $3, $4)", [fixtureUsers[index], `Fixture ${index}`, birthday, birthdayVisibility]);
        await profile.query("COMMIT");
      } catch (error) { try { await profile.query("ROLLBACK"); } catch { destroy = true; } throw error; }
      finally { profile.release(destroy); }
    }

    const verify = await runtimePool.connect();
    try {
      await verify.query("BEGIN");
      await setContext(verify, fixtureUsers[0], firstCoupleId, { owner: true });
      const savedPhotoId = randomUUID();
      const savedPhotoKey = `couples/${firstCoupleId}/${randomUUID()}`;
      await verify.query(`INSERT INTO couple_photos (id, couple_id, object_key, content_type, byte_size, visibility, owner_user_id, created_by)
        VALUES ($1, $2, $3, 'image/jpeg', 123, 'shared', $4, $4)`, [savedPhotoId, firstCoupleId, savedPhotoKey, fixtureUsers[0]]);
      const savedPhoto = await verify.query("SELECT object_key, visibility FROM couple_photos WHERE id=$1", [savedPhotoId]);
      assert.deepEqual(savedPhoto.rows, [{ object_key: savedPhotoKey, visibility: "shared" }], "restricted runtime role can persist and read photo metadata");
      await verify.query("SAVEPOINT reject_hidden_push_queue_conflict_target");
      await assert.rejects(
        verify.query("INSERT INTO notification_user_queue (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [fixtureUsers[0]]),
        (error) => error?.code === "42501",
        "targeted conflict handling requires SELECT visibility that the runtime policy intentionally withholds"
      );
      await verify.query("ROLLBACK TO SAVEPOINT reject_hidden_push_queue_conflict_target");
      await verify.query("RELEASE SAVEPOINT reject_hidden_push_queue_conflict_target");
      const pushContext = await verify.query("SELECT current_setting('app.user_id', true) = $1 AS user_matches, COALESCE(current_setting('app.notification_worker', true), '') = '1' AS worker_context", [fixtureUsers[0]]);
      assert.equal(pushContext.rows[0]?.user_matches, true, "push queue insert context remains the authenticated user");
      assert.equal(pushContext.rows[0]?.worker_context, false, "push queue insert does not elevate worker context");
      const pushQueueInsert = await verify.query("INSERT INTO notification_user_queue (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [fixtureUsers[0]]);
      assert.equal(pushQueueInsert.rowCount, 1, "a user may enqueue only their own push delivery work under FORCE RLS");
      const duplicatePushQueueInsert = await verify.query("INSERT INTO notification_user_queue (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [fixtureUsers[0]]);
      assert.equal(duplicatePushQueueInsert.rowCount, 0, "push queue initialization is idempotent without SELECT visibility");
      assert.equal((await verify.query("SELECT user_id FROM notification_user_queue WHERE user_id=$1", [fixtureUsers[0]])).rowCount, 0,
        "users cannot read the worker-only push queue");
      const own = await verify.query("SELECT title FROM couple_entries ORDER BY title");
      assert.deepEqual(own.rows.map((row) => row.title), ["Collection date idea", "Private A"]);
      const linkedCollection = await verify.query("SELECT collection_category, calendar_event_id FROM couple_entries WHERE id=$1", [collectionFixtures.entry]);
      assert.deepEqual(linkedCollection.rows[0], { collection_category: "date_idea", calendar_event_id: collectionFixtures.event });
      await verify.query("SAVEPOINT reject_cross_couple_link");
      await assert.rejects(
        verify.query("UPDATE couple_entries SET calendar_event_id=$2 WHERE id=$1", [collectionFixtures.entry, calendarFixtures.otherCouple]),
        (error) => error?.code === "23503",
        "a collection item cannot link to another couple's calendar event"
      );
      await verify.query("ROLLBACK TO SAVEPOINT reject_cross_couple_link");
      await verify.query("RELEASE SAVEPOINT reject_cross_couple_link");
      await verify.query("DELETE FROM calendar_events WHERE id=$1", [collectionFixtures.event]);
      const detachedCollection = await verify.query("SELECT calendar_event_id FROM couple_entries WHERE id=$1", [collectionFixtures.entry]);
      assert.equal(detachedCollection.rows[0]?.calendar_event_id, null, "deleting a linked event safely detaches the collection item");
      const ownPhotos = await verify.query("SELECT object_key FROM couple_photos");
      assert.equal(ownPhotos.rowCount, 4, "shared and owner-private photos remain visible to their owner, including the runtime-write probe");
      const ownAlbums = await verify.query("SELECT id, title FROM couple_albums ORDER BY title");
      assert.deepEqual(ownAlbums.rows, [{ id: albumFixtures.first, title: "Album A" }, { id: memoriesFixtures.privateAlbum, title: "Personal A" }]);
      const ownerPrivateLink = await verify.query("SELECT photo_id FROM couple_album_photos WHERE album_id=$1", [memoriesFixtures.privateAlbum]);
      assert.deepEqual(ownerPrivateLink.rows, [{ photo_id: memoriesFixtures.privatePhoto }]);
      const hiddenAlbum = await verify.query("SELECT id FROM couple_albums WHERE id=$1", [albumFixtures.second]);
      assert.equal(hiddenAlbum.rowCount, 0, "albums from another couple must remain hidden");
      const hiddenAlbumUpdate = await verify.query("UPDATE couple_albums SET title='stolen' WHERE id=$1", [albumFixtures.second]);
      assert.equal(hiddenAlbumUpdate.rowCount, 0, "an IDOR-style album update must affect no rows");
      const albumPhoto = await verify.query("SELECT id FROM couple_photos WHERE album_id=$1", [albumFixtures.first]);
      assert.equal(albumPhoto.rowCount, 1, "album photo links must be visible inside their pair");
      const eventPhoto = await verify.query("SELECT calendar_event_id, is_favorite FROM couple_photos WHERE calendar_event_id=$1", [calendarFixtures.coupleRecurring]);
      assert.equal(eventPhoto.rows[0]?.calendar_event_id, calendarFixtures.coupleRecurring);
      assert.equal(eventPhoto.rows[0]?.is_favorite, true);
      await setContext(verify, fixtureUsers[partnerIndex], firstCoupleId);
      assert.equal((await verify.query("SELECT id FROM couple_photos WHERE id=$1", [memoriesFixtures.privatePhoto])).rowCount, 0, "the other partner cannot read a private photo by ID");
      assert.equal((await verify.query("SELECT id FROM couple_albums WHERE id=$1", [memoriesFixtures.privateAlbum])).rowCount, 0, "the other partner cannot read a private album by ID");
      assert.equal((await verify.query("SELECT photo_id FROM couple_album_photos WHERE photo_id=$1", [memoriesFixtures.privatePhoto])).rowCount, 0, "the other partner cannot read private album links");
      assert.equal((await verify.query("UPDATE couple_photos SET caption='stolen' WHERE id=$1", [memoriesFixtures.privatePhoto])).rowCount, 0, "the other partner cannot edit a private photo by ID");
      await setContext(verify, fixtureUsers[3], coupleIds[1]);
      assert.equal((await verify.query("SELECT id FROM couple_photos WHERE id=$1", [memoriesFixtures.privatePhoto])).rowCount, 0, "a different couple cannot read another user's private photo");
      await setContext(verify, fixtureUsers[0], firstCoupleId, { owner: true });
      const visibleProfiles = await verify.query("SELECT user_id FROM profiles ORDER BY user_id");
      assert.deepEqual(visibleProfiles.rows.map((row) => row.user_id).sort(), [fixtureUsers[0], fixtureUsers[partnerIndex]].sort());
      const privateBirthdays = await verify.query(`SELECT p.user_id FROM profiles p
        WHERE p.birthday IS NOT NULL AND (p.user_id=$1 OR (p.birthday_visibility='partner' AND p.user_id IN (
          SELECT cm.user_id FROM couple_members cm WHERE cm.couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1)
        ))) ORDER BY p.user_id`, [fixtureUsers[0]]);
      assert.deepEqual(privateBirthdays.rows.map((row) => row.user_id), [fixtureUsers[0]], "a private partner birthday is excluded from calendar/home sources");
      const hiddenProfile = await verify.query("SELECT user_id FROM profiles WHERE user_id = $1", [fixtureUsers[3]]);
      assert.equal(hiddenProfile.rowCount, 0, "profiles from another couple must remain hidden");
      const hiddenUpdate = await verify.query("UPDATE couple_entries SET title = 'stolen' WHERE couple_id = $1", [coupleIds[1]]);
      assert.equal(hiddenUpdate.rowCount, 0, "An IDOR-style update by another couple id must affect no rows.");
      const hiddenDelete = await verify.query("DELETE FROM couple_entries WHERE couple_id = $1", [coupleIds[1]]);
      assert.equal(hiddenDelete.rowCount, 0, "An IDOR-style delete by another couple id must affect no rows.");
      await verify.query("SAVEPOINT reject_cross_couple_insert");
      await assert.rejects(verify.query("INSERT INTO couple_entries (couple_id, kind, title) VALUES ($1, 'note', 'forbidden')", [coupleIds[1]]), (error) => error?.code === "42501");
      await verify.query("ROLLBACK TO SAVEPOINT reject_cross_couple_insert");
      await verify.query("RELEASE SAVEPOINT reject_cross_couple_insert");
      const ownerCalendar = await verify.query("SELECT id FROM calendar_events ORDER BY id");
      const ownerCalendarIds = new Set(ownerCalendar.rows.map((row) => row.id));
      assert.ok(ownerCalendarIds.has(calendarFixtures.sharedPersonal));
      assert.ok(ownerCalendarIds.has(calendarFixtures.privatePersonal));
      assert.ok(ownerCalendarIds.has(calendarFixtures.coupleRecurring));
      assert.equal(ownerCalendarIds.has(calendarFixtures.otherCouple), false, "calendar rows from another couple must be isolated");
      const exception = await verify.query("SELECT occurrence_start FROM calendar_event_exceptions WHERE event_id=$1", [calendarFixtures.coupleRecurring]);
      assert.equal(exception.rowCount, 1, "the couple may read its recurring-event exception");
      await setContext(verify, fixtureUsers[partnerIndex], firstCoupleId);
      const changedPartnerEvent = await verify.query("UPDATE calendar_events SET title='stolen' WHERE id=$1", [calendarFixtures.sharedPersonal]);
      assert.equal(changedPartnerEvent.rowCount, 0, "a partner cannot edit another user's personal event");
      await verify.query("ROLLBACK");
    } finally { verify.release(); }

    const birthdaySharing = await runtimePool.connect();
    let birthdaySharingDestroy = false;
    try {
      await birthdaySharing.query("BEGIN");
      await setContext(birthdaySharing, fixtureUsers[partnerIndex], firstCoupleId);
      await birthdaySharing.query("UPDATE profiles SET birthday_visibility='partner' WHERE user_id=$1", [fixtureUsers[partnerIndex]]);
      await birthdaySharing.query("COMMIT");
    } catch (error) { try { await birthdaySharing.query("ROLLBACK"); } catch { birthdaySharingDestroy = true; } throw error; }
    finally { birthdaySharing.release(birthdaySharingDestroy); }
    const sharedBirthday = await runtimePool.connect();
    try {
      await sharedBirthday.query("BEGIN");
      await setContext(sharedBirthday, fixtureUsers[0], firstCoupleId, { owner: true });
      const visibleBirthdays = await sharedBirthday.query(`SELECT p.user_id FROM profiles p
        WHERE p.birthday IS NOT NULL AND (p.user_id=$1 OR (p.birthday_visibility='partner' AND p.user_id IN (
          SELECT cm.user_id FROM couple_members cm WHERE cm.couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1)
        ))) ORDER BY p.user_id`, [fixtureUsers[0]]);
      assert.deepEqual(visibleBirthdays.rows.map((row) => row.user_id).sort(), [fixtureUsers[0], fixtureUsers[partnerIndex]].sort(), "a partner birthday appears after its owner shares it");
      await sharedBirthday.query("ROLLBACK");
    } finally { sharedBirthday.release(); }

    const dates = await runtimePool.connect();
    try {
      await dates.query("BEGIN");
      await setContext(dates,fixtureUsers[0],firstCoupleId,{owner:true});
      const newTables=await dates.query(`SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace
        AND relname IN ('close_birthdays','birthday_operations','partner_reminder_requests','partner_reminder_devices')
        AND relrowsecurity AND relforcerowsecurity`);
      assert.equal(newTables.rowCount,4);
      await dates.query("SELECT set_config('app.calendar_v2','1',true)");
      const person=(await dates.query(`INSERT INTO close_birthdays(couple_id,created_by,display_name,birth_day,birth_month,relation,visibility,show_in_calendar,reminders_enabled)
        VALUES ($1,$2,'Тест',29,2,'other','private',true,true) RETURNING id`,[firstCoupleId,fixtureUsers[0]])).rows[0].id;
      const child=(await dates.query(`INSERT INTO couple_children(couple_id,created_by,display_name,birthday,visibility)
        VALUES ($1,$2,'Тест','2024-02-29','private') RETURNING id`,[firstCoupleId,fixtureUsers[0]])).rows[0].id;
      await setContext(dates,fixtureUsers[partnerIndex],firstCoupleId);
      assert.equal((await dates.query("SELECT FROM close_birthdays WHERE id=$1",[person])).rowCount,0);
      assert.equal((await dates.query("SELECT FROM couple_children WHERE id=$1",[child])).rowCount,0);
      assert.equal((await dates.query("DELETE FROM couple_children WHERE id=$1",[child])).rowCount,0);
      await setContext(dates,fixtureUsers[0],firstCoupleId,{owner:true});
      await dates.query("SELECT set_config('app.notification_worker','0',true)");
      await dates.query("UPDATE close_birthdays SET visibility='partner' WHERE id=$1",[person]);
      assert.equal((await dates.query("SELECT current_setting('app.notification_worker') AS flag")).rows[0].flag,'0');
      await setContext(dates,fixtureUsers[partnerIndex],firstCoupleId);
      assert.equal((await dates.query("SELECT FROM close_birthdays WHERE id=$1 AND birth_year IS NULL",[person])).rowCount,1);
      assert.equal((await dates.query("DELETE FROM close_birthdays WHERE id=$1",[person])).rowCount,0);
      // The writer cannot select the partner's inbox. A side-only correction
      // preserves their read state. A date change revokes both old reminders.
      const key="automatic:auto-birthday-"+person+"-2028-02-29";
      await dates.query("INSERT INTO user_notifications(owner_user_id,dedupe_key,kind,title,read_at) VALUES($1,$2,'birthday','Test',now())",
        [fixtureUsers[partnerIndex],key]);
      const device=(await dates.query(`INSERT INTO user_push_subscriptions(user_id,endpoint_hash,encrypted_subscription,encryption_iv,encryption_tag)
        VALUES($1,$2,$3,$4,$5) RETURNING id`,[fixtureUsers[partnerIndex],randomBytes(32),randomBytes(32),randomBytes(12),randomBytes(16)])).rows[0].id;
      const delivery=key+":2028-02-29";
      await dates.query("SELECT set_config('app.notification_worker','1',true)");
      await dates.query(`INSERT INTO notification_delivery_outbox(user_id,subscription_id,delivery_key,kind,scheduled_at)
        VALUES($1,$2,$3,'birthday',now())`,[fixtureUsers[partnerIndex],device,delivery]);
      const [sender,recipient] = [fixtureUsers[0],fixtureUsers[partnerIndex]];
      const request=randomUUID();
      await dates.query(`INSERT INTO partner_reminder_requests(id,request_id,couple_id,sender_id,recipient_id,
        sender_join,recipient_join,event_id,occurrence_id,tag,queued_at)
        SELECT $1,$1,$2,$3,$4,a.membership_id,b.membership_id,$5,'2028-02-29',$1::uuid::text,now()
        FROM couple_members a,couple_members b WHERE a.user_id=$3 AND b.user_id=$4`,
      [request,firstCoupleId,sender,recipient,key.slice(10)]);
      await dates.query(`INSERT INTO notification_delivery_outbox(user_id,delivery_key,kind,scheduled_at,partner_request_id)
        VALUES ($1,$2,'partner_reminder',now(),$3)`,[recipient,"manual-"+request,request]);
      const jobs=async()=> (await dates.query("SELECT kind FROM notification_delivery_outbox WHERE user_id=$1 AND (partner_request_id=$2 OR delivery_key=$3)",[recipient,request,delivery])).rowCount;
      assert.equal(await jobs(),2);
      await dates.query("SELECT set_config('app.calendar_v2','',true)");
      assert.equal(await jobs(),0);
      assert.equal((await dates.query("SELECT FROM user_notifications WHERE dedupe_key=$1",[key])).rowCount,0);
      // Reproduce 3.4.5 reconciliation with no recognised calendar candidates.
      await dates.query(`DELETE FROM notification_delivery_outbox WHERE user_id=$1 AND delivered_at IS NULL AND dead_at IS NULL
        AND (lease_until IS NULL OR lease_until<now()) AND kind NOT IN ('message','push_test') AND delivery_key <> ALL('{}'::text[])`,[recipient]);
      await dates.query("SELECT set_config('app.calendar_v2','1',true)");
      assert.equal(await jobs(),2);
      await dates.query("SELECT set_config('app.notification_worker','0',true)");
      await setContext(dates,fixtureUsers[0],firstCoupleId,{owner:true});
      const inbox=async()=> (await dates.query("SELECT read_at FROM user_notifications WHERE dedupe_key=$1",[key])).rows;
      assert.equal((await inbox()).length,0);
      await dates.query("UPDATE close_birthdays SET relation='mother' WHERE id=$1",[person]);
      await setContext(dates,fixtureUsers[partnerIndex],firstCoupleId);
      assert.ok((await inbox())[0].read_at);
      await setContext(dates,fixtureUsers[0],firstCoupleId,{owner:true});
      await dates.query("SELECT set_config('app.calendar_v2','',true)");
      await dates.query("UPDATE close_birthdays SET birth_day=28 WHERE id=$1",[person]);
      await dates.query("SELECT set_config('app.calendar_v2','1',true)");
      await setContext(dates,fixtureUsers[partnerIndex],firstCoupleId);
      assert.equal((await inbox()).length,0);
      await dates.query("SELECT set_config('app.notification_worker','1',true)");
      assert.equal((await dates.query("SELECT FROM notification_delivery_outbox WHERE delivery_key=$1",[delivery])).rowCount,0);
      assert.equal(await jobs(),0);
      await dates.query("SELECT set_config('app.notification_worker','0',true)");
      await setContext(dates,fixtureUsers[3],coupleIds[1]);
      assert.equal((await dates.query("SELECT FROM close_birthdays WHERE id=$1",[person])).rowCount,0);
    } finally {await dates.query("ROLLBACK");dates.release();}

    const garage = await runtimePool.connect();
    try {
      await garage.query("BEGIN");
      const [ownerId, partnerId] = [fixtureUsers[0], fixtureUsers[partnerIndex]];
      const affected = async (sql, args = []) => (await garage.query(sql, args)).rowCount;
      const denied = async (sql, args, code = "42501") => {
        await garage.query("SAVEPOINT vehicle_denial");
        await assert.rejects(garage.query(sql, args), { code });
        await garage.query("ROLLBACK TO vehicle_denial");
      };
      await setContext(garage, ownerId);
      assert.equal(await affected("SELECT FROM pg_class WHERE oid='public.vehicles'::regclass AND relrowsecurity AND relforcerowsecurity"), 1);
      const car = (await garage.query(`INSERT INTO vehicles(owner_user_id,make,model,osago,kasko,service)
        VALUES ($1,'Test','A',$2,$3,$4) RETURNING id`, [ownerId,
        { startDate: "2027-03-01", endDate: "2028-02-29", cost: 123.45 },
        { startDate: "2027-03-01", endDate: "2028-02-29", cost: null },
        { date: "2027-12-01", cost: 0 }])).rows[0].id;
      const fileId = randomUUID();
      const fileCount = () => affected("SELECT FROM vehicle_files WHERE id=$1",[fileId]);
      await denied("UPDATE vehicles SET osago_days=31 WHERE id=$1",[car],"23514");
      await garage.query("UPDATE vehicles SET service_days=0,osago_days=30,nickname='Бусинка' WHERE id=$1",[car]);
      await garage.query("INSERT INTO vehicle_files(id,vehicle_id,kind,file_name,byte_size) VALUES($1,$2,'osago','test.pdf',42)",[fileId,car]);
      assert.equal(await affected("SELECT FROM vehicle_files WHERE id=$1 AND uploaded_by=$2",[fileId,ownerId]),1);
      await denied("INSERT INTO vehicle_files(id,vehicle_id,kind,file_name,byte_size,uploaded_by) VALUES($1,$2,'document','example.pdf',10,$3)", [randomUUID(),car,partnerId]);
      assert.equal(await fileCount(),1);
      await denied("UPDATE vehicles SET osago=$2 WHERE id=$1", [car, { startDate:"2028-01-03", endDate:"2028-01-01" }], "23514");
      await denied("UPDATE vehicles SET service=$2 WHERE id=$1", [car, { date:"2027-02-29" }], "23514");
      await denied("UPDATE vehicles SET service=$2 WHERE id=$1", [car, { date:"2028-02-29", cost:-1 }], "23514");
      await setContext(garage, partnerId, firstCoupleId);
      assert.equal(await fileCount(),0);
      assert.equal(await affected("DELETE FROM vehicle_files WHERE id=$1",[fileId]),0);
      assert.equal(await affected("DELETE FROM vehicles WHERE id=$1", [car]), 0);
      assert.equal(await affected("SELECT FROM vehicles WHERE id=$1", [car]), 0);
      await denied("INSERT INTO vehicles(owner_user_id,couple_id,make,model) VALUES($1,$2,'A','B')", [ownerId, firstCoupleId]);
      await setContext(garage, ownerId, firstCoupleId);
      assert.equal(await affected("UPDATE vehicles SET couple_id=$2 WHERE id=$1", [car, firstCoupleId]), 1);
      await setContext(garage, fixtureUsers[3], firstCoupleId); // stale or mismatched couple context
      assert.equal(await affected("SELECT FROM vehicles WHERE id=$1", [car]), 0);
      await setContext(garage, partnerId, firstCoupleId);
      assert.equal(await fileCount(),1);
      await denied("UPDATE vehicles SET owner_user_id=$2 WHERE id=$1", [car, partnerId]);
      await denied("UPDATE vehicles SET couple_id=NULL WHERE id=$1", [car]);
      assert.equal(await affected("UPDATE vehicles SET model='B',revision=revision+1 WHERE id=$1 AND revision=1", [car]), 1);
      assert.equal(await affected("UPDATE vehicles SET model='C' WHERE id=$1 AND revision=1", [car]), 0);

      const prefix = "automatic:auto-vehicle-" + car + "-";
      const inboxCount = () => affected("SELECT FROM user_notifications WHERE starts_with(dedupe_key,$1)", [prefix]);
      for (const suffix of ["osago-2028-02-29", "kasko-2028-02-29", "service-2027-12-01"]) {
        await garage.query(`INSERT INTO user_notifications(owner_user_id,dedupe_key,kind,title)
          VALUES ($1,$2,'event','Test') ON CONFLICT (owner_user_id,dedupe_key) DO NOTHING`, [partnerId, prefix + suffix]);
      }
      assert.equal(await inboxCount(), 3);
      await garage.query("UPDATE vehicles SET osago=NULL, service=$2 WHERE id=$1", [car, { date:"2028-01-05" }]);
      assert.equal(await inboxCount(), 1, "unrelated KASKO with the same expiry still visible");
      const device = (await garage.query(`INSERT INTO user_push_subscriptions(user_id,endpoint_hash,encrypted_subscription,encryption_iv,encryption_tag)
        VALUES($1,$2,$3,$4,$5) RETURNING id`, [partnerId,randomBytes(32),randomBytes(32),randomBytes(12),randomBytes(16)])).rows[0].id;
      await garage.query("SELECT set_config('app.notification_worker','1',true), set_config('app.vehicle_worker','1',true)");
      const delivery = prefix + "kasko-2028-02-29:2028-02-29:7";
      await garage.query(`INSERT INTO notification_delivery_outbox(user_id,subscription_id,delivery_key,kind,scheduled_at)
        VALUES ($1,$2,$3,'event',now())`, [partnerId, device, delivery]);
      await garage.query("SELECT set_config('app.vehicle_worker','',true)");
      assert.equal(await affected("DELETE FROM notification_delivery_outbox WHERE delivery_key=$1", [delivery]), 0);
      await garage.query("SELECT set_config('app.vehicle_worker','1',true)");
      assert.equal(await affected("SELECT FROM notification_delivery_outbox WHERE delivery_key=$1", [delivery]), 1);
      await garage.query("SELECT set_config('app.notification_worker','0',true)");
      await setContext(garage, ownerId, firstCoupleId);
      assert.equal(await affected("UPDATE vehicles SET couple_id=NULL WHERE id=$1", [car]), 1);
      await setContext(garage, partnerId, firstCoupleId);
      assert.equal(await fileCount(),0);
      assert.equal(await inboxCount(), 0, "private car is absent from previous partner's inbox");
      await setContext(garage, ownerId, firstCoupleId);
      assert.equal(await affected("UPDATE vehicles SET couple_id=$2 WHERE id=$1", [car,firstCoupleId]), 1);
      await setContext(garage, partnerId, firstCoupleId);
      assert.equal(await affected("DELETE FROM vehicles WHERE id=$1", [car]), 1);
      assert.equal(await fileCount(),0);
      await setContext(garage, ownerId, firstCoupleId, {storageWorker:true});
      assert.equal(await affected("SELECT FROM object_storage_deletions WHERE object_key=$1",["vehicles/"+car+"/"+fileId]),1);
      await setContext(garage, partnerId, firstCoupleId);
      assert.equal(await inboxCount(), 0, "deleted car leaves no visible reminders");
    } finally {
      try { await garage.query("ROLLBACK"); } finally { garage.release(); }
    }

    const partnerCalendar = await runtimePool.connect();
    try {
      await partnerCalendar.query("BEGIN");
      await setContext(partnerCalendar, fixtureUsers[partnerIndex], firstCoupleId);
      const visibleEvents = await partnerCalendar.query("SELECT id FROM calendar_events ORDER BY id");
      const visibleEventIds = new Set(visibleEvents.rows.map((row) => row.id));
      assert.ok(visibleEventIds.has(calendarFixtures.sharedPersonal), "a partner may read an explicitly shared personal event");
      assert.ok(visibleEventIds.has(calendarFixtures.coupleRecurring));
      assert.equal(visibleEventIds.has(calendarFixtures.privatePersonal), false, "a private personal event must stay hidden from the partner");
      assert.equal(visibleEventIds.has(calendarFixtures.otherCouple), false);
      const visibleExceptions = await partnerCalendar.query("SELECT event_id FROM calendar_event_exceptions WHERE event_id=$1", [calendarFixtures.coupleRecurring]);
      assert.equal(visibleExceptions.rowCount, 1, "a partner can see an occurrence exception for a shared couple event");
      await partnerCalendar.query("ROLLBACK");
    } finally { partnerCalendar.release(); }

    const outsiderCalendar = await runtimePool.connect();
    try {
      await outsiderCalendar.query("BEGIN");
      await setContext(outsiderCalendar, fixtureUsers[2]);
      const hidden = await outsiderCalendar.query("SELECT id FROM calendar_events WHERE id = ANY($1::uuid[])", [[calendarFixtures.sharedPersonal, calendarFixtures.coupleRecurring, calendarFixtures.otherCouple]]);
      assert.equal(hidden.rowCount, 0, "a user outside both couples cannot see personal shared or couple events");
      await outsiderCalendar.query("ROLLBACK");
    } finally { outsiderCalendar.release(); }

    const pendingOutboxKey = `pending/couples/${firstCoupleId}/${randomUUID()}`;
    const pendingOutbox = await runtimePool.connect();
    let pendingOutboxDestroy = false;
    try {
      await pendingOutbox.query("BEGIN");
      await setContext(pendingOutbox, fixtureUsers[0], firstCoupleId, { owner: true });
      const enqueuePendingSql = `INSERT INTO object_storage_deletions (object_key, next_attempt_at)
        SELECT object_key, NOW() + ($2::integer * INTERVAL '1 second')
        FROM unnest($1::text[]) AS deletion_keys(object_key)
        ON CONFLICT DO NOTHING`;
      const firstPendingInsert = await pendingOutbox.query(enqueuePendingSql, [[pendingOutboxKey], 15 * 60]);
      assert.equal(firstPendingInsert.rowCount, 1, "a couple member can enqueue its own pending upload for cleanup under FORCE RLS");
      const duplicatePendingInsert = await pendingOutbox.query(enqueuePendingSql, [[pendingOutboxKey], 15 * 60]);
      assert.equal(duplicatePendingInsert.rowCount, 0, "outbox enqueue remains idempotent without SELECT visibility");
      const hiddenOutboxRow = await pendingOutbox.query("SELECT count(*)::int AS count FROM object_storage_deletions WHERE object_key=$1", [pendingOutboxKey]);
      assert.equal(hiddenOutboxRow.rows[0].count, 0, "ordinary users cannot read pending outbox rows");
      await pendingOutbox.query("ROLLBACK");
    } catch (error) {
      try { await pendingOutbox.query("ROLLBACK"); } catch { pendingOutboxDestroy = true; }
      throw error;
    } finally { pendingOutbox.release(pendingOutboxDestroy); }

    const attachmentDelete = await runtimePool.connect();
    let attachmentDeleteDestroy = false;
    try {
      await attachmentDelete.query("BEGIN");
      await setContext(attachmentDelete, fixtureUsers[0], firstCoupleId, { owner: true });
      const tripId = (await attachmentDelete.query(`INSERT INTO couple_trips (couple_id,title,starts_on,ends_on,created_by)
        VALUES ($1,'Outbox trigger fixture','2026-12-30','2027-01-04',$2) RETURNING id`, [firstCoupleId, fixtureUsers[0]])).rows[0].id;
      const bookingId = (await attachmentDelete.query(`INSERT INTO trip_bookings (couple_id,trip_id,booking_type,title,created_by)
        VALUES ($1,$2,'lodging','Outbox trigger fixture',$3) RETURNING id`, [firstCoupleId, tripId, fixtureUsers[0]])).rows[0].id;
      const attachmentId = randomUUID();
      const attachmentKey = `trips/${firstCoupleId}/bookings/${bookingId}/${attachmentId}`;
      await attachmentDelete.query(`INSERT INTO trip_booking_attachments (id,couple_id,trip_id,booking_id,file_name,content_type,byte_size,object_key,created_by)
        VALUES ($1,$2,$3,$4,'fixture.pdf','application/pdf',32,$5,$6)`, [attachmentId, firstCoupleId, tripId, bookingId, attachmentKey, fixtureUsers[0]]);
      await attachmentDelete.query("DELETE FROM trip_booking_attachments WHERE id=$1", [attachmentId]);
      await attachmentDelete.query("SELECT set_config('app.storage_worker','1',true)");
      const queuedAttachment = await attachmentDelete.query("SELECT object_key FROM object_storage_deletions WHERE object_key=$1", [attachmentKey]);
      assert.equal(queuedAttachment.rowCount, 1, "deleting a booking attachment enqueues its object despite user-level outbox SELECT isolation");
      await attachmentDelete.query("DELETE FROM object_storage_deletions WHERE object_key=$1", [attachmentKey]);
      await attachmentDelete.query("ROLLBACK");
    } catch (error) {
      try { await attachmentDelete.query("ROLLBACK"); } catch { attachmentDeleteDestroy = true; }
      throw error;
    } finally { attachmentDelete.release(attachmentDeleteDestroy); }

    const outboxKey = `couples/${firstCoupleId}/${randomUUID()}`;
    outboxKeys.push(outboxKey);
    const enqueue = await runtimePool.connect();
    try {
      await enqueue.query("BEGIN");
      await setContext(enqueue, fixtureUsers[0], firstCoupleId, { owner: true });
      await enqueue.query("INSERT INTO object_storage_deletions (object_key, next_attempt_at) VALUES ($1, '2000-01-01T00:00:00.000Z')", [outboxKey]);
      await enqueue.query("COMMIT");
    } finally { enqueue.release(); }
    const worker = await runtimePool.connect();
    const deletedKeys = [];
    const deletionResult = await processObjectDeletionBatch(worker, { async deleteStoredImage(key) { deletedKeys.push(key); } }, 1);
    assert.deepEqual(deletionResult, { deleted: 1, failed: 0 });
    assert.deepEqual(deletedKeys, [outboxKey]);
    const outboxCheck = await runtimePool.connect();
    try { await outboxCheck.query("BEGIN"); await outboxCheck.query("SELECT set_config('app.storage_worker', '1', true)"); const outboxLeft = await outboxCheck.query("SELECT count(*)::int AS count FROM object_storage_deletions WHERE object_key = $1", [outboxKey]); assert.equal(outboxLeft.rows[0].count, 0); await outboxCheck.query("ROLLBACK"); }
    finally { outboxCheck.release(); }

    const wishlistImageKey = `wishlists/${fixtureUsers[0]}/${randomUUID()}`;
    outboxKeys.push(wishlistImageKey);
    const wishlistSetup = await runtimePool.connect();
    let wishlistSetupDestroy = false;
    try {
      await wishlistSetup.query("BEGIN");
      await setContext(wishlistSetup, fixtureUsers[0], firstCoupleId);
      await wishlistSetup.query("INSERT INTO wishlist_items (owner_user_id, title, image_key) VALUES ($1, 'Image outbox fixture', $2)", [fixtureUsers[0], wishlistImageKey]);
      await wishlistSetup.query("INSERT INTO object_storage_deletions (object_key, next_attempt_at) VALUES ($1, '2001-01-01T00:00:00.000Z')", [wishlistImageKey]);
      await wishlistSetup.query("COMMIT");
    } catch (error) { try { await wishlistSetup.query("ROLLBACK"); } catch { wishlistSetupDestroy = true; } throw error; }
    finally { wishlistSetup.release(wishlistSetupDestroy); }
    const wishlistWorker = await runtimePool.connect();
    const wishlistDeletedKeys = [];
    const wishlistDeletion = await processObjectDeletionBatch(wishlistWorker, { async deleteStoredImage(key) { wishlistDeletedKeys.push(key); } }, 1);
    assert.deepEqual(wishlistDeletion, { deleted: 1, failed: 0 });
    assert.deepEqual(wishlistDeletedKeys, [wishlistImageKey]);

    const retryKey = `couples/${firstCoupleId}/${randomUUID()}`;
    outboxKeys.push(retryKey);
    const retryInsert = await runtimePool.connect();
    try {
      await retryInsert.query("BEGIN");
      await setContext(retryInsert, fixtureUsers[0], firstCoupleId, { owner: true });
      await retryInsert.query("INSERT INTO object_storage_deletions (object_key, next_attempt_at) VALUES ($1, '2002-01-01T00:00:00.000Z')", [retryKey]);
      await retryInsert.query("COMMIT");
    } finally { retryInsert.release(); }
    const failedWorker = await runtimePool.connect();
    const firstAttempt = await processObjectDeletionBatch(failedWorker, { async deleteStoredImage() { throw new Error("simulated temporary failure"); } }, 1);
    assert.deepEqual(firstAttempt, { deleted: 0, failed: 1 });
    const delayedCheck = await runtimePool.connect();
    try { await delayedCheck.query("BEGIN"); await delayedCheck.query("SELECT set_config('app.storage_worker', '1', true)"); const delayed = await delayedCheck.query("SELECT attempts FROM object_storage_deletions WHERE object_key = $1", [retryKey]); assert.equal(delayed.rows[0]?.attempts, 1); await delayedCheck.query("ROLLBACK"); }
    finally { delayedCheck.release(); }
    const makeDue = await runtimePool.connect();
    try { await makeDue.query("BEGIN"); await makeDue.query("SELECT set_config('app.storage_worker', '1', true)"); await makeDue.query("UPDATE object_storage_deletions SET next_attempt_at = '2002-01-01T00:00:00.000Z' WHERE object_key = $1", [retryKey]); await makeDue.query("COMMIT"); }
    finally { makeDue.release(); }
    const retryWorker = await runtimePool.connect();
    const secondAttempt = await processObjectDeletionBatch(retryWorker, { async deleteStoredImage() {} }, 1);
    assert.deepEqual(secondAttempt, { deleted: 1, failed: 0 });

    const checkArchive = process.env.TWO_ENABLE_LOCAL_S3_INTEGRATION_TESTS === "1"
      ? await exerciseLocalCleanup(runtimePool, fixtureUsers[0], firstCoupleId, chatId, setContext)
      : undefined;
    const leave = await runtimePool.connect();
    try {
      await leave.query("BEGIN");
      await setContext(leave, fixtureUsers[0], firstCoupleId, { owner: true });
      await leave.query("DELETE FROM couple_invites WHERE couple_id = $1", [firstCoupleId]);
      await leave.query("UPDATE couple_members SET role = 'member' WHERE couple_id = $1 AND user_id = $2", [firstCoupleId, fixtureUsers[0]]);
      await leave.query("UPDATE couple_members SET role = 'owner' WHERE couple_id = $1 AND user_id = $2", [firstCoupleId, fixtureUsers[partnerIndex]]);
      await leave.query("DELETE FROM couple_members WHERE couple_id = $1 AND user_id = $2", [firstCoupleId, fixtureUsers[0]]);
      await leave.query("COMMIT");
      firstCoupleOwnerIndex = partnerIndex;
    } finally { leave.release(); }
    await checkArchive?.();
    const transferredAccess = await runtimePool.connect();
    try {
      await transferredAccess.query("BEGIN");
      for(const index of [0,partnerIndex,3]){
        await setContext(transferredAccess,fixtureUsers[index]);
        const expected=index===3?0:1;
        assert.equal((await transferredAccess.query("SELECT id FROM messaging.conversations WHERE id=$1 AND closed_at IS NOT NULL",[chatId])).rowCount,expected);
        assert.equal((await transferredAccess.query("SELECT id FROM messaging.messages WHERE conversation_id=$1",[chatId])).rowCount,expected);
      }
      await setContext(transferredAccess, fixtureUsers[partnerIndex], firstCoupleId, { owner: true });
      const retained = await transferredAccess.query("SELECT title FROM couple_entries ORDER BY title");
      assert.deepEqual(retained.rows.map((row) => row.title), ["Collection date idea", "Private A"], "the remaining partner must retain shared data after ownership transfer");
      const retainedAlbum = await transferredAccess.query("SELECT id FROM couple_albums WHERE id=$1", [albumFixtures.first]);
      assert.equal(retainedAlbum.rowCount, 1, "the remaining partner retains access to shared albums");
      const departedProfile = await transferredAccess.query("SELECT user_id FROM profiles WHERE user_id = $1", [fixtureUsers[0]]);
      assert.equal(departedProfile.rowCount, 0, "the departed member must lose pair-scoped profile visibility");
      await transferredAccess.query("ROLLBACK");
    } finally { transferredAccess.release(); }

    const soloDelete = await runtimePool.connect();
    try {
      await soloDelete.query("BEGIN");
      await setContext(soloDelete, fixtureUsers[3], coupleIds[1], { owner: true });
      const ownAlbum = await soloDelete.query("SELECT id FROM couple_albums WHERE id=$1", [albumFixtures.second]);
      assert.equal(ownAlbum.rowCount, 1, "a couple can read its own album");
      const photoKeys = await soloDelete.query("SELECT object_key FROM couple_photos WHERE couple_id = $1", [coupleIds[1]]);
      outboxKeys.push(...photoKeys.rows.map((row) => row.object_key));
      for (const { object_key: key } of photoKeys.rows) await soloDelete.query("INSERT INTO object_storage_deletions (object_key) VALUES ($1) ON CONFLICT DO NOTHING", [key]);
      await soloDelete.query("DELETE FROM couples WHERE id = $1", [coupleIds[1]]);
      await soloDelete.query("COMMIT");
    } finally { soloDelete.release(); }
    const verifyDeleted = await runtimePool.connect();
    try {
      await verifyDeleted.query("BEGIN");
      await setContext(verifyDeleted, fixtureUsers[3], coupleIds[1], { owner: true });
      const deletedSpace = await verifyDeleted.query("SELECT id FROM couples WHERE id = $1", [coupleIds[1]]);
      assert.equal(deletedSpace.rowCount, 0, "solo-space deletion must remove that pair");
      await verifyDeleted.query("ROLLBACK");
    } finally { verifyDeleted.release(); }
  } finally {
    try {
      if (fixtureUsersCreated) {
        for (const [index, coupleId] of coupleIds.entries()) {
          const cleanup = await pool.connect();
          let destroy = false;
          try {
            await cleanup.query("BEGIN");
            await setContext(cleanup, fixtureUsers[index === 0 ? firstCoupleOwnerIndex : 3], coupleId, { owner: true, storageWorker: true });
            if (outboxKeys.length) await cleanup.query("DELETE FROM object_storage_deletions WHERE object_key = ANY($1::text[])", [outboxKeys]);
            await cleanup.query("DELETE FROM couples WHERE id = $1", [coupleId]);
            await cleanup.query("COMMIT");
          } catch { try { await cleanup.query("ROLLBACK"); } catch { destroy = true; } }
          finally { cleanup.release(destroy); }
        }
        await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [fixtureUsers]);
      }
    } finally {
      await runtimePool?.end();
      await pool.end();
    }
  }
});
