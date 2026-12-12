import assert from "node:assert/strict";
import test from "node:test";
import { buildAutomaticCalendarEvents, expandCalendarEvents, getCalendarFieldsAtInstant, isValidDateOnly, isValidIanaTimeZone, normalizeCalendarEvent, normalizeDateOnlyValue, zonedLocalDateTimeToIso } from "../src/lib/calendar-core.mjs";
import { buildProfileUpsert, normalizeProfilePatch } from "../src/lib/profile-data-core.mjs";

test("date-only validation rejects rollover dates and accepts leap days", () => {
  assert.equal(isValidDateOnly("2024-02-29"), true);
  assert.equal(isValidDateOnly("2025-02-29"), false);
  assert.equal(isValidDateOnly("2025-04-31"), false);
  assert.equal(isValidDateOnly("2025-4-01"), false);
});

test("PostgreSQL DATE values retain their calendar day and generate annual dates", () => {
  const parsedDate = new Date(2023, 11, 13);
  assert.equal(normalizeDateOnlyValue(parsedDate), "2023-12-13");
  assert.equal(normalizeDateOnlyValue("2023-12-13"), "2023-12-13");

  const events = buildAutomaticCalendarEvents({
    birthdays: [{ user_id: "birthday-user", display_name: "Имя", birthday: new Date(2000, 11, 12) }],
    relationshipDates: [{ id: "relationship-date", kind: "relationship_start", event_date: parsedDate, show_in_calendar: true }],
    children: [],
  }, "2026-12-01T00:00:00.000Z", "2027-01-15T00:00:00.000Z");

  assert.ok(events.some((event) => event.id === "auto-date-relationship-date-2026-12-13"));
  assert.ok(events.some((event) => event.id === "auto-birthday-birthday-user-2026-12-12"));
});

test("profile patch allows only bounded fields and rejects future or invalid birthdays", () => {
  assert.deepEqual(normalizeProfilePatch({ birthday: "2024-02-29", gender: "woman", city: "  Казань  " }, "2026-12-09"), {
    updates: { birthday: "2024-02-29", gender: "woman", city: "Казань" },
  });
  assert.match(normalizeProfilePatch({ birthday: "2025-02-29" }).error, /корректную дату/u);
  assert.match(normalizeProfilePatch({ birthday: "2099-01-01" }, "2026-12-09").error, /не позднее/u);
  assert.match(normalizeProfilePatch({ isAdmin: true }).error, /Нет данных/u);
  assert.deepEqual(normalizeProfilePatch({ birthdayVisibility: "private" }), { updates: { birthday_visibility: "private" } });
  assert.match(normalizeProfilePatch({ birthdayVisibility: "world" }).error, /кому показывать дату рождения/u);
});

test("profile SQL uses a fixed whitelist for dynamic update columns", () => {
  const query = buildProfileUpsert("user-id", { display_name: "Имя", city: "Город" });
  assert.match(query.sql, /INSERT INTO profiles \(user_id, display_name, city\)/u);
  assert.deepEqual(query.values, ["user-id", "Имя", "Город"]);
  const visibility = buildProfileUpsert("user-id", { birthday_visibility: "private" });
  assert.match(visibility.sql, /birthday_visibility/u);
  assert.deepEqual(visibility.values, ["user-id", "private"]);
  assert.doesNotMatch(query.sql, /Имя|Город|user-id/u);
  assert.throws(() => buildProfileUpsert("user-id", { "city; DROP TABLE users": "x" }), /empty/u);
});

test("calendar event validation rejects malformed dates and unsafe URL schemes", () => {
  const base = { title: "Свидание", startsAt: "2026-12-10T18:00:00.000Z", recurrence: { frequency: "none", interval: 1 }, reminders: [1440] };
  assert.equal(normalizeCalendarEvent(base).event.title, "Свидание");
  assert.match(normalizeCalendarEvent({ ...base, recurrence: { frequency: "weekly", interval: 1, until: "2026-02-31" } }).error, /дату окончания/u);
  assert.match(normalizeCalendarEvent({ ...base, url: "javascript:alert(1)" }).error, /HTTP или HTTPS/u);
  assert.equal(normalizeCalendarEvent({ ...base, reminders: [90] }).event.reminders[0], 90, "custom intervals are accepted in minutes");
  assert.match(normalizeCalendarEvent({ ...base, reminders: [4] }).error, /напоминания/u);
  assert.match(normalizeCalendarEvent({ ...base, reminders: [525601] }).error, /напоминания/u);
  assert.equal(normalizeCalendarEvent({ ...base, timeZone: "Europe/Moscow" }).event.timeZone, "Europe/Moscow");
  assert.match(normalizeCalendarEvent({ ...base, timeZone: "../../etc/passwd" }).error, /часовой пояс/u);
});

