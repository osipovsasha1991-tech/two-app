import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  buildNotificationDeliveryCandidates,
  decryptPushSubscription,
  encryptPushSubscription,
  isAllowedPushEndpoint,
  isValidVapidConfig,
  buildNeutralPushPayload,
  notificationDeliveryTag,
  resolveReminderTag,
  normalizePushSubscription,
  parseNotificationSubscriptionSecret,
  processNotificationDeliveries,
  retryPlan,
} from "../src/lib/notification-push-core.mjs";
import { deferDuringQuietHours, localDateTimeToInstant } from "../src/lib/notification-time-core.mjs";
import { isNotificationWorkerRequestAuthorized } from "../src/lib/staging-config-core.mjs";

const secret = Buffer.alloc(32, 0x5a).toString("base64url");
const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/synthetic-endpoint-token",
  keys: { p256dh: Buffer.alloc(65, 7).toString("base64url"), auth: Buffer.alloc(16, 9).toString("base64url") },
};
const quietHours = { timeZone: "America/New_York", quietHoursStart: "22:00", quietHoursEnd: "08:00" };

test("push subscription validation permits supported HTTPS services and rejects arbitrary hosts", () => {
  assert.deepEqual(normalizePushSubscription(subscription), subscription);
  assert.equal(isAllowedPushEndpoint("http://fcm.googleapis.com/fcm/send/token"), false);
  assert.equal(isAllowedPushEndpoint("https://127.0.0.1/admin"), false);
  assert.equal(isAllowedPushEndpoint("https://attacker.example/push"), false);
  assert.equal(isAllowedPushEndpoint("https://fcm.googleapis.com:444/send/token"), false);
  assert.equal(normalizePushSubscription({ ...subscription, extra: "unexpected" }), null);
});

test("local push sink endpoint is accepted only with the explicit local test transport option", () => {
  const localSubscription = {
    endpoint: "http://push-sink:8765/push/123e4567-e89b-12d3-a456-426614174000",
    keys: { p256dh: Buffer.alloc(65, 7).toString("base64url"), auth: Buffer.alloc(16, 9).toString("base64url") },
  };
  assert.equal(isAllowedPushEndpoint(localSubscription.endpoint), false);
  assert.equal(normalizePushSubscription(localSubscription), null);
  assert.equal(isAllowedPushEndpoint(localSubscription.endpoint, { allowLocalTestTransport: true }), true);
  const sealed = encryptPushSubscription(localSubscription, secret, Buffer.alloc(12, 6), { allowLocalTestTransport: true });
  assert.deepEqual(decryptPushSubscription(sealed, secret, { allowLocalTestTransport: true }), localSubscription);
  for (const endpoint of [
    "http://push-sink:8765/admin",
    "http://push-sink:8765/push/123e4567-e89b-12d3-a456-426614174000?redirect=https://only-two.ru",
    "http://127.0.0.1:8765/push/123e4567-e89b-12d3-a456-426614174000",
    "http://push-sink:80/push/123e4567-e89b-12d3-a456-426614174000",
  ]) assert.equal(isAllowedPushEndpoint(endpoint, { allowLocalTestTransport: true }), false);
});

test("subscription secrets are strict and encrypted subscription storage round trips without plaintext", () => {
  assert.equal(parseNotificationSubscriptionSecret(secret)?.length, 32);
  assert.equal(parseNotificationSubscriptionSecret("short"), null);
  const sealed = encryptPushSubscription(subscription, secret, Buffer.alloc(12, 3));
  assert.notEqual(sealed.ciphertext.toString("utf8").includes(subscription.endpoint), true);
  assert.equal(sealed.endpointHash.length, 32);
  assert.deepEqual(decryptPushSubscription({ ciphertext: sealed.ciphertext, iv: sealed.iv, tag: sealed.tag }, secret), subscription);
  assert.throws(() => decryptPushSubscription({ ciphertext: sealed.ciphertext, iv: sealed.iv, tag: sealed.tag }, Buffer.alloc(32, 1).toString("base64url")));
});

test("VAPID configuration accepts only a complete valid key/contact shape", () => {
  assert.equal(isValidVapidConfig({
    WEB_PUSH_VAPID_PUBLIC_KEY: Buffer.alloc(65, 1).toString("base64url"),
    WEB_PUSH_VAPID_PRIVATE_KEY: Buffer.alloc(32, 2).toString("base64url"),
    WEB_PUSH_CONTACT: "mailto:ops@example.org",
  }), true);
  assert.equal(isValidVapidConfig({ WEB_PUSH_VAPID_PUBLIC_KEY: "short", WEB_PUSH_VAPID_PRIVATE_KEY: "short", WEB_PUSH_CONTACT: "http://localhost" }), false);
});

