/** Run independent home sections concurrently without turning one failure into a fake empty result. */
/** @param {Record<string, () => Promise<unknown>>} sections @param {(name: string, error: unknown) => void} onError */
export async function collectHomeSections(sections, onError = () => {}) {
  const entries = Object.entries(sections);
  const settled = await Promise.all(entries.map(async ([name, load]) => {
    try { return [name, { ok: true, value: await load() }]; }
    catch (error) {
      try { onError(name, error); } catch { /* Logging must not alter response behavior. */ }
      return [name, { ok: false }];
    }
  }));
  const data = {};
  const errors = [];
  for (const [name, result] of settled) {
    if (result.ok) data[name] = result.value;
    else errors.push(name);
  }
  return { data, errors };
}

export const homeEventLimit = 3;

// All-day dates are calendar labels. Timed events are instants, independent of the browser's zone.
/** @param {{ startsAt: string, endsAt?: string | null, allDay: boolean }} event */
export function currentHomeEvent(event, now, today) {
  const { startsAt, endsAt, allDay } = event;
  if (allDay) {
    if (startsAt.slice(0, 10) >= today) return true;
    return Boolean(endsAt && Date.parse(endsAt) > Date.parse(today + "T00:00:00Z"));
  }
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  return end > start ? end > now : start >= now;
}

/** Match the generated day milestone by its source, count and local date, never by title. */
export function selectHomeEvents(events, counter, todayDate) {
  const duplicateId = counter?.daysFromRelationshipStart && counter.sourceId
    ? `auto-date-${counter.sourceId}-days-${counter.daysTogether}-${todayDate}`
    : null;
  return events.filter(event => event.id !== duplicateId).slice(0, homeEventLimit);
}

function parseDateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return { year, month, day, date };
}

function addMonthsClamped(parts, months) {
  const monthIndex = parts.month - 1 + months;
  const year = parts.year + Math.floor(monthIndex / 12);
  const month = ((monthIndex % 12) + 12) % 12 + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(parts.day, lastDay);
  return { year, month, day, date: new Date(Date.UTC(year, month - 1, day)) };
}

/** Calendar duration between date-only values. Leap-day anniversaries clamp to February 28. */
export function relationshipDuration(startDate, todayDate) {
  const start = parseDateOnly(startDate);
  const today = parseDateOnly(todayDate);
  if (!start || !today || today.date < start.date) return null;

  let years = today.year - start.year;
  let anchor = addMonthsClamped(start, years * 12);
  if (anchor.date > today.date) {
    years -= 1;
    anchor = addMonthsClamped(start, years * 12);
  }
  let months = (today.year - anchor.year) * 12 + today.month - anchor.month;
  let monthAnchor = addMonthsClamped(anchor, months);
  if (monthAnchor.date > today.date) {
    months -= 1;
    monthAnchor = addMonthsClamped(anchor, months);
  }
  const days = Math.floor((today.date.getTime() - monthAnchor.date.getTime()) / 86400000);
  return { years, months, days };
}

const plural = (number, forms) => {
  const lastTwo = number % 100;
  const last = number % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return forms[2];
  if (last === 1) return forms[0];
  if (last >= 2 && last <= 4) return forms[1];
  return forms[2];
};

export function russianEntryNoun(count) {
  return plural(count, ["запись", "записи", "записей"]);
}

export function russianDuration(duration) {
  if (!duration) return "";
  const units = [
    [duration.years, ["год", "года", "лет"]],
    [duration.months, ["месяц", "месяца", "месяцев"]],
    [duration.days, ["день", "дня", "дней"]],
  ];
  const parts = units.filter(([value]) => value > 0).map(([value, forms]) => `${value} ${plural(value, forms)}`);
  return parts.join(" ") || "меньше дня";
}

export function russianDayCount(value) {
  if (!Number.isSafeInteger(value) || value < 0) return "—";
  return `${value} ${russianDayNoun(value)}`;
}

export function russianDayNoun(value) {
  const lastTwo = value % 100;
  const last = value % 10;
  const noun = lastTwo >= 11 && lastTwo <= 14 ? "дней" : last === 1 ? "день" : last >= 2 && last <= 4 ? "дня" : "дней";
  return noun;
}
