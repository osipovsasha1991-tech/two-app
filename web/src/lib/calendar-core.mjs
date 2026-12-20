import { birthdayForYear } from "./close-birthdays.mjs";
const FREQUENCIES = new Set(["none", "daily", "weekly", "monthly", "yearly", "custom"]);
const STANDARD_REMINDER_MINUTES = new Set([0, 60, 1440, 4320, 10080, 43200]);
const MAX_REMINDER_MINUTES = 525600;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/u;

export const CALENDAR_MIN_YEAR = 1900;
export const CALENDAR_MAX_YEAR = 2100;

function calendarSelection(year, monthIndex, selectedDay) {
  const selected = typeof selectedDay === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/u.exec(selectedDay) : null;
  const requestedDay = selected ? Number(selected[3]) : 1;
  const lastDay = new Date(year, monthIndex + 1, 0).getDate();
  const day = Math.min(Math.max(requestedDay, 1), lastDay);
  return {
    month: new Date(year, monthIndex, 1),
    selectedDay: `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
  };
}

export function selectCalendarMonth(currentMonth, monthIndex, selectedDay) {
  if (!(currentMonth instanceof Date) || !Number.isFinite(currentMonth.getTime()) || !Number.isInteger(monthIndex) || monthIndex < 0 || monthIndex > 11) return null;
  return calendarSelection(currentMonth.getFullYear(), monthIndex, selectedDay);
}

export function selectCalendarYear(currentMonth, year, selectedDay) {
  if (!(currentMonth instanceof Date) || !Number.isFinite(currentMonth.getTime()) || !Number.isInteger(year) || year < CALENDAR_MIN_YEAR || year > CALENDAR_MAX_YEAR) return null;
  return calendarSelection(year, currentMonth.getMonth(), selectedDay);
}

export function shiftCalendarMonth(currentMonth, step, selectedDay) {
  if (!(currentMonth instanceof Date) || !Number.isFinite(currentMonth.getTime()) || !Number.isInteger(step)) return null;
  const next = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + step, 1);
  if (next.getFullYear() < CALENDAR_MIN_YEAR || next.getFullYear() > CALENDAR_MAX_YEAR) return null;
  return calendarSelection(next.getFullYear(), next.getMonth(), selectedDay);
}

export function getCalendarGridDays(month) {
  if (!(month instanceof Date) || !Number.isFinite(month.getTime())) return [];
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(first.getFullYear(), first.getMonth(), 1 - offset);
  return Array.from({ length: 42 }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index));
}

export function isValidDateOnly(value) {
  if (typeof value !== "string" || !DATE_ONLY.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Preserve PostgreSQL DATE values regardless of the process timezone. */
export function normalizeDateOnlyValue(value) {
  let dateOnly = null;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:$|T)/u.test(value)) dateOnly = value.slice(0, 10);
  else if (value instanceof Date && Number.isFinite(value.getTime())) {
    dateOnly = `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  }
  return dateOnly && isValidDateOnly(dateOnly) ? dateOnly : null;
}

export function isValidIanaTimeZone(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 100 || value !== value.trim()) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date(0)); return true; }
  catch { return false; }
}

const CALENDAR_CATEGORY_LABELS = Object.freeze({
  relationship: "Отношения", relationship_start: "Памятная дата", anniversary: "Годовщина",
  date: "Свидание", birthday: "День рождения", holiday: "Праздник", trip: "Путешествие", vehicle: "Автомобиль",
  travel: "Путешествие", family: "Семья", task: "Дела", shopping: "Покупки", other: "Событие",
  first_kiss: "Памятная дата", first_sex: "Памятная дата", wedding: "Годовщина",
});

export function calendarCategoryLabel(value) {
  if (typeof value !== "string") return "Событие";
  return CALENDAR_CATEGORY_LABELS[value.trim().toLowerCase()] ?? "Событие";
}

const CALENDAR_TIME_ZONES = [
  "UTC", "Europe/Kaliningrad", "Europe/Moscow", "Europe/Samara", "Asia/Yekaterinburg", "Asia/Omsk",
  "Asia/Krasnoyarsk", "Asia/Irkutsk", "Asia/Yakutsk", "Asia/Vladivostok", "Asia/Magadan", "Asia/Kamchatka",
  "Europe/London", "Europe/Paris", "Europe/Istanbul", "Asia/Dubai", "Asia/Tbilisi", "Asia/Almaty", "Asia/Tokyo",
  "America/New_York", "America/Los_Angeles",
];