test("scheduled push uses every reminder offset for every expanded recurrence instance", () => {
  const deliveries = buildNotificationDeliveryCandidates({
    now: new Date("2026-12-10T12:00:00Z"),
    settings: { ...quietHours, eventsEnabled: true, birthdaysEnabled: true, anniversariesEnabled: true, travelEnabled: true, tasksEnabled: true },
    events: [
      { id: "event-1", category: "date", title: "Событие", occurrenceStart: "2026-12-12T18:00:00.000Z", reminders: [1440, 60] },
      { id: "event-1", category: "date", title: "Повтор", occurrenceStart: "2026-12-19T18:00:00.000Z", reminders: [1440, 60] },
    ],
  });
  assert.equal(deliveries.length, 4);
  assert.equal(new Set(deliveries.map((item) => item.deliveryKey)).size, 4);
  assert.deepEqual(deliveries.map((item) => item.kind), ["event", "event", "event", "event"]);
});

test("task reminders honor day offsets, user timezone, task settings, and New Year boundaries", () => {
  const cases = [
    [0, "2027-01-10"],
    [1, "2027-01-09"],
    [3, "2027-01-07"],
    [7, "2027-01-03"],
  ];
  for (const [reminderDaysBefore, expectedDate] of cases) {
    const now = localDateTimeToInstant(expectedDate, "08:30", quietHours.timeZone);
    const deliveries = buildNotificationDeliveryCandidates({
      now,
      settings: { ...quietHours, tasksEnabled: true },
      entries: [{
        id: `task-${reminderDaysBefore}`,
        collection_category: "task",
        completed_at: null,
        details: { dueDate: "2027-01-10", reminderDaysBefore },
      }],
    });
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].kind, "task");
    assert.equal(deliveries[0].scheduledAt, `${expectedDate}T14:00:00.000Z`);
    assert.match(deliveries[0].deliveryKey, new RegExp(`2027-01-10:${reminderDaysBefore}$`, "u"));
  }
  const task = { id: "task-disabled", collection_category: "task", details: { dueDate: "2027-01-10", reminderDaysBefore: 3 } };
  assert.deepEqual(buildNotificationDeliveryCandidates({
    now: new Date("2027-01-07T13:30:00.000Z"),
    settings: { ...quietHours, tasksEnabled: false },
    entries: [task],
  }), []);
  assert.deepEqual(buildNotificationDeliveryCandidates({
    now: new Date("2027-01-07T13:30:00.000Z"),
    settings: { ...quietHours, tasksEnabled: true },
    entries: [{ ...task, completed_at: "2026-12-30T12:00:00.000Z" }],
  }), []);
});

test("automatic birthdays and relationship dates respect each user's notification toggles and IANA zone", () => {
  const input = {
    now: new Date("2026-12-10T12:00:00.000Z"),
    settings: { ...quietHours, birthdaysEnabled: true, anniversariesEnabled: true, eventsEnabled: true, travelEnabled: true, tasksEnabled: true },
    automaticEvents: [
      { id: "auto-birthday-user-2026-12-11", category: "birthday", startsAt: "2026-12-11T00:00:00.000Z" },
      { id: "auto-date-date-2026-12-11", category: "relationship", startsAt: "2026-12-11T00:00:00.000Z" },
    ],
  };
  const enabled = buildNotificationDeliveryCandidates(input);
  assert.equal(enabled.length, 2);
  assert.ok(enabled.every((delivery) => delivery.scheduledAt === "2026-12-11T14:00:00.000Z"), "all-day reminders are scheduled for 09:00 in the configured New York zone");
  const disabled = buildNotificationDeliveryCandidates({ ...input, settings: { ...input.settings, birthdaysEnabled: false, anniversariesEnabled: false } });
  assert.deepEqual(disabled, []);
});

test("local scheduling preserves time zones, quiet windows, and resolves a daylight-saving gap", () => {
  assert.equal(localDateTimeToInstant("2026-03-08", "02:30", "America/New_York")?.toISOString(), "2026-03-08T07:00:00.000Z");
  assert.equal(deferDuringQuietHours("2026-12-11T03:00:00.000Z", quietHours)?.toISOString(), "2026-12-11T13:00:00.000Z");
  assert.equal(deferDuringQuietHours("2026-12-11T15:00:00.000Z", quietHours)?.toISOString(), "2026-12-11T15:00:00.000Z");
});

test("retry policy removes expired endpoints, dead-letters permanent responses, and backs off transient failures", () => {
  const now = new Date("2026-12-10T12:00:00.000Z");
  assert.equal(retryPlan(410, 1, now).action, "remove-subscription");
  assert.equal(retryPlan(403, 1, now).action, "dead-letter");
  assert.equal(retryPlan(503, 2, now).nextAttemptAt, "2026-12-10T12:01:00.000Z");
  assert.equal(retryPlan(null, 8, now).action, "dead-letter");
});

test("push click resolves only the visible reminder occurrence and never exposes it in the payload", () => {
  const occurrenceStart="2027-01-03T08:00:00.000Z";
  const sources={events:[{id:"event-1",occurrenceStart,reminders:[60]}],automaticEvents:[],entries:[]};
  const [delivery]=buildNotificationDeliveryCandidates({...sources,settings:{timeZone:"UTC",eventsEnabled:true},now:new Date("2027-01-03T06:00:00Z")});
  const payload=buildNeutralPushPayload(delivery.deliveryKey);
  assert.doesNotMatch(payload,/event-1|2027-01/);
  const {tag}=JSON.parse(payload);
  assert.deepEqual(resolveReminderTag(tag,sources), {tab:"calendar",event:"event-1",eventDate:occurrenceStart});
  assert.equal(resolveReminderTag(tag,{...sources,events:[]}),null);
  assert.equal(resolveReminderTag(tag,{...sources,events:[{...sources.events[0],reminders:[]}]}),null);
});

