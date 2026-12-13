const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

export function isValidTimeZone(value) {
  if (typeof value !== "string" || value.length > 100 || !/^[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/u.test(value) || value.includes("..")) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }).format(0); return true; } catch { return false; }
}

function localParts(epoch, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(epoch);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    hour: Number(values.hour), minute: Number(values.minute), second: Number(values.second),
  };
}

function dateNumber(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const epoch = Date.UTC(year, month - 1, day);
  const date = new Date(epoch);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? epoch : null;
}

/** Convert a local wall clock to an instant; a DST gap resolves to the first later valid minute. */
export function localDateTimeToInstant(date, time, timeZone) {
  const day = dateNumber(date);
  if (day === null || typeof time !== "string" || !TIME_PATTERN.test(time) || !isValidTimeZone(timeZone)) return null;
  const [hour, minute] = time.split(":").map(Number);
  const targetWall = day + hour * 3600000 + minute * 60000;
  let guess = targetWall;
  for (let i = 0; i < 6; i += 1) {
    const parts = localParts(guess, timeZone);
    const representedWall = dateNumber(parts.date) + parts.hour * 3600000 + parts.minute * 60000 + parts.second * 1000;
    const delta = targetWall - representedWall;
    if (delta === 0) return new Date(guess);
    guess += delta;
  }
  const candidates = [];
  for (let offset = -180; offset <= 180; offset += 1) {
    const instant = guess + offset * 60000;
    const parts = localParts(instant, timeZone);
    const representedWall = dateNumber(parts.date) + parts.hour * 3600000 + parts.minute * 60000 + parts.second * 1000;
    if (representedWall >= targetWall) candidates.push({ instant, difference: representedWall - targetWall });
  }
  candidates.sort((a, b) => a.difference - b.difference || a.instant - b.instant);
  return candidates[0] ? new Date(candidates[0].instant) : null;
}

function validQuietHours(settings) {
  const start = settings?.quietHoursStart;
  const end = settings?.quietHoursEnd;
  const zone = settings?.timeZone;
  if (!isValidTimeZone(zone)) return null;
  if (start == null && end == null) return { zone, start: null, end: null };
  if (typeof start !== "string" || typeof end !== "string" || !TIME_PATTERN.test(start) || !TIME_PATTERN.test(end) || start === end) return null;
  return { zone, start, end };
}

/** Move a scheduled notification out of the user's quiet window in their IANA time zone. */
export function deferDuringQuietHours(instantValue, settings) {
  const instant = new Date(instantValue);
  const quiet = validQuietHours(settings);
  if (!Number.isFinite(instant.getTime()) || !quiet) return null;
  if (!quiet.start) return instant;
  const parts = localParts(instant, quiet.zone);
  const wallTime = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
  const crossesMidnight = quiet.start > quiet.end;
  const isQuiet = crossesMidnight
    ? wallTime >= quiet.start || wallTime < quiet.end
    : wallTime >= quiet.start && wallTime < quiet.end;
  if (!isQuiet) return instant;

  let endDate = parts.date;
  if (crossesMidnight && wallTime >= quiet.start) {
    const day = dateNumber(parts.date);
    endDate = new Date(day + 86400000).toISOString().slice(0, 10);
  }
  return localDateTimeToInstant(endDate, quiet.end, quiet.zone);
}

export function normalizeTimeZone(value, fallback = "UTC") {
  return isValidTimeZone(value) ? value : fallback;
}

/** Return the user's current calendar date without converting it through UTC. */
export function dateInTimeZone(value, timeZone) {
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) return null;
  return localParts(instant, normalizeTimeZone(timeZone)).date;
}
