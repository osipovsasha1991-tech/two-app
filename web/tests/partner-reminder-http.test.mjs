import test from "node:test";
import assert from "node:assert/strict";
import { makeReminderRoute } from "../src/lib/partner-reminder-http.mjs";

const session = { userId: "A" };
const input = { eventId: "dinner", occurrenceId: "dec18", requestId: "op1" };
function request(payload = input, method = "POST", type = "application/json; charset=utf-8") {
  return new Request("https://two.invalid/api/reminder", {
    method, headers: { "Content-Type": type }, body: method === "GET" ? undefined : JSON.stringify(payload)
  });
}
function route(overrides, queue = []) {
  return makeReminderRoute({
    authorizeMutation: async () => session,
    readJson: async (req, limit) => {
      assert.equal(limit, 2048);
      return req.json();
    },
    transact: async (op, run, ctx) => {
      assert.equal(ctx, session);
      assert.equal(op.senderId, session.userId);
      return run({
        snapshot: {
          coupleId: "pair",
          members: ["A", "B"].map(userId => ({
            userId, membershipId: userId + "-member", pushEnabled: true, showDetails: true, deviceIds: [userId + "-phone"]
          })),
          event: { coupleId: "pair", kind: "event", id: "dinner", occurrenceId: "dec18",
            saved: true, visibleToBoth: true, visibility: "shared", surprise: false,
            title: "Ужин", date: "2026-12-18", time: "19:30" }
        },
        nowMs: 2000, requestSeen: queue.some(q => q.key === op.requestId && (q.job.eventId !== op.eventId || q.job.occurrenceId !== op.occurrenceId))
            ? "conflict" : queue.some(q => q.key === op.requestId),
        lastQueuedMs: queue.length ? 1001 : null, enqueue: job => queue.push({ key: op.requestId, job })
      });
    }, ...overrides
  });
}

test("POST authenticates actor, queues once and exposes no recipient information", async () => {
  const queue = [];
  const post = route({},queue);
  const ok = await post(request());
  assert.equal(ok.status, 202);
  assert.match(ok.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await ok.json(), { status: "queued" });
  assert.equal(queue[0].job.recipientId, "B");
  assert.deepEqual(await (await post(request())).json(), { status: "duplicate" });
  const slow = await post(request({ ...input, requestId: "op2" }));
  assert.equal(slow.status, 429);
  assert.equal(slow.headers.get("Retry-After"), "300");
  assert.equal(queue.length, 1);
});

test("rejects forged fields, bad method, foreign session, wrong content type and oversized input before transaction", async () => {
  let calls = 0;
  const deps = { transact() { calls++; } };
  const post = route(deps);
  for (const key of ["senderId","recipientId","payload","url","deviceIds","coupleId","__proto__"]) {
    assert.equal((await post(request({ ...input, [key]: "other" }))).status, 400);
  }
  assert.equal((await post(request({}, "GET"))).status, 405);
  assert.equal((await post(request({}, "POST", "text/plain"))).status, 415);
  assert.equal((await route({ ...deps, authorizeMutation: async () => null })(request())).status, 403);
  assert.equal((await route({ ...deps, readJson() { throw new RangeError(); } })(request())).status, 400);
  assert.equal(calls, 0);
});

test("does not disclose event or error details", async () => {
  const gone = await route({})(request({ ...input, occurrenceId: "otherDay" }));
  assert.equal(gone.status,404);
  assert.deepEqual(await gone.json(),{status:"unavailable"});
  const failed = await route({ transact() { throw new Error("sensitive info"); } })(request());
  assert.equal(failed.status,503);
  assert.deepEqual(await failed.json(),{status:"error"});
});

test("same key with a different event cannot acknowledge another action", async () => {
  const prior = [{ key: "op1", job: { eventId: "birth", occurrenceId: "jan02" } }];
  const response = await route({}, prior)(request());
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { status: "conflict" });
  assert.equal(prior.length,1);
});
