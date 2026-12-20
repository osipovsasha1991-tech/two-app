import test from "node:test";
import assert from "node:assert/strict";
import { makeReminderAction } from "../src/lib/partner-reminder-action.mjs";
const ref = { eventId: "e", occurrenceId: "once" };

test("double tap returns one promise, no request before user action", async () => {
  const calls = [];
  const remind = makeReminderAction(ref, async body => {
    calls.push(body);
    return { status: "queued" };
  });
  assert.equal(calls.length, 0);
  const a = remind(), b = remind();
  assert.equal(a,b);
  assert.deepEqual(await a, { status: "queued" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].eventId, "e");
  assert.deepEqual(Object.keys(calls[0]).sort(), ["eventId","occurrenceId","requestId"]);
});
test("manual retry after dropped response or server error keeps the original key", async () => {
  const ids = [];
  const remind = makeReminderAction(ref, async body => {
    ids.push(body.requestId);
    if (ids.length === 1) throw new Error("offline");
    if (ids.length === 2) return { status: "error" };
    return { status: "duplicate" };
  });
  await assert.rejects(remind());
  assert.equal(ids.length,1);
  await assert.rejects(remind());
  assert.equal((await remind()).status, "duplicate");
  await remind();
  assert.equal(new Set(ids.slice(0,3)).size,1);
  assert.notEqual(ids[2],ids[3]);
});
