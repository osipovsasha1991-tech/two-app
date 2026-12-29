import assert from "node:assert/strict";
import { calendarSeries, markPayment, newBudget } from "../src/lib/budget.mjs";
import { expandCalendarEvents } from "../src/lib/calendar-core.mjs";
import { buildNotificationDeliveryCandidates } from "../src/lib/notification-push-core.mjs";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildNotificationCandidates, formatNotificationBody, normalizeNotificationSettings } from "../src/lib/notification-core.mjs";

const migration = await readFile(new URL("../database/migrations/2026120911_notifications.sql", import.meta.url), "utf8");
const pushMigration = await readFile(new URL("../database/migrations/2026120918_notification_web_push.sql", import.meta.url), "utf8");
const schema = await readFile(new URL("../database/schema.sql", import.meta.url), "utf8");
const checker = await readFile(new URL("../scripts/check-schema.mjs", import.meta.url), "utf8");
const route = await readFile(new URL("../src/app/api/notifications/route.ts", import.meta.url), "utf8");
const notificationData = await readFile(new URL("../src/lib/notification-data.ts", import.meta.url), "utf8");
const worker = await readFile(new URL("../src/lib/notification-worker.ts", import.meta.url), "utf8");
const ui = await readFile(new URL("../src/app/space/notification-center.tsx", import.meta.url), "utf8");
const device = await readFile(new URL("../src/app/space/notification-device.tsx", import.meta.url), "utf8");

test("notification settings accept only the complete fixed boolean contract", () => {
  assert.deepEqual(normalizeNotificationSettings({ eventsEnabled: true, birthdaysEnabled: false, anniversariesEnabled: true, travelEnabled: false, tasksEnabled: true, timeZone: "Europe/Moscow", quietHoursStart: "22:00", quietHoursEnd: "08:00" }), {
    eventsEnabled: true, birthdaysEnabled: false, anniversariesEnabled: true, travelEnabled: false, tasksEnabled: true,
    timeZone: "Europe/Moscow", quietHoursStart: "22:00", quietHoursEnd: "08:00",
  });
  assert.equal(normalizeNotificationSettings({ eventsEnabled: true, birthdaysEnabled: true, anniversariesEnabled: true, travelEnabled: true, tasksEnabled: true, timeZone: "UTC", quietHoursStart: "22:00", quietHoursEnd: "22:00" }), null);
  assert.equal(normalizeNotificationSettings({ eventsEnabled: true, birthdaysEnabled: true, anniversariesEnabled: true, travelEnabled: true, tasksEnabled: true, timeZone: "../../etc/passwd", quietHoursStart: null, quietHoursEnd: null }), null);
  assert.equal(normalizeNotificationSettings({ eventsEnabled: true, birthdaysEnabled: true, anniversariesEnabled: true, travelEnabled: true, tasksEnabled: true, timeZone: "UTC", quietHoursStart: null, quietHoursEnd: null, admin: true }), null);
});

test("inbox candidates cover calendar events, automatic dates, trips and due tasks", () => {
  const rows = buildNotificationCandidates({
    now: new Date("2026-12-10T12:00:00Z"),
    settings: { eventsEnabled: true, birthdaysEnabled: true, anniversariesEnabled: true, travelEnabled: true, tasksEnabled: true },
    events: [
      { id: "00000000-0000-4000-8000-000000000001", title: "Кино", category: "date", occurrenceStart: "2026-12-12T18:00:00Z", reminders: [1440] },
      { id: "00000000-0000-4000-8000-000000000002", title: "День рождения · Аня", category: "birthday", occurrenceStart: "2026-12-12T00:00:00Z", reminders: [], automatic: true },
    ],
    automaticEvents: [{ id: "auto-birthday-user-2026-12-12", title: "День рождения · Аня", category: "birthday", startsAt: "2026-12-12T00:00:00Z" }],
    entries: [
      { id: "task-1", title: "Купить билеты", collection_category: "task", details: { dueDate: "2026-12-13", priority: "high" } },
      { id: "trip-1", title: "Псков", collection_category: "travel", details: { startsOn: "2026-12-20" }, calendar_event_id: "00000000-0000-4000-8000-000000000003" },
    ],
  });
  assert.deepEqual(rows.map((item) => item.kind).sort(), ["birthday", "event", "task", "trip"]);
  assert.equal(rows.filter((item) => item.title.includes("Аня")).length, 1, "automatic occurrences are not duplicated by event expansion");
  assert.equal(rows.find((item) => item.kind === "task").entryId, "task-1");
  assert.equal(rows.find((item) => item.kind === "trip").calendarEventId, "00000000-0000-4000-8000-000000000003");
  assert.equal(rows.find((item) => item.kind === "trip").entryId, null, "a notification links to one source so its database check remains valid");
});