const CALENDAR_TIME_ZONE_CITIES = Object.freeze({
  UTC: "Всемирное время", "Europe/Kaliningrad": "Калининград", "Europe/Moscow": "Москва",
  "Europe/Samara": "Самара", "Asia/Yekaterinburg": "Екатеринбург", "Asia/Omsk": "Омск",
  "Asia/Krasnoyarsk": "Красноярск", "Asia/Irkutsk": "Иркутск", "Asia/Yakutsk": "Якутск",
  "Asia/Vladivostok": "Владивосток", "Asia/Magadan": "Магадан", "Asia/Kamchatka": "Камчатка",
  "Europe/London": "Лондон", "Europe/Paris": "Париж", "Europe/Istanbul": "Стамбул",
  "Asia/Dubai": "Дубай", "Asia/Tbilisi": "Тбилиси", "Asia/Almaty": "Алматы", "Asia/Tokyo": "Токио",
  "America/New_York": "Нью-Йорк", "America/Los_Angeles": "Лос-Анджелес",
});

function timeZoneReferenceDate(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === "string" && DATE_ONLY.test(value)) return new Date(`${value}T12:00:00.000Z`);
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : new Date();
}

/** Human-friendly city and offset; the IANA identifier remains the stored value. */
export function calendarTimeZoneLabel(timeZone, date = new Date()) {
  const zone = isValidIanaTimeZone(timeZone) ? timeZone : "UTC";
  const instant = timeZoneReferenceDate(date);
  const city = CALENDAR_TIME_ZONE_CITIES[zone]
    ?? new Intl.DateTimeFormat("ru-RU", { timeZone: zone, timeZoneName: "longGeneric" }).formatToParts(instant).find((part) => part.type === "timeZoneName")?.value
    ?? "Местное время";
  const rawOffset = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(instant).find((part) => part.type === "timeZoneName")?.value ?? "GMT";
  const offset = rawOffset === "GMT" ? "UTC+00:00" : rawOffset.replace(/^GMT/u, "UTC");
  return `${city} · ${offset}`;
}

export function calendarTimeZoneOptions(currentZone, date = new Date()) {
  const zones = [...CALENDAR_TIME_ZONES];
  if (isValidIanaTimeZone(currentZone) && !zones.includes(currentZone)) zones.unshift(currentZone);
  return zones.map((value) => ({ value, label: calendarTimeZoneLabel(value, date) }));
}

function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US-u-nu-latn", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]));
  return { year: values.year, month: values.month, day: values.day, hour: values.hour, minute: values.minute, second: values.second, millisecond: date.getUTCMilliseconds() };
}

function wallTimeEpoch(parts) {
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, parts.millisecond ?? 0);
}

function sameWallTime(left, right) {
  return left.year === right.year && left.month === right.month && left.day === right.day && left.hour === right.hour && left.minute === right.minute && left.second === right.second;
}

function timeZoneOffsetAt(timestamp, timeZone) {
  const date = new Date(timestamp);
  const local = zonedParts(date, timeZone);
  return wallTimeEpoch({ ...local, millisecond: 0 }) - Math.floor(timestamp / 1000) * 1000;
}

function wallTimeToIso(parts, timeZone) {
  if (!isValidIanaTimeZone(timeZone)) return null;
  const target = wallTimeEpoch(parts);
  const before = timeZoneOffsetAt(target - 36 * 3600000, timeZone);
  const after = timeZoneOffsetAt(target + 36 * 3600000, timeZone);
  const offsets = [...new Set([before, after])];
  const candidates = offsets
    .map((offset) => target - offset)
    .filter((timestamp) => sameWallTime(zonedParts(new Date(timestamp), timeZone), parts))
    .sort((left, right) => left - right);
  if (candidates.length) return new Date(candidates[0]).toISOString();
  if (after > before) {
    const shifted = target + (after - before);
    const shiftedParts = {
      year: new Date(shifted).getUTCFullYear(), month: new Date(shifted).getUTCMonth() + 1, day: new Date(shifted).getUTCDate(),
      hour: new Date(shifted).getUTCHours(), minute: new Date(shifted).getUTCMinutes(), second: new Date(shifted).getUTCSeconds(), millisecond: new Date(shifted).getUTCMilliseconds(),
    };
    return wallTimeToIso(shiftedParts, timeZone);
  }
  return null;
}

