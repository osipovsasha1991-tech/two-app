import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildNotificationCandidates, normalizeNotificationSettings } from "../src/lib/notification-core.mjs";

const migration = await readFile(new URL("../database/migrations/2026120911_notifications.sql", import.meta.url), "utf8");
const schema = await readFile(new URL("../database/schema.sql", import.meta.url), "utf8");
const checker = await readFile(new URL("../scripts/check-schema.mjs", import.meta.url), "utf8");
const route = await readFile(new URL("../src/app/api/notifications/route.ts", import.meta.url), "utf8");
const ui = await readFile(new URL("../src/app/space/notification-center.tsx", import.meta.url), "utf8");

test("notification settings accept only the complete fixed boolean contract", () => {
  assert.deepEqual(normalizeNotificationSettings({ eventsEnabled: true, birthdaysEnabled: false, anniversariesEnabled: true, travelEnabled: false, tasksEnabled: true }), {
    eventsEnabled: true, birthdaysEnabled: false, anniversariesEnabled: true, travelEnabled: false, tasksEnabled: true,
  });
  assert.equal(normalizeNotificationSettings({ eventsEnabled: true, birthdaysEnabled: true, anniversariesEnabled: true, travelEnabled: true }), null);
  assert.equal(normalizeNotificationSettings({ eventsEnabled: true, birthdaysEnabled: true, anniversariesEnabled: true, travelEnabled: true, tasksEnabled: true, admin: true }), null);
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

test("API keeps notification responses private and only updates rows through owner-scoped RLS", () => {
  assert.match(route, /Cache-Control["']?: ["']no-store, private/u);
  assert.match(route, /isSameOriginRequest\(request\)/u);
  assert.match(route, /ON CONFLICT \(owner_user_id, dedupe_key\) DO NOTHING/u);
  assert.match(route, /UPDATE user_notifications SET read_at=NOW\(\) WHERE read_at IS NULL/u);
  assert.match(route, /ORDER BY created_at DESC LIMIT \$1/u);
  assert.match(route, /EXISTS \(SELECT 1 FROM calendar_events e WHERE e.id=n.calendar_event_id\)/u);
  assert.match(route, /EXISTS \(SELECT 1 FROM couple_entries ce WHERE ce.id=n.entry_id\)/u);
  assert.match(ui, /Фоновые push-уведомления пока не отправляются/u);
});
