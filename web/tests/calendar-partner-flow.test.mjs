import test from "node:test";
import assert from "node:assert/strict";
import { makeReminderRoute } from "../src/lib/partner-reminder-http.mjs";
import { makeReminderAction } from "../src/lib/partner-reminder-action.mjs";
import { preparePartnerPush } from "../src/lib/partner-event-reminder.mjs";
import { normalizeBirthday, upcomingBirthdays } from "../src/lib/close-birthdays.mjs";

test("birthday → tap → HTTP → lost response → manual retry → one partner job → event link", async () => {
  const today = "2026-12-17";
  const person = normalizeBirthday({
    id: "p1", name: "Катя", relation: "sister", day: 2, month: 1, relativeOfId: "a",
  }, today);
  const [next] = upcomingBirthdays([person],today);
  const ref = { eventId: "birthday." + person.id, occurrenceId: next.date };
  const snapshot = {
    coupleId: "c1", members: ["a","b"].map(userId => ({
      userId, membershipId: userId + "-v1", deviceIds: [userId + "-phone"], pushEnabled: true, showDetails: true
    })),
    event: {
      id: ref.eventId, occurrenceId: next.date, coupleId: "c1", kind: "birthday",
      visibility: "shared", saved: true, visibleToBoth: true, surprise: false,
      title: "День рождения · " + person.name, date: next.date, time: null
    }
  };
  const outbox = [];
  const post = makeReminderRoute({
    authorizeMutation: async () => ({userId: "a"}),
    readJson: async req => req.json(),
    transact: async (req,run) => run({
      snapshot, nowMs: 2000, lastQueuedMs: null, requestSeen: outbox.some(item => item.key === req.requestId),
      async enqueue(job){outbox.push({ key:req.requestId,job });}
    })
  });
  let calls = 0;
  const remind = makeReminderAction(ref, async body => {
    const response = await post(new Request("https://two.invalid/api/reminders", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)
    }));
    if (++calls === 1) throw new Error("response dropped");
    return response.json();
  });
  await assert.rejects(remind(), /response dropped/);
  assert.equal((await remind()).status,"duplicate");
  assert.equal(outbox.length,1);
  const {job} = outbox[0];
  const link = ({eventId,occurrenceId}) => "/space?event=" + eventId + "&on=" + occurrenceId;
  const push = preparePartnerPush(job, snapshot, link);
  assert.deepEqual(push.deviceIds,["b-phone"]);
  assert.match(push.payload.body,/Катя.*2 января 2027.*весь день/);
  assert.equal(push.payload.url, "/space?event=birthday.p1&on=2027-01-02");
  snapshot.event.visibleToBoth = false;
  assert.equal(preparePartnerPush(job, snapshot, link), null);
});
