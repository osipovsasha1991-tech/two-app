import assert from "node:assert/strict";
import test from "node:test";
import { initializeDatabaseContext } from "../src/lib/db-context-core.mjs";
import { wrapTransactionClient } from "../src/lib/db-client-core.mjs";

function makeClient({ session, membership } = {}) {
  const calls = [];
  return {
    calls,
    session,
    membership,
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes("FROM sessions s")) return { rows: this.session ? [{ user_id: this.session }] : [] };
      if (sql.includes("FROM couple_members")) return { rows: this.membership ? [this.membership] : [] };
      return { rows: [] };
    },
  };
}

test("RLS context is transaction-local and derived from a verified session", async () => {
  const client = makeClient({ session: "user-a", membership: { couple_id: "couple-a", role: "owner" } });
  await initializeDatabaseContext(client, "opaque-session-hash");
  assert.equal(client.calls[0].values[0], "opaque-session-hash");
  assert.ok(client.calls.some(({ values }) => values[0] === "app.calendar_v2" && values[1] === "1"));
  for (const call of client.calls.filter(({ sql }) => sql.includes("set_config"))) {
    assert.match(call.sql, /set_config\(\$1, \$2, true\)/u, "every context setting must be transaction-local");
  }
  assert.ok(client.calls.some(({ values }) => values[0] === "app.user_id" && values[1] === "user-a"));
  assert.ok(client.calls.some(({ values }) => values[0] === "app.couple_id" && values[1] === "couple-a"));
  assert.ok(client.calls.some(({ values }) => values[0] === "app.is_owner" && values[1] === "1"));
});

test("a reused pooled client resets tenant context for the next anonymous transaction", async () => {
  const reused = makeClient({ session: "user-a", membership: { couple_id: "couple-a", role: "owner" } });
  await initializeDatabaseContext(reused, "first-session-hash");
  const secondTransactionStart = reused.calls.length;
  reused.session = null;
  reused.membership = null;
  await initializeDatabaseContext(reused, "");
  const secondCalls = reused.calls.slice(secondTransactionStart);
  assert.ok(secondCalls.some(({ values }) => values[0] === "app.user_id" && values[1] === ""));
  assert.ok(secondCalls.some(({ values }) => values[0] === "app.couple_id" && values[1] === ""));
  assert.ok(secondCalls.some(({ values }) => values[0] === "app.is_owner" && values[1] === "0"));
  assert.ok(secondCalls.every(({ sql }) => !sql.includes("FROM couple_members")), "invalid sessions must not inherit membership lookup state");
  assert.ok(secondCalls.filter(({ sql }) => sql.includes("set_config")).every(({ sql }) => /set_config\(\$1, \$2, true\)/u.test(sql)));
});

test("one client owns BEGIN, context initialization, all statements, and COMMIT", async () => {
  const events = [];
  const rawClient = {
    id: "client-a",
    async query(sql) { events.push({ type: "query", client: this.id, sql }); return { rows: [] }; },
    release(destroy) { events.push({ type: "release", client: this.id, destroy: Boolean(destroy) }); },
  };
  const scoped = wrapTransactionClient(rawClient, async (client) => {
    await client.query("SET LOCAL app.user_id = test-user");
    events.push({ type: "context", client: client.id });
  });
  await scoped.query("BEGIN");
  await scoped.query("SELECT tenant data");
  await scoped.query("COMMIT");
  scoped.release();
  assert.ok(events.every((event) => event.client === "client-a"));
  assert.deepEqual(events.filter((event) => event.type === "query").map((event) => event.sql), ["BEGIN", "SET LOCAL app.user_id = test-user", "SELECT tenant data", "COMMIT"]);
  assert.deepEqual(events.at(-1), { type: "release", client: "client-a", destroy: false });
});

test("a client released before transaction end is destroyed", async () => {
  let destroyed = false;
  const rawClient = { async query() { return { rows: [] }; }, release(value) { destroyed = Boolean(value); } };
  const scoped = wrapTransactionClient(rawClient, async () => {});
  await scoped.query("BEGIN");
  scoped.release();
  assert.equal(destroyed, true);
});

test("failed context initialization rolls back; a failed rollback destroys the client", async () => {
  const statements = [];
  let destroyed = false;
  const rawClient = {
    async query(sql) { statements.push(sql); if (sql === "ROLLBACK") throw new Error("rollback failed"); return { rows: [] }; },
    release(value) { destroyed = Boolean(value); },
  };
  const scoped = wrapTransactionClient(rawClient, async () => { throw new Error("session lookup failed"); });
  await assert.rejects(scoped.query("BEGIN"), /session lookup failed/u);
  scoped.release();
  assert.deepEqual(statements, ["BEGIN", "ROLLBACK"]);
  assert.equal(destroyed, true);
});
