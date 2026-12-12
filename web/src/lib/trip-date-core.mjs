const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/u;

export function parseTripDate(value) {
  if (typeof value !== "string") return null;
  const match = DATE_ONLY.exec(value);
  if (!match) return null;
  const [, yearText, monthText, dayText] = match;
  const date = new Date(Date.UTC(Number(yearText), Number(monthText) - 1, Number(dayText)));
  return date.toISOString().slice(0, 10) === value ? date : null;
}

const formatter = (options) => new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC", ...options });

export function formatTripDate(value, style = "long") {
  const date = parseTripDate(value);
  if (!date) return "Дата не указана";
  return formatter(style === "short"
    ? { day: "numeric", month: "short" }
    : { day: "numeric", month: "long", year: "numeric" }).format(date);
}

export function formatTripRange(startsOn, endsOn) {
  const start = parseTripDate(startsOn);
  const end = parseTripDate(endsOn);
  if (!start || !end || end < start) return "Даты не указаны";
  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  const sameMonth = sameYear && start.getUTCMonth() === end.getUTCMonth();
  if (sameMonth) {
    return `${formatter({ day: "numeric" }).format(start)}–${formatter({ day: "numeric", month: "long", year: "numeric" }).format(end)}`;
  }
  if (sameYear) {
    return `${formatter({ day: "numeric", month: "short" }).format(start)} — ${formatter({ day: "numeric", month: "long", year: "numeric" }).format(end)}`;
  }
  return `${formatTripDate(startsOn)} — ${formatTripDate(endsOn)}`;
}

export function tripDuration(startsOn, endsOn) {
  const start = parseTripDate(startsOn);
  const end = parseTripDate(endsOn);
  if (!start || !end || end < start) return null;
  const nights = Math.round((end.getTime() - start.getTime()) / 86400000);
  return { days: nights + 1, nights };
}

export function daysUntilTrip(startsOn, today) {
  const start = parseTripDate(startsOn);
  const now = parseTripDate(today);
  if (!start || !now) return null;
  return Math.round((start.getTime() - now.getTime()) / 86400000);
}

export function effectiveTripStatus(trip, today) {
  if (trip?.status === "archived") return "archived";
  if (trip?.status === "completed") return "completed";
  const remaining = daysUntilTrip(trip?.endsOn, today);
  return remaining !== null && remaining < 0 ? "completed" : "planned";
}