/** Convert a local calendar date/time in an IANA zone to an instant, including DST transitions. */
export function zonedLocalDateTimeToIso(dateOnly, timeOnly, timeZone) {
  if (!isValidDateOnly(dateOnly) || typeof timeOnly !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/u.test(timeOnly) || !isValidIanaTimeZone(timeZone)) return null;
  const [year, month, day] = dateOnly.split("-").map(Number);
  const [hour, minute] = timeOnly.split(":").map(Number);
  return wallTimeToIso({ year, month, day, hour, minute, second: 0, millisecond: 0 }, timeZone);
}

export function getCalendarFieldsAtInstant(value, timeZone) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || !isValidIanaTimeZone(timeZone)) return null;
  const parts = zonedParts(date, timeZone);
  return {
    date: `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`,
    time: `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`,
  };
}

/** Resolve the inclusive date range shown by the grid. Trip-event end timestamps are exclusive. */
export function getCalendarEventDayRange(event) {
  const start = typeof event?.occurrenceStart === "string" ? event.occurrenceStart : typeof event?.startsAt === "string" ? event.startsAt : "";
  const end = typeof event?.occurrenceEnd === "string" ? event.occurrenceEnd : typeof event?.endsAt === "string" ? event.endsAt : "";
  const startDate = event?.allDay ? start.slice(0, 10) : getCalendarFieldsAtInstant(start, event?.timeZone || "UTC")?.date;
  if (!startDate || !isValidDateOnly(startDate)) return null;
  if (!end) return { startDate, endDate: startDate };
  const endInstant = new Date(end);
  if (!Number.isFinite(endInstant.getTime())) return { startDate, endDate: startDate };
  // Travel events store an exclusive midnight after the last date. User-created all-day
  // events retain their explicit inclusive end at 23:59:59.999.
  if (event?.allDay && endInstant.getUTCHours() === 0 && endInstant.getUTCMinutes() === 0
      && endInstant.getUTCSeconds() === 0 && endInstant.getUTCMilliseconds() === 0) {
    endInstant.setTime(endInstant.getTime() - 1);
  }
  const endDate = event?.allDay ? endInstant.toISOString().slice(0, 10) : getCalendarFieldsAtInstant(endInstant.toISOString(), event?.timeZone || "UTC")?.date;
  return endDate && isValidDateOnly(endDate) && endDate >= startDate ? { startDate, endDate } : { startDate, endDate: startDate };
}

function addRecurrenceInTimeZone(baseParts, occurrenceIndex, frequency, interval, timeZone) {
  const date = new Date(Date.UTC(baseParts.year, baseParts.month - 1, baseParts.day));
  if (["daily", "custom"].includes(frequency)) date.setUTCDate(date.getUTCDate() + occurrenceIndex * interval);
  else if (frequency === "weekly") date.setUTCDate(date.getUTCDate() + occurrenceIndex * interval * 7);
  else if (frequency === "monthly") {
    const monthStart = new Date(Date.UTC(baseParts.year, baseParts.month - 1 + occurrenceIndex * interval, 1));
    const lastDay = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0)).getUTCDate();
    monthStart.setUTCDate(Math.min(baseParts.day, lastDay));
    date.setTime(monthStart.getTime());
  } else if (frequency === "yearly") {
    const year = baseParts.year + occurrenceIndex * interval;
    const lastDay = new Date(Date.UTC(year, baseParts.month, 0)).getUTCDate();
    date.setUTCFullYear(year, baseParts.month - 1, Math.min(baseParts.day, lastDay));
  }
  return wallTimeToIso({
    year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(),
    hour: baseParts.hour, minute: baseParts.minute, second: baseParts.second, millisecond: baseParts.millisecond,
  }, timeZone);
}

const DATE_EVENT_LABELS = {
  relationship_start: "Вашим отношениям",
  first_kiss: "С первого поцелуя",
  first_sex: "С первой близости",
  wedding: "Со дня свадьбы",
};

function dateKeyUtc(date) { return date.toISOString().slice(0, 10); }