test("saved preferences suppress their notification categories and completed tasks", () => {
  const rows = buildNotificationCandidates({
    now: new Date("2026-12-10T12:00:00Z"),
    settings: { eventsEnabled: false, birthdaysEnabled: false, anniversariesEnabled: false, travelEnabled: false, tasksEnabled: true },
    events: [{ id: "event-1", title: "Встреча", category: "date", occurrenceStart: "2026-12-11T12:00:00Z", reminders: [] }],
    automaticEvents: [{ id: "auto-date", title: "Годовщина", category: "relationship", startsAt: "2026-12-11T00:00:00Z" }],
    entries: [
      { id: "done", title: "Готово", collection_category: "task", details: { dueDate: "2026-12-11", status: "done" } },
      { id: "open", title: "Открыто", collection_category: "task", details: { dueDate: "2026-12-11" } },
    ],
  });
  assert.deepEqual(rows.map((item) => item.title), ["Открыто"]);
});

test("candidate generation is bounded, validates dates, and uses stable deduplication keys", () => {
  const rows = buildNotificationCandidates({
    now: new Date("2026-12-10T12:00:00Z"), settings: {},
    events: [
      { id: "event-1", title: "В сроке", category: "date", occurrenceStart: "2026-12-11T10:00:00Z", reminders: [] },
      { id: "event-2", title: "Далеко", category: "date", occurrenceStart: "2027-02-01T10:00:00Z", reminders: [] },
      { id: "event-3", title: "Не дата", category: "date", occurrenceStart: "invalid", reminders: [] },
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].dedupeKey, "calendar:event-1:2026-12-11");
});

test("relative notification dates use the user's local calendar day instead of UTC", () => {
  const now = new Date("2026-12-12T21:15:00.000Z"); // 00:15 on Dec 13 in Moscow
  const date = (day) => ({ id: `00000000-0000-4000-8000-${String(day).padStart(12, "0")}`, title: `Date ${day}`, category: "date", occurrenceStart: `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`, timeZone: "Europe/Moscow", reminders: [] });
  const rows = buildNotificationCandidates({
    now,
    settings: { timeZone: "Europe/Moscow" },
    events: [date(13), date(14), date(20)],
  });
  assert.equal(rows.find((item) => item.targetDate === "2026-12-13")?.body, "Сегодня");
  assert.equal(rows.find((item) => item.targetDate === "2026-12-14")?.body, "Завтра");
  assert.equal(rows.find((item) => item.targetDate === "2026-12-20")?.body, "Через 7 дн.");
  assert.equal(formatNotificationBody("Завтра", "2026-12-13", "Europe/Moscow", now), "Сегодня");
  assert.equal(formatNotificationBody("Через 2 дн.", "2026-12-14", "Europe/Moscow", now), "Завтра");
  assert.equal(formatNotificationBody("Через 8 дн.", "2026-12-20", "Europe/Moscow", now), "Через 7 дн.");
  assert.equal(formatNotificationBody("Срок задачи · Через 2 дн.", "2026-12-14", "Europe/Moscow", now), "Срок задачи · Завтра");
});

test("relative notification labels handle past dates and recalculate after local midnight", () => {
  assert.equal(formatNotificationBody("Сегодня", "2026-12-13", "Europe/Moscow", "2026-12-13T21:30:00.000Z"), "Вчера");
  assert.equal(formatNotificationBody("Вчера", "2026-12-12", "Europe/Moscow", "2026-12-15T00:30:00.000Z"), "Прошло 3 дн.");
  assert.equal(formatNotificationBody("Завтра", "2026-12-14", "Europe/Moscow", "2026-12-13T21:01:00.000Z"), "Сегодня");
});

test("recent shared partner actions create private generic inbox items without exposing record contents", () => {
  const eventId = "00000000-0000-4000-8000-000000000011";
  const taskId = "00000000-0000-4000-8000-000000000012";
  const rows = buildNotificationCandidates({
    now: new Date("2026-12-10T12:00:00Z"),
    partnerActivities: [
      { activityType: "event", sourceId: eventId, calendarEventId: eventId, createdAt: "2026-12-10T11:00:00Z", secretTitle: "Личная тема" },
      { activityType: "task", sourceId: taskId, entryId: taskId, createdAt: "2026-12-10T10:00:00Z", secretTitle: "Личное дело" },
      { activityType: "finance", sourceId: "00000000-0000-4000-8000-000000000013", createdAt: "2026-12-10T09:00:00Z", amount: "999999" },
      { activityType: "photo", sourceId: "00000000-0000-4000-8000-000000000014", createdAt: "2026-12-08T09:00:00Z" },
      { activityType: "event", sourceId: "not-a-uuid", createdAt: "2026-12-10T11:00:00Z" },
    ],
  });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((item) => item.title).sort(), [
    "Партнёр добавил общий расход",
    "Партнёр добавил общее дело",
    "Партнёр добавил общее событие",
  ].sort());
  assert.equal(rows.find((item) => item.kind === "task").entryId, taskId);
  assert.equal(rows.find((item) => item.kind === "event").calendarEventId, eventId);
  assert.ok(rows.every((item) => !JSON.stringify(item).includes("Личная тема") && !JSON.stringify(item).includes("Личное дело") && !JSON.stringify(item).includes("999999")));
  assert.equal(rows.find((item) => item.title.includes("расход")).dedupeKey, "partner-activity:finance:00000000-0000-4000-8000-000000000013");
});