test("IANA timezone conversion preserves local clock time and resolves daylight-saving transitions", () => {
  assert.equal(isValidIanaTimeZone("Europe/Moscow"), true);
  assert.equal(isValidIanaTimeZone("Not/A_Time_Zone"), false);

  const moscow = zonedLocalDateTimeToIso("2026-01-15", "18:45", "Europe/Moscow");
  assert.equal(moscow, "2026-01-15T15:45:00.000Z");
  assert.deepEqual(getCalendarFieldsAtInstant(moscow, "Europe/Moscow"), { date: "2026-01-15", time: "18:45" });

  // A nonexistent spring-forward time is moved forward by the DST gap.
  const springGap = zonedLocalDateTimeToIso("2026-03-08", "02:30", "America/New_York");
  assert.equal(springGap, "2026-03-08T07:30:00.000Z");
  assert.deepEqual(getCalendarFieldsAtInstant(springGap, "America/New_York"), { date: "2026-03-08", time: "03:30" });

  // For the repeated autumn hour, the earlier occurrence is selected deterministically.
  const autumnOverlap = zonedLocalDateTimeToIso("2026-11-01", "01:30", "America/New_York");
  assert.equal(autumnOverlap, "2026-11-01T05:30:00.000Z");
});

test("recurring events retain their IANA wall time through DST and leap-year boundaries", () => {
  const start = zonedLocalDateTimeToIso("2026-03-01", "09:00", "America/New_York");
  const weekly = expandCalendarEvents([{
    id: "dst-weekly", startsAt: start, timeZone: "America/New_York", allDay: false,
    recurrence: { frequency: "weekly", interval: 1, until: "2026-03-29" }, exceptions: [], reminders: [],
  }], "2026-03-01T00:00:00.000Z", "2026-04-01T00:00:00.000Z");
  assert.deepEqual(weekly.map((event) => event.occurrenceStart), [
    "2026-03-01T14:00:00.000Z", "2026-03-08T13:00:00.000Z", "2026-03-15T13:00:00.000Z", "2026-03-22T13:00:00.000Z", "2026-03-29T13:00:00.000Z",
  ]);
  assert.deepEqual(weekly.map((event) => getCalendarFieldsAtInstant(event.occurrenceStart, event.timeZone).time), ["09:00", "09:00", "09:00", "09:00", "09:00"]);

  const leapStart = zonedLocalDateTimeToIso("2024-02-29", "10:15", "Europe/Moscow");
  const yearly = expandCalendarEvents([{
    id: "leap-yearly", startsAt: leapStart, timeZone: "Europe/Moscow", allDay: false,
    recurrence: { frequency: "yearly", interval: 1, until: "2028-02-29" }, exceptions: [], reminders: [],
  }], "2025-01-01T00:00:00.000Z", "2029-01-01T00:00:00.000Z");
  assert.deepEqual(yearly.map((event) => getCalendarFieldsAtInstant(event.occurrenceStart, event.timeZone).date), [
    "2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29",
  ]);
});

test("automatic milestone visibility is evaluated independently for calendar and home", () => {
  const source = {
    birthdays: [], children: [], relationshipDates: [
      { id: "calendar-only", kind: "custom", title: "Только календарь", event_date: "2026-12-10", show_in_calendar: true, show_on_home: false },
      { id: "home-only", kind: "custom", title: "Только главная", event_date: "2026-12-11", show_in_calendar: false, show_on_home: true },
      { id: "private", kind: "first_sex", title: "Личная", event_date: "2026-12-12", show_in_calendar: false, show_on_home: false, sensitive: true },
    ],
  };
  const from = "2026-12-01T00:00:00.000Z";
  const to = "2027-01-01T00:00:00.000Z";
  assert.deepEqual(buildAutomaticCalendarEvents(source, from, to).map((event) => event.title), ["Только календарь"]);
  assert.deepEqual(buildAutomaticCalendarEvents(source, from, to, "home").map((event) => event.title), ["Только главная"]);
});

