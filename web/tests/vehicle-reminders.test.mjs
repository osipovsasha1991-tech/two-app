import assert from "node:assert/strict";
import test from "node:test";
import { buildVehicleEvents } from "../src/lib/vehicle-core.mjs";
import { buildNotificationCandidates } from "../src/lib/notification-core.mjs";
import {
  buildNeutralPushPayload, buildNotificationDeliveryCandidates, resolveReminderTag,
} from "../src/lib/notification-push-core.mjs";

const policy = { startDate: "2026-01-03", endDate: "2027-01-02", cost: 21750 };
const car = {
  id: "00000000-0000-4000-8000-000000000033", scope: "personal", isOwner: true, revision: 1,
  make: "Honda", model: "Civic", osago: policy, kasko: policy, service: { date: policy.endDate, cost: 13500 },
};
const settings = { timeZone: "Europe/Moscow", eventsEnabled: true, birthdaysEnabled: false, anniversariesEnabled: false };
const now = new Date("2026-12-25T21:05:00Z"); // December 26 in Moscow
function sources(cars) {
  return {
    events: [], entries: [], settings, now,
    automaticEvents: buildVehicleEvents(cars, "2026-12-01", "2027-06-01"),
  };
}

test("vehicle inbox starts seven local days before the deadline, once per policy or service", () => {
  const input = sources([car, car]);
  const inbox = (iso) => buildNotificationCandidates({ ...input, now: new Date(iso) });
  assert.deepEqual(inbox("2026-12-25T20:59:59Z"), []);
  const rows = buildNotificationCandidates(input);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((item) => item.kind === "event" && item.targetDate === policy.endDate && item.calendarEventId === null));
  assert.deepEqual(rows.map((item) => item.dedupeKey).sort(), ["kasko", "osago", "service"].map((kind) =>
    `automatic:auto-vehicle-${car.id}-${kind}-2027-01-02`));
  assert.deepEqual(inbox("2027-01-02T20:59:59Z").map((item) => item.dedupeKey), rows.map((item) => item.dedupeKey));
  assert.deepEqual(inbox("2027-01-02T21:00:00Z"), []);
});

test("vehicle reminders honor event settings independently of birthdays and anniversaries", () => {
  const muted = { ...sources([car]), settings: { ...settings, eventsEnabled: false, birthdaysEnabled: true, anniversariesEnabled: true } };
  assert.deepEqual(buildNotificationDeliveryCandidates(muted), []);
  assert.deepEqual(buildNotificationCandidates(muted), []);
});

test("same-day deadlines share a schedule, never a delivery key, and open the correct calendar event", () => {
  const input = sources([car, car]);
  const jobs = buildNotificationDeliveryCandidates(input);
  assert.equal(new Set(jobs.map((job) => job.deliveryKey)).size, 9);
  assert.deepEqual(jobs, buildNotificationDeliveryCandidates(sources([car])));
  assert.deepEqual([...new Set(jobs.map((job) => job.scheduledAt))],
    ["2026-12-26T06:00:00.000Z", "2027-01-01T06:00:00.000Z", "2027-01-02T06:00:00.000Z"]);
  for (const job of jobs) {
    assert.equal(job.kind, "event");
    const payload = buildNeutralPushPayload(job.deliveryKey);
    assert.doesNotMatch(payload, /Honda|Civic|ОСАГО|КАСКО|Техобслуживание|21750|13500|vehicle|2027-01-02/u);
    const target = resolveReminderTag(JSON.parse(payload).tag, input);
    assert.equal(target.tab, "calendar");
    assert.equal(target.eventDate, "2027-01-02T00:00:00.000Z");
    assert.ok(job.deliveryKey.startsWith(`automatic:${target.event}:`));
  }
});

test("vehicle push preserves wall time across DST, defers during quiet hours and drops stale jobs", () => {
  const input = {
    ...sources([{ ...car, osago: null, kasko: null, service: { date: "2027-03-16", cost: null } }]),
    now: new Date("2027-03-08T12:00Z"),
    settings: { ...settings, timeZone: "America/New_York", quietHoursStart: "22:00", quietHoursEnd: "10:30" },
  };
  assert.deepEqual(buildNotificationDeliveryCandidates(input).map((job) => job.scheduledAt), [
    "2027-03-09T15:30:00.000Z", "2027-03-15T14:30:00.000Z", "2027-03-16T14:30:00.000Z",
  ]);
  assert.deepEqual(buildNotificationDeliveryCandidates({ ...input, now: new Date("2027-03-16T21:00Z") }), []);
});

test("revoked sharing, deleted policies and renewed deadlines invalidate old jobs and links", () => {
  const shared = { ...car, scope: "couple", kasko: null, service: null };
  const old = buildNotificationDeliveryCandidates(sources([shared]));
  const renamed = sources([{ ...shared, model: "Accord", revision: 2 }]);
  assert.deepEqual(buildNotificationDeliveryCandidates(renamed), old);
  assert.match(buildNotificationCandidates(renamed)[0].title, /Accord/u);
  for (const changed of [sources([]), sources([{ ...shared, osago: null }]),
    sources([{ ...shared, osago: { ...policy, endDate: "2027-01-03" } }])]) {
    const keys = new Set(buildNotificationDeliveryCandidates(changed).map((job) => job.deliveryKey));
    for (const job of old) {
      assert.equal(keys.has(job.deliveryKey), false);
      assert.equal(resolveReminderTag(JSON.parse(buildNeutralPushPayload(job.deliveryKey)).tag, changed), null);
    }
  }
});