test("notification migration and baseline enforce per-user RLS and durable deduplication", () => {
  for (const source of [migration, schema]) {
    assert.match(source, /CREATE TABLE IF NOT EXISTS user_notification_settings/u);
    assert.match(source, /CREATE TABLE IF NOT EXISTS user_notifications/u);
    assert.match(source, /UNIQUE \(owner_user_id, dedupe_key\)/u);
    assert.match(source, /user_notifications ENABLE ROW LEVEL SECURITY/u);
    assert.match(source, /user_notifications FORCE ROW LEVEL SECURITY/u);
    assert.match(source, /two_user_notifications_owner/u);
    assert.match(source, /two_notification_settings_owner/u);
    assert.match(source, /calendar_event_id UUID REFERENCES calendar_events\(id\) ON DELETE CASCADE/u);
    assert.match(source, /entry_id UUID REFERENCES couple_entries\(id\) ON DELETE CASCADE/u);
  }
  assert.match(checker, /user_notification_settings/u);
  assert.match(checker, /user_notifications:u:unique/u);
  assert.match(checker, /two_user_notifications_owner/u);
});

test("Web Push migration stores encrypted user-owned subscriptions and a forced-RLS worker outbox", () => {
  for (const source of [pushMigration, schema]) {
    assert.match(source, /CREATE TABLE IF NOT EXISTS user_push_subscriptions/u);
    assert.match(source, /encrypted_subscription BYTEA/u);
    assert.match(source, /endpoint_hash BYTEA/u);
    assert.match(source, /CREATE TABLE IF NOT EXISTS notification_user_queue/u);
    assert.match(source, /CREATE TABLE IF NOT EXISTS notification_delivery_outbox/u);
    assert.match(source, /UNIQUE \(user_id, subscription_id, delivery_key\)/u);
    for (const table of ["user_push_subscriptions", "notification_user_queue", "notification_delivery_outbox"]) {
      assert.match(source, new RegExp(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`, "u"));
      assert.match(source, new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`, "u"));
    }
    assert.match(source, /two_notification_user_queue_self_insert/u);
    assert.match(source, /two_notification_delivery_outbox_worker/u);
  }
  assert.match(worker, /FOR UPDATE SKIP LOCKED/u);
  assert.match(worker, /SET lease_until=NOW\(\) \+ INTERVAL '5 minutes', lease_token=gen_random_uuid\(\)/u);
  assert.match(checker, /notification_delivery_outbox/u);
});