test("recurrence expands in the requested window and omits deleted occurrences", () => {
  const events = expandCalendarEvents([{
    id: "event-1", title: "Прогулка", startsAt: "2026-12-01T10:00:00.000Z", endsAt: null,
    recurrence: { frequency: "weekly", interval: 1, until: "2026-12-31" }, reminders: [], exceptions: ["2026-12-15T10:00:00.000Z"],
  }], "2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z");
  assert.deepEqual(events.map((event) => event.occurrenceStart), [
    "2026-12-01T10:00:00.000Z", "2026-12-08T10:00:00.000Z", "2026-12-22T10:00:00.000Z", "2026-12-29T10:00:00.000Z",
  ]);
});

test("calendar expansion normalizes PostgreSQL Date timestamps before sorting", () => {
  const [event] = expandCalendarEvents([{
    id: "postgres-timestamp", title: "Событие из PostgreSQL",
    startsAt: new Date("2026-12-10T18:00:00.000Z"),
    endsAt: new Date("2026-12-10T19:00:00.000Z"),
    recurrence: { frequency: "none", interval: 1 }, exceptions: [], overrides: [],
  }], "2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z");

  assert.equal(event.startsAt, "2026-12-10T18:00:00.000Z");
  assert.equal(event.endsAt, "2026-12-10T19:00:00.000Z");
  assert.equal(event.occurrenceStart, "2026-12-10T18:00:00.000Z");
  assert.equal(event.occurrenceEnd, "2026-12-10T19:00:00.000Z");
});

test("a recurring occurrence override changes only the selected instance and follows a moved date into its new window", () => {
  const series = {
    id: "event-overrides", title: "Обычная прогулка", description: "Исходное описание", category: "date",
    startsAt: "2026-12-01T10:00:00.000Z", endsAt: "2026-12-01T11:00:00.000Z", allDay: false,
    timeZone: "Europe/Moscow", recurrence: { frequency: "weekly", interval: 1, until: "2026-12-31" },
    exceptions: [], reminders: [1440], overrides: [{
      occurrenceStart: "2026-12-08T10:00:00.000Z",
      override: { title: "Перенесённая прогулка", startsAt: "2026-12-10T12:00:00.000Z", endsAt: "2026-12-10T13:30:00.000Z", allDay: false },
    }],
  };
  const month = expandCalendarEvents([series], "2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z");
  const moved = month.find((event) => event.hasOccurrenceOverride);
  assert.equal(moved?.title, "Перенесённая прогулка");
  assert.equal(moved?.occurrenceStart, "2026-12-10T12:00:00.000Z");
  assert.equal(moved?.occurrenceEnd, "2026-12-10T13:30:00.000Z");
  assert.equal(moved?.seriesOccurrenceStart, "2026-12-08T10:00:00.000Z");
  assert.deepEqual(month.filter((event) => !event.hasOccurrenceOverride).map((event) => event.occurrenceStart), [
    "2026-12-01T10:00:00.000Z", "2026-12-15T10:00:00.000Z", "2026-12-22T10:00:00.000Z", "2026-12-29T10:00:00.000Z",
  ]);

  const movedForward = { ...series, overrides: [{
    ...series.overrides[0],
    override: { ...series.overrides[0].override, startsAt: "2026-12-18T12:00:00.000Z", endsAt: "2026-12-18T13:30:00.000Z" },
  }] };
  const movedIntoRange = expandCalendarEvents([movedForward], "2026-12-15T00:00:00.000Z", "2026-12-20T00:00:00.000Z");
  assert.deepEqual(movedIntoRange.map((event) => event.occurrenceStart), ["2026-12-15T10:00:00.000Z", "2026-12-18T12:00:00.000Z"]);
});

test("a deleted recurrence tombstone suppresses a stale override", () => {
  const [event] = expandCalendarEvents([{
    id: "deleted-override", startsAt: "2026-12-01T10:00:00.000Z", recurrence: { frequency: "weekly", interval: 1 },
    exceptions: ["2026-12-08T10:00:00.000Z"],
    overrides: [{ occurrenceStart: "2026-12-08T10:00:00.000Z", override: { title: "Не показывать", startsAt: "2026-12-09T10:00:00.000Z" } }],
  }], "2026-12-01T00:00:00.000Z", "2026-12-15T00:00:00.000Z");
  assert.equal(event.occurrenceStart, "2026-12-01T10:00:00.000Z");
});

