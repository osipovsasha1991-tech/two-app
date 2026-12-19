import { addCalendarDays, dayDistance, isValidDateOnly } from "./calendar-core.mjs";
import { dateInTimeZone, isValidTimeZone } from "./notification-time-core.mjs";

const DAY = 86400000;
const KINDS = new Set(["event", "birthday", "anniversary", "trip", "task"]);
const PARTNER_ACTIVITY_COPY = {
  event: { kind: "event", title: "Партнёр добавил общее событие", body: "Откройте календарь TWO." },
  task: { kind: "task", title: "Партнёр добавил общее дело", body: "Откройте коллекцию TWO." },
  trip: { kind: "trip", title: "Партнёр запланировал путешествие", body: "Откройте пространство TWO." },
  photo: { kind: "event", title: "Партнёр добавил общее воспоминание", body: "Откройте раздел воспоминаний TWO." },
  finance: { kind: "event", title: "Партнёр добавил общий расход", body: "Откройте совместные финансы TWO." },
};

function dateOnly(value) {
  if (typeof value !== "string") return null;
  const date = value.slice(0, 10);
  return isValidDateOnly(date) ? date : null;
}

export function dateLabel(date, today) {
  const days = dayDistance(date, today);
  if (days === 0) return "Сегодня";
  if (days === 1) return "Завтра";
  if (days > 1) return `Через ${days} дн.`;
  if (days === -1) return "Вчера";
  return `Прошло ${Math.abs(days)} дн.`;
}

function eventDateOnly(event, fallbackTimeZone) {
  if (event.allDay === true || typeof event.occurrenceStart === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(event.occurrenceStart)) {
    return dateOnly(event.occurrenceStart);
  }
  return dateInTimeZone(event.occurrenceStart, event.timeZone || fallbackTimeZone);
}

/** Format the date-relative part at read time so a stored inbox row never goes stale. */
export function formatNotificationBody(body, targetDate, timeZone = "UTC", now = new Date()) {
  const date = dateOnly(targetDate);
  if (!date) return typeof body === "string" ? body : "";
  const today = dateInTimeZone(now, timeZone) ?? new Date(now).toISOString().slice(0, 10);
  const prefix = typeof body === "string" && body.startsWith("Путешествие ·") ? "Путешествие"
    : typeof body === "string" && body.startsWith("Срок задачи ·") ? "Срок задачи" : "";
  const label = dateLabel(date, today);
  return prefix ? `${prefix} · ${label}` : label;
}

function candidate({ key, kind, title, body, date, calendarEventId = null, entryId = null }) {
  if (!KINDS.has(kind) || typeof key !== "string" || !key || key.length > 240) return null;
  const safeTitle = typeof title === "string" ? title.trim().slice(0, 180) : "";
  if (!safeTitle) return null;
  const safeCalendarEventId = typeof calendarEventId === "string" ? calendarEventId : null;
  return {
    dedupeKey: key,
    kind,
    title: safeTitle,
    body: typeof body === "string" ? body.trim().slice(0, 500) : "",
    calendarEventId: safeCalendarEventId,
    entryId: safeCalendarEventId ? null : typeof entryId === "string" ? entryId : null,
    targetDate: dateOnly(date),
  };
}