test("delivery runner is fakeable, settles leases, and sends only a neutral payload", async () => {
  const jobs = ["ok", "transient", "expired", "quiet"].map((id) => ({ id, attempts: 1, deliveryKey: id, subscription }));
  const settled = [];
  const result = await processNotificationDeliveries({
    claim: async (limit) => { assert.equal(limit, 4); return jobs; },
    send: async (_sub, payload, key) => {
      assert.deepEqual(JSON.parse(payload), { title: "TWO", body: "В TWO есть новое напоминание.", path: "/space", tag: notificationDeliveryTag(key) });
      assert.doesNotMatch(payload, /Событие|birthday|trip|private|secret|2026-/iu);
      if (key === "transient") throw Object.assign(new Error("do not leak"), { statusCode: 503 });
      if (key === "expired") throw Object.assign(new Error("do not leak"), { statusCode: 410 });
      if (key === "quiet") return { deferUntil: "2026-12-10T13:00:00.000Z" };
      return { statusCode: 201 };
    },
    settle: async (id, plan) => settled.push({ id, ...plan }),
    limit: 4,
    now: new Date("2026-12-10T12:00:00.000Z"),
  });
  assert.deepEqual(result, { claimed: 4, sent: 1, retried: 1, removed: 1, deadLettered: 0, deferred: 1, cancelled: 0 });
  assert.deepEqual(settled.map((item) => item.action), ["delivered", "retry", "remove-subscription", "defer"]);
  assert.equal(JSON.stringify(settled).includes("do not leak"), false);
  assert.notEqual(notificationDeliveryTag("one reminder"), notificationDeliveryTag("another reminder"));
  assert.equal(JSON.parse(buildNeutralPushPayload("one reminder")).tag, notificationDeliveryTag("one reminder"));
});

test("worker bearer authorization is exact to method, path, and a sufficiently long secret", () => {
  const workerSecret = "worker-secret-value-which-is-at-least-32-bytes";
  assert.equal(isNotificationWorkerRequestAuthorized("POST", "/api/internal/notification-delivery", `Bearer ${workerSecret}`, workerSecret), true);
  assert.equal(isNotificationWorkerRequestAuthorized("GET", "/api/internal/notification-delivery", `Bearer ${workerSecret}`, workerSecret), false);
  assert.equal(isNotificationWorkerRequestAuthorized("POST", "/api/internal/storage-cleanup", `Bearer ${workerSecret}`, workerSecret), false);
  assert.equal(isNotificationWorkerRequestAuthorized("POST", "/api/internal/notification-delivery", "Bearer wrong", workerSecret), false);
  assert.equal(isNotificationWorkerRequestAuthorized("POST", "/api/internal/notification-delivery", "Bearer short", "short"), false);
});

test("worker RLS context resets per transaction and delivery queue claims use SKIP LOCKED", async () => {
  const context = await readFile(new URL("../src/lib/db-context-core.mjs", import.meta.url), "utf8");
  const worker = await readFile(new URL("../src/lib/notification-worker.ts", import.meta.url), "utf8");
  const route = await readFile(new URL("../src/app/api/internal/notification-delivery/route.ts", import.meta.url), "utf8");
  const proxy = await readFile(new URL("../src/proxy.ts", import.meta.url), "utf8");
  assert.match(context, /\["app\.notification_worker", "0"\]/u);
  assert.match(worker, /FOR UPDATE SKIP LOCKED/u);
  assert.match(worker, /set_config\('app\.notification_worker', '1', true\)/u);
  assert.match(worker, /setUserScope\(client, item\.userId\)/u);
  assert.match(route, /NOTIFICATION_WORKER_SECRET/u);
  assert.match(proxy, /isNotificationWorkerRequestAuthorized/u);
});

test("subscription persistence queues delivery atomically and logout removes this device subscription", async () => {
  const route = await readFile(new URL("../src/app/api/notifications/push-subscription/route.ts", import.meta.url), "utf8");
  const space = await readFile(new URL("../src/app/space/page.tsx", import.meta.url), "utf8");
  assert.match(route, /WITH saved_subscription AS \([\s\S]*?INSERT INTO notification_user_queue/u);
  assert.match(route, /INSERT INTO notification_user_queue \(user_id\)[\s\S]*?ON CONFLICT DO NOTHING/u);
  assert.doesNotMatch(route, /INSERT INTO notification_user_queue \(user_id\)[\s\S]*?ON CONFLICT \(/u);
  assert.match(space, /api\/notifications\/push-subscription[\s\S]*?method: "DELETE"[\s\S]*?subscription\.unsubscribe\(\)[\s\S]*?api\/auth\/logout/u);
});