// Date-only labels use UTC as a neutral calendar, never the elapsed time between local midnights.
export function dayDistance(target, today) {
  return (Date.parse(target + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400000;
}

export function addCalendarDays(date, days) {
  const result = new Date(date + "T00:00:00Z");
  result.setUTCDate(result.getUTCDate() + days);
  return dateKeyUtc(result);
}

const firstDay = 1;
export const relationshipMilestones = [100, 200, 300, 500, 1000];
export function daysInclusive(start, today) {
  return Math.max(firstDay, dayDistance(today, start) + firstDay);
}

export function relationshipDay(start, number) {
  return addCalendarDays(start, number - firstDay);
}

function dateAtYear(dateOnly, year) {
  const [, month, day] = dateOnly.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1, Math.min(day, lastDay)));
}

function russianYears(years) {
  const lastTwo = years % 100;
  const last = years % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return "лет";
  if (last === 1) return "год";
  if (last >= 2 && last <= 4) return "года";
  return "лет";
}

export function russianAge(age) { return `${age} ${russianYears(age)}`; }

/** Creates virtual all-day entries from profile and couple dates without writing duplicate rows. */
/** @param {{birthdays?: Array<{user_id?: string; id?: string; display_name?: string | null; birthday?: string | null}>, relationshipDates?: Array<{id?: string; kind?: string; title?: string; event_date?: string; show_in_calendar?: boolean; show_on_home?: boolean}>, children?: Array<{id?: string; display_name?: string | null; birthday?: string | null}>}} data */
export function buildAutomaticCalendarEvents({ birthdays = [], relationshipDates = [], children = [] }, rangeStart, rangeEnd, surface = "calendar") {
  const start = new Date(rangeStart);
  const end = new Date(rangeEnd);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) return [];
  const output = [];
  const startYear = start.getUTCFullYear();
  const endYear = end.getUTCFullYear();

  function add(sourceId, date, title, scope = "couple", category = "other", extra = {}) {
    const key = dateKeyUtc(date);
    const timestamp = date.getTime();
    // Date-only milestones occupy the whole UTC calendar day, including when
    // a request starts later that day (for example the home page's current time).
    if (timestamp >= end.getTime() || timestamp + 86400000 <= start.getTime()) return;
    output.push({
      ...extra, id: `auto-${sourceId}-${key}`, title, description: "", category, startsAt: `${key}T00:00:00.000Z`, endsAt: null,
      allDay: true, location: null, url: null, recurrence: { frequency: "none", interval: 1, until: null }, reminders: [],
      visibility: scope === "personal" ? "private" : "partner", canEdit: false, exceptions: [], scope, automatic: true,
    });
  }

  for (const person of [...birthdays, ...children]) {
    const birth = normalizeDateOnlyValue(person.birthday) ?? "";
    if (!person.birth_day && !isValidDateOnly(birth)) continue;
    const sourceId = person.user_id || person.id;
    if (!sourceId) continue;
    const name = typeof person.display_name === "string" && person.display_name.trim() ? person.display_name.trim() : null;
    for (let year = startYear; year <= endYear + 1; year += 1) {
      const parts = person.birth_day
        ? { day: person.birth_day, month: person.birth_month, year: person.birth_year }
        : { day: Number(birth.slice(8)), month: Number(birth.slice(5, 7)), year: Number(birth.slice(0, 4)) };
      const projected = birthdayForYear(parts, year);
      if (!projected) continue;
      const occurrence = new Date(projected.date + "T00:00:00Z");
      const age = projected.age;
      const label = name ? `День рождения · ${name}` : "День рождения";
      const personal = (person.birthday_visibility ?? person.visibility) === "private";
      add(`birthday-${sourceId}`, occurrence, age > 0 ? `${label} · ${russianAge(age)}` : label, personal ? "personal" : "couple", "birthday",
        { reminderDays: person.reminder_days });
      if (person.reminder_days > 0) {
        add("advance-birthday-" + sourceId, new Date(occurrence.getTime() - person.reminder_days * 86400000),
          "Напоминание · " + label + " · " + projected.date.split("-").reverse().join("."),
          personal ? "personal" : "couple", "birthday", { advance: true });
      }
    }
  }

  for (const milestone of relationshipDates) {
    const base = normalizeDateOnlyValue(milestone.event_date) ?? "";
    if (!isValidDateOnly(base) || (surface === "home" ? milestone.show_on_home === false : milestone.show_in_calendar === false)) continue;
    const kind = milestone.kind;
    const label = DATE_EVENT_LABELS[kind];
    const sourceId = milestone.id;
    if (!sourceId) continue;
    if (kind === "custom") {
      for (let year = startYear; year <= endYear; year += 1) {
        add(`date-${sourceId}`, dateAtYear(base, year), String(milestone.title || "Памятная дата"), "couple", "relationship");
      }
      continue;
    }
    if (!label) continue;
    for (let year = startYear; year <= endYear; year += 1) {
      const occurrence = dateAtYear(base, year);
      const years = year - Number(base.slice(0, 4));
      if (years < 1) continue;
      add(`date-${sourceId}`, occurrence, kind === "relationship_start" ? `${label} ${russianAge(years)}` : `${label} · ${russianAge(years)}`, "couple", "relationship");
    }
    if (kind !== "relationship_start") continue;
    const [year, month, day] = base.split("-").map(Number);
    for (const months of [1, 3, 6]) {
      const monthDate = new Date(Date.UTC(year, month - 1 + months, 1));
      const lastDay = new Date(Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth() + 1, 0)).getUTCDate();
      monthDate.setUTCDate(Math.min(day, lastDay));
      add(`date-${sourceId}-month-${months}`, monthDate, months === 1 ? "Месяц вместе" : `${months} месяца вместе`, "couple", "relationship");
    }
    for (const days of relationshipMilestones) {
      const date = new Date(relationshipDay(base, days) + "T00:00:00Z");
      add(`date-${sourceId}-days-${days}`, date, `${days} дней вместе`, "couple", "relationship");
    }
  }
  return output.sort((left, right) => left.startsAt.localeCompare(right.startsAt));
}