/** Build bounded, idempotent inbox candidates from data already visible to the authenticated user. */
export function buildNotificationCandidates({ events = [], automaticEvents = [], entries = [], partnerActivities = [], now = new Date(), settings = {} }) {
  const instant = new Date(now);
  if (!Number.isFinite(instant.getTime())) return [];
  const timeZone = isValidTimeZone(settings.timeZone) ? settings.timeZone : "UTC";
  const today = dateInTimeZone(instant, timeZone) ?? instant.toISOString().slice(0, 10);
  const limit = addCalendarDays(today, 31);
  const output = new Map();

  for (const event of events) {
    if (event.automatic === true) continue;
    const date = eventDateOnly(event, timeZone);
    if (!date || date < today || date > limit) continue;
    const category = String(event.category || "").toLowerCase();
    const kind = ["trip", "travel", "holiday"].includes(category) ? "trip"
      : category === "birthday" ? "birthday"
        : ["relationship", "anniversary"].includes(category) ? "anniversary" : "event";
    const enabled = kind === "trip" ? settings.travelEnabled
      : kind === "birthday" ? settings.birthdaysEnabled
        : kind === "anniversary" ? settings.anniversariesEnabled : settings.eventsEnabled;
    if (enabled === false) continue;
    const days = dayDistance(date, today);
    if (days > 7 && !(Array.isArray(event.reminders) && event.reminders.some((minutes) => Number.isInteger(minutes) && minutes > 0 && minutes >= (days * 24 * 60 - 24 * 60)))) continue;
    const row = candidate({
      key: `calendar:${event.id}:${date}`,
      kind,
      title: event.title,
      body: dateLabel(date, today),
      date,
      calendarEventId: /^[0-9a-f-]{36}$/iu.test(String(event.id)) ? String(event.id) : null,
    });
    if (row) output.set(row.dedupeKey, row);
  }

  for (const event of automaticEvents) {
    const date = dateOnly(event.startsAt);
    if (!date || date < today || date > limit) continue;
    const vehicle = event.category === "vehicle";
    if (event.advance) continue;
    const lead = event.reminderDays ?? (vehicle ? 7 : 31);
    if (dayDistance(date, today) > lead) continue;
    const kind = vehicle ? "event" : event.category === "birthday" ? "birthday" : "anniversary";
    const enabled = vehicle ? settings.eventsEnabled
      : kind === "birthday" ? settings.birthdaysEnabled : settings.anniversariesEnabled;
    if (enabled === false) continue;
    const row = candidate({
      key: `automatic:${event.id}`,
      kind,
      title: event.title,
      body: dateLabel(date, today),
      date,
    });
    if (row) output.set(row.dedupeKey, row);
  }

  for (const entry of entries) {
    const details = entry.details && typeof entry.details === "object" && !Array.isArray(entry.details) ? entry.details : {};
    const isTask = ["task", "goal"].includes(entry.collection_category);
    const isTrip = entry.collection_category === "travel";
    if ((!isTask && !isTrip) || (isTask && settings.tasksEnabled === false) || (isTrip && settings.travelEnabled === false)) continue;
    if (entry.completed_at || details.status === "done") continue;
    const date = dateOnly(isTrip ? details.startsOn : details.dueDate);
    if (!date || date < today || date > limit) continue;
    const kind = isTrip ? "trip" : "task";
    if (isTrip && typeof entry.calendar_event_id === "string" && [...output.values()].some((item) => item.calendarEventId === entry.calendar_event_id && item.targetDate === date)) continue;
    const row = candidate({
      key: `entry:${entry.id}:${kind}:${date}`,
      kind,
      title: entry.title,
      body: `${isTrip ? "Путешествие" : "Срок задачи"} · ${dateLabel(date, today)}`,
      date,
      calendarEventId: typeof entry.calendar_event_id === "string" ? entry.calendar_event_id : null,
      entryId: entry.id,
    });
    if (row) output.set(row.dedupeKey, row);
  }

  const recentAfter = instant.getTime() - DAY;
  for (const activity of partnerActivities) {
    const copy = PARTNER_ACTIVITY_COPY[activity.activityType];
    const sourceId = typeof activity.sourceId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(activity.sourceId)
      ? activity.sourceId : null;
    const createdAt = new Date(activity.createdAt);
    if (!copy || !sourceId || !Number.isFinite(createdAt.getTime()) || createdAt.getTime() < recentAfter || createdAt.getTime() > instant.getTime()) continue;
    const row = candidate({
      key: `partner-activity:${activity.activityType}:${sourceId}`,
      kind: copy.kind,
      title: copy.title,
      body: copy.body,
      date: null,
      calendarEventId: activity.activityType === "event" && typeof activity.calendarEventId === "string" ? activity.calendarEventId : null,
      entryId: ["task", "trip"].includes(activity.activityType) && typeof activity.entryId === "string" ? activity.entryId : null,
    });
    if (row) output.set(row.dedupeKey, row);
  }

  return [...output.values()].sort((left, right) => (left.targetDate ?? "").localeCompare(right.targetDate ?? "") || left.title.localeCompare(right.title, "ru")).slice(0, 100);
}

export function normalizeNotificationSettings(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const fields = ["eventsEnabled", "birthdaysEnabled", "anniversariesEnabled", "travelEnabled", "tasksEnabled", "timeZone", "quietHoursStart", "quietHoursEnd"];
  const booleanFields = ["eventsEnabled", "birthdaysEnabled", "anniversariesEnabled", "travelEnabled", "tasksEnabled"];
  if (booleanFields.some((key) => typeof input[key] !== "boolean") || Object.keys(input).some((key) => !fields.includes(key))) return null;
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
  const quietDisabled = input.quietHoursStart === null && input.quietHoursEnd === null;
  const quietEnabled = typeof input.quietHoursStart === "string" && typeof input.quietHoursEnd === "string"
    && timePattern.test(input.quietHoursStart) && timePattern.test(input.quietHoursEnd)
    && input.quietHoursStart !== input.quietHoursEnd;
  if ((!quietDisabled && !quietEnabled) || !isValidTimeZone(input.timeZone)) return null;
  return {
    eventsEnabled: input.eventsEnabled,
    birthdaysEnabled: input.birthdaysEnabled,
    anniversariesEnabled: input.anniversariesEnabled,
    travelEnabled: input.travelEnabled,
    tasksEnabled: input.tasksEnabled,
    timeZone: input.timeZone,
    quietHoursStart: quietDisabled ? null : input.quietHoursStart,
    quietHoursEnd: quietDisabled ? null : input.quietHoursEnd,
  };
}