test("early payment cancels this month's inbox and push only, and undo restores them", () => {
  const plan=newBudget("2027-01",false);
  plan.bills.push({name:"Интернет",owner:0,day:10,cat:1,sum:"900",approx:false,meter:0});
  const now=new Date("2027-01-05T05:30:00Z");
  const change={kind:"bills",index:0,month:"2027-01",markedOn:"2027-01-05",paid:true};
  const paid=markPayment(plan,change,now);
  const schedules=(p,month)=>{
    const [s]=calendarSeries(p,[]);
    const check=new Date(month+"-05T05:30:00Z");
    const events=expandCalendarEvents([{
      id:"1bbbe918-d9e8-4157-a557-3dfa81b9b929",title:s.title,category:"other",allDay:true,
      timeZone:"UTC",startsAt:s.date+"T00:00:00.000Z",recurrence:{frequency:"monthly",interval:1,until:s.until},
      reminders:[1440],exceptions:s.paid.map(d=>d+"T00:00:00.000Z")
    }],check,new Date(month+"-20T00:00:00Z"));
    const input={now:check,events,settings:{timeZone:"Europe/Moscow",eventsEnabled:true}};
    return [buildNotificationCandidates(input).length,buildNotificationDeliveryCandidates(input).length];
  };
  assert.deepEqual(schedules(plan,"2027-01"),[1,1]);
  assert.deepEqual(schedules(paid,"2027-01"),[0,0]);
  assert.deepEqual(schedules(paid,"2027-02"),[1,1]);
  assert.deepEqual(schedules(markPayment(paid,{...change,paid:false},now),"2027-01"),[1,1]);
});

test("API keeps notification responses private and only updates rows through owner-scoped RLS", () => {
  assert.match(route, /Cache-Control["']?: ["']no-store, private/u);
  assert.match(route, /isSameOriginRequest\(request\)/u);
  assert.match(notificationData, /ON CONFLICT \(owner_user_id, dedupe_key\) DO NOTHING/u);
  assert.match(notificationData, /created_by<>\$1::uuid/u);
  assert.match(notificationData, /e\.visibility='partner'/u);
  assert.match(notificationData, /photo\.visibility='shared'/u);
  assert.match(notificationData, /NOW\(\) - INTERVAL '24 hours'/u);
  assert.match(route, /UPDATE user_notifications SET read_at=NOW\(\) WHERE read_at IS NULL/u);
  assert.match(route, /target_date::text AS target_date/u);
  assert.match(route, /x-two-time-zone/u);
  assert.match(route, /new Intl\.DateTimeFormat\("en-US", \{ timeZone: value \}\)/u);
  assert.match(route, /ORDER BY created_at DESC LIMIT \$1/u);
  assert.match(route, /EXISTS \(\s*SELECT 1 FROM calendar_events e WHERE e\.id=n\.calendar_event_id\s+AND \(e\.schedule_id IS NULL OR NOT EXISTS/u);
  assert.match(route, /x\.event_id=e\.id AND x\.occurrence_start=\(n\.target_date::timestamp AT TIME ZONE 'UTC'\)/u);
  assert.equal(route.split("$"+"{visibleOccurrence}").length-1,2);
  assert.match(worker, /x\.event_id=e\.id AND x\.occurrence_start=\$2::timestamptz AND x\.override IS NULL/u);
  assert.match(route, /EXISTS \(SELECT 1 FROM couple_entries ce WHERE ce.id=n.entry_id\)/u);
  assert.match(ui, /Системные уведомления/u);
  assert.match(ui, /useNotificationDevice\(\)/u);
  assert.match(device, /Notification\.requestPermission\(\)/u);
  assert.equal(device.match(/Notification\.requestPermission\(/gu)?.length, 1);
  assert.match(device, /\(mode==="restore" \|\| mode==="enable"\) && env.permission==="default"/u);
  assert.doesNotMatch(ui.replace(/<details[\s\S]*?<\/details>/gu, ""), /VAPID|Service Worker|Push-подписка|Восстановить подписку/u);
  assert.match(ui, /Расширенная диагностика[\s\S]+Service Worker[\s\S]+VAPID/u);
  assert.match(ui, /formatTripDate\(item\.target_date, "short"\)/u);
  assert.match(ui, /closeButtonLabel="Закрыть уведомления"/u);
  assert.match(ui, /stickyHeader showCloseButton/u);
  assert.match(ui, /formatNotificationBody\(item\.body, item\.target_date, settings\.timeZone/u);
  assert.doesNotMatch(ui, /max-h-\[72dvh\].*overflow-y-auto/u);
  assert.match(ui, /Прочитать всё/u);
});