export function normalizeCalendarEvent(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "Проверьте данные события." };
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const category = typeof input.category === "string" ? input.category.trim() : "other";
  const startsAt = typeof input.startsAt === "string" ? new Date(input.startsAt) : null;
  const endsAt = typeof input.endsAt === "string" && input.endsAt ? new Date(input.endsAt) : null;
  const allDay = input.allDay === true;
  const location = typeof input.location === "string" && input.location.trim() ? input.location.trim() : null;
  const timeZone = input.timeZone ?? "UTC";
  if (!isValidIanaTimeZone(timeZone)) return { error: "Укажите корректный часовой пояс IANA." };
  let url = null;
  if (input.url !== undefined && input.url !== null && input.url !== "") {
    if (typeof input.url !== "string" || input.url.length > 2048) return { error: "Ссылка должна использовать HTTP или HTTPS." };
    try {
      const parsed = new URL(input.url);
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return { error: "Ссылка должна использовать HTTP или HTTPS." };
      url = parsed.toString();
    } catch { return { error: "Проверьте ссылку события." }; }
  }
  const recurrence = input.recurrence ?? { frequency: "none", interval: 1 };
  if (!recurrence || typeof recurrence !== "object" || Array.isArray(recurrence) || !FREQUENCIES.has(recurrence.frequency) || !Number.isInteger(recurrence.interval ?? 1) || (recurrence.interval ?? 1) < 1 || (recurrence.interval ?? 1) > 365) return { error: "Проверьте повторение события." };
  const until = recurrence.until ?? null;
  if (until !== null && !isValidDateOnly(until)) return { error: "Проверьте дату окончания повторений." };
  const reminders = input.reminders ?? [];
  if (!Array.isArray(reminders) || reminders.length > 6 || reminders.some((item) =>
    !Number.isInteger(item) || (!STANDARD_REMINDER_MINUTES.has(item) && (item < 5 || item > MAX_REMINDER_MINUTES)))) return { error: "Проверьте напоминания." };
  if (!title || title.length > 180 || description.length > 5000 || category.length > 60 || !startsAt || !Number.isFinite(startsAt.getTime()) || (endsAt && (!Number.isFinite(endsAt.getTime()) || endsAt < startsAt)) || (location && location.length > 240)) return { error: "Название или дата события заполнены некорректно." };
  return {
    event: {
      title, description, category, startsAt: startsAt.toISOString(), endsAt: endsAt?.toISOString() ?? null,
      allDay, location, url, timeZone, recurrence: { frequency: recurrence.frequency, interval: recurrence.interval ?? 1, until }, reminders,
    },
  };
}