test("multi-day all-day events retain their inclusive occurrence end", () => {
  const [event] = expandCalendarEvents([{
    id: "event-range", startsAt: "2026-12-10T00:00:00.000Z", endsAt: "2026-12-12T23:59:59.999Z", allDay: true,
    recurrence: { frequency: "none", interval: 1 }, reminders: [],
  }], "2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z");
  assert.equal(event.occurrenceStart, "2026-12-10T00:00:00.000Z");
  assert.equal(event.occurrenceEnd, "2026-12-12T23:59:59.999Z");
});

test("automatic birthdays and relationship milestones are dynamic, unique, and calendar-date safe", () => {
  const events = buildAutomaticCalendarEvents({
    birthdays: [{ user_id: "user-a", display_name: "Аня", birthday: "2000-02-29" }],
    relationshipDates: [
      { id: "rel-a", kind: "relationship_start", title: "Начало", event_date: "2024-01-31", show_in_calendar: true },
      { id: "rel-secret", kind: "first_sex", title: "Личная дата", event_date: "2024-03-01", show_in_calendar: false },
    ],
    children: [],
  }, "2025-01-01T00:00:00.000Z", "2025-12-31T23:59:59.999Z");
  const birthday = events.find((event) => event.title === "День рождения · Аня · 25 лет");
  assert.equal(birthday?.startsAt, "2025-02-28T00:00:00.000Z");
  assert.ok(events.some((event) => event.title === "Вашим отношениям 1 год" && event.startsAt === "2025-01-31T00:00:00.000Z"));
  assert.ok(events.some((event) => event.title === "Месяц вместе" && event.startsAt === "2024-02-29T00:00:00.000Z") === false, "events outside the requested window are omitted");
  assert.equal(events.some((event) => event.id.includes("rel-secret")), false, "hidden intimate dates are excluded from the calendar");
  assert.equal(new Set(events.map((event) => event.id)).size, events.length, "generated events have stable unique identifiers");
});

test("custom memories recur yearly, update from current source data, and include all-day dates for the rest of today", () => {
  const rangeStart = "2026-06-15T17:30:00.000Z";
  const rangeEnd = "2027-06-16T00:00:00.000Z";
  const source = {
    birthdays: [{ user_id: "birthday-user", display_name: "Аня", birthday: "1990-06-15" }],
    children: [{ id: "child-1", display_name: "Миша", birthday: "2018-02-28" }],
    relationshipDates: [
      { id: "custom-1", kind: "custom", title: "Наш переезд", event_date: "2020-06-15", show_in_calendar: true, show_on_home: true },
      { id: "hidden", kind: "custom", title: "Личная дата", event_date: "2020-06-15", show_in_calendar: false, show_on_home: false, sensitive: true },
    ],
  };
  const events = buildAutomaticCalendarEvents(source, rangeStart, rangeEnd, "home");
  assert.ok(events.some((event) => event.id === "auto-birthday-birthday-user-2026-06-15"));
  assert.ok(events.some((event) => event.id === "auto-date-custom-1-2026-06-15" && event.title === "Наш переезд"));
  assert.ok(events.some((event) => event.id === "auto-date-custom-1-2027-06-15"));
  assert.ok(events.some((event) => event.id === "auto-birthday-child-1-2027-02-28"));
  assert.equal(events.some((event) => event.id.includes("hidden")), false);
  assert.equal(new Set(events.map((event) => event.id)).size, events.length);

  const changed = buildAutomaticCalendarEvents({ ...source, relationshipDates: [{ ...source.relationshipDates[0], event_date: "2020-07-01" }] }, "2026-06-15T00:00:00.000Z", "2026-07-02T00:00:00.000Z", "home");
  assert.ok(changed.some((event) => event.id === "auto-date-custom-1-2026-07-01"));
  assert.equal(changed.some((event) => event.id === "auto-date-custom-1-2026-06-15"), false);

  const expandedToday = expandCalendarEvents(events, rangeStart, rangeEnd);
  assert.ok(expandedToday.some((event) => event.id === "auto-date-custom-1-2026-06-15"));
});

test("all-day calendar entries remain visible for the rest of their selected date", () => {
  const [event] = expandCalendarEvents([{
    id: "all-day-today", startsAt: "2026-06-15T00:00:00.000Z", endsAt: null, allDay: true,
    recurrence: { frequency: "none", interval: 1 }, exceptions: [], reminders: [],
  }], "2026-06-15T17:30:00.000Z", "2026-06-16T00:00:00.000Z");
  assert.equal(event?.occurrenceStart, "2026-06-15T00:00:00.000Z");
});