/** Expand only the requested calendar window; recurring series remain one DB row. */
export function expandCalendarEvents(events, rangeStart, rangeEnd, maxPerSeries = 500) {
  const start = new Date(rangeStart);
  const end = new Date(rangeEnd);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) return [];
  const output = [];
  for (const event of events) {
    // GET /calendar/events already expanded these instances on the server.
    // Preserve their original series anchor, photo links and per-instance ACL.
    if (event.occurrenceId && typeof event.occurrenceStart==="string") {
      const startMs=Date.parse(event.occurrenceStart);
      const endMs=event.occurrenceEnd ? Date.parse(event.occurrenceEnd) : startMs+(event.allDay?86400000:1);
      if (startMs<end.getTime() && endMs>start.getTime()) output.push(event);
      continue;
    }
    const base = new Date(event.startsAt);
    if (!Number.isFinite(base.getTime())) continue;
    const frequency = event.recurrence?.frequency ?? "none";
    const interval = Math.max(1, Number(event.recurrence?.interval) || 1);
    const until = event.recurrence?.until ?? null;
    if (until !== null && !isValidDateOnly(until)) continue;
    const exceptions = new Set(Array.isArray(event.exceptions) ? event.exceptions : []);
    const overrides = new Map((Array.isArray(event.overrides) ? event.overrides : [])
      .filter((item) => item && typeof item.occurrenceStart === "string" && item.override && typeof item.override === "object" && !Array.isArray(item.override))
      .map((item) => [item.occurrenceStart, item.override]));
    if (frequency === "none") {
      const eventEnd = event.endsAt
        ? new Date(event.endsAt)
        : event.allDay ? new Date(base.getTime() + 86400000) : base;
      if (base < end && eventEnd > start && !exceptions.has(base.toISOString())) output.push({
        ...event,
        startsAt: base.toISOString(),
        endsAt: event.endsAt ? eventEnd.toISOString() : null,
        occurrenceId: event.id,
        occurrenceStart: base.toISOString(),
        occurrenceEnd: event.endsAt ? eventEnd.toISOString() : null,
      });
      continue;
    }

    const timeZone = event.allDay ? "UTC" : isValidIanaTimeZone(event.timeZone) ? event.timeZone : "UTC";
    const baseParts = event.allDay ? {
      year: base.getUTCFullYear(), month: base.getUTCMonth() + 1, day: base.getUTCDate(), hour: 0, minute: 0, second: 0, millisecond: 0,
    } : zonedParts(base, timeZone);
    const rangeParts = event.allDay ? {
      year: start.getUTCFullYear(), month: start.getUTCMonth() + 1, day: start.getUTCDate(),
    } : zonedParts(start, timeZone);
    const diffDays = Math.max(0, Math.floor((Date.UTC(rangeParts.year, rangeParts.month - 1, rangeParts.day) - Date.UTC(baseParts.year, baseParts.month - 1, baseParts.day)) / 86400000) - 1);
    const monthDiff = (rangeParts.year - baseParts.year) * 12 + rangeParts.month - baseParts.month;
    const yearDiff = rangeParts.year - baseParts.year;
    let index = 0;
    if (frequency === "daily" || frequency === "custom") index = Math.max(0, Math.floor(diffDays / interval));
    if (frequency === "weekly") index = Math.max(0, Math.floor(diffDays / (7 * interval)));
    if (frequency === "monthly") index = Math.max(0, Math.floor(monthDiff / interval) - 1);
    if (frequency === "yearly") index = Math.max(0, Math.floor(yearDiff / interval) - 1);
    let count = 0;
    const emittedOverrides = new Set();
    for (let occurrenceIndex = index; occurrenceIndex < index + 500; occurrenceIndex += 1) {
      const occurrence = new Date(base);
      if (event.allDay && ["daily", "weekly", "custom"].includes(frequency)) {
        const days = frequency === "weekly" ? 7 * interval : interval;
        occurrence.setUTCDate(base.getUTCDate() + occurrenceIndex * days);
      } else if (event.allDay && frequency === "monthly") {
        const monthStart = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + occurrenceIndex * interval, 1));
        const lastDay = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0)).getUTCDate();
        monthStart.setUTCDate(Math.min(base.getUTCDate(), lastDay));
        occurrence.setTime(monthStart.getTime());
      } else if (event.allDay && frequency === "yearly") {
        occurrence.setTime(dateAtYear(dateKeyUtc(base), base.getUTCFullYear() + occurrenceIndex * interval).getTime());
      } else {
        const occurrenceIso = addRecurrenceInTimeZone(baseParts, occurrenceIndex, frequency, interval, timeZone);
        if (!occurrenceIso) continue;
        occurrence.setTime(new Date(occurrenceIso).getTime());
      }
      const occurrenceLocalDate = event.allDay ? dateKeyUtc(occurrence) : `${zonedParts(occurrence, timeZone).year}-${String(zonedParts(occurrence, timeZone).month).padStart(2, "0")}-${String(zonedParts(occurrence, timeZone).day).padStart(2, "0")}`;
      if (occurrence >= end || (until && occurrenceLocalDate > until)) break;
      if (occurrence >= start) {
        const duration = event.endsAt ? new Date(event.endsAt).getTime() - base.getTime() : 0;
        const seriesOccurrenceStart = occurrence.toISOString();
        if (!exceptions.has(seriesOccurrenceStart)) {
          const override = overrides.get(seriesOccurrenceStart);
          const overrideStart = typeof override?.startsAt === "string" && Number.isFinite(new Date(override.startsAt).getTime())
            ? new Date(override.startsAt).toISOString()
            : seriesOccurrenceStart;
          const defaultEnd = duration ? new Date(occurrence.getTime() + duration).toISOString() : null;
          if (override) emittedOverrides.add(seriesOccurrenceStart);
          const overrideEnd = Object.hasOwn(override ?? {}, "endsAt")
            ? (typeof override.endsAt === "string" && Number.isFinite(new Date(override.endsAt).getTime()) ? new Date(override.endsAt).toISOString() : null)
            : defaultEnd;
          const visibleStart = new Date(overrideStart);
          const visibleEnd = overrideEnd ? new Date(overrideEnd) : visibleStart;
          if (!override || (visibleStart < end && visibleEnd >= start)) output.push({
            ...event,
            ...(override ?? {}),
            recurrence: event.recurrence,
            exceptions: event.exceptions,
            overrides: event.overrides,
            occurrenceId: `${event.id}:${seriesOccurrenceStart}`,
            seriesOccurrenceStart,
            occurrenceStart: overrideStart,
            occurrenceEnd: overrideEnd,
            hasOccurrenceOverride: Boolean(override),
          });
        }
        count += 1;
      }
      if (count >= 500 || (maxPerSeries===1 && output.at(-1)?.id===event.id)) break;
    }
    for (const [seriesOccurrenceStart, override] of overrides) {
      if (exceptions.has(seriesOccurrenceStart) || emittedOverrides.has(seriesOccurrenceStart)) continue;
      const sourceStart = new Date(seriesOccurrenceStart);
      if (!Number.isFinite(sourceStart.getTime()) || sourceStart.toISOString() !== seriesOccurrenceStart) continue;
      const sourceOccurrence = expandCalendarEvents([{ ...event, exceptions: [], overrides: [] }], sourceStart, new Date(sourceStart.getTime() + 1))
        .find((candidate) => candidate.occurrenceStart === seriesOccurrenceStart);
      if (!sourceOccurrence) continue;
      const overrideStart = typeof override?.startsAt === "string" && Number.isFinite(new Date(override.startsAt).getTime())
        ? new Date(override.startsAt).toISOString()
        : seriesOccurrenceStart;
      const overrideEnd = typeof override?.endsAt === "string" && Number.isFinite(new Date(override.endsAt).getTime())
        ? new Date(override.endsAt).toISOString()
        : null;
      const visibleStart = new Date(overrideStart);
      const visibleEnd = overrideEnd ? new Date(overrideEnd) : visibleStart;
      if (visibleStart >= end || visibleEnd < start) continue;
      output.push({
        ...event,
        ...override,
        recurrence: event.recurrence,
        exceptions: event.exceptions,
        overrides: event.overrides,
        occurrenceId: `${event.id}:${seriesOccurrenceStart}`,
        seriesOccurrenceStart,
        occurrenceStart: overrideStart,
        occurrenceEnd: overrideEnd,
        hasOccurrenceOverride: true,
      });
    }
  }
  return output.sort((left, right) => left.occurrenceStart.localeCompare(right.occurrenceStart));
}
