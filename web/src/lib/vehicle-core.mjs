import { formatCurrencyAmount } from "./finance-core.mjs";
import { CALENDAR_MAX_YEAR, CALENDAR_MIN_YEAR, isValidDateOnly } from "./calendar-core.mjs";

// Used by both request and worker transactions under the viewer's RLS context.
// Expose neither the owner's user ID nor the couple ID in API responses.
export const vehicleFields = `id, make, model, nickname, osago_days AS "osagoDays", kasko_days AS "kaskoDays", service_days AS "serviceDays", osago, kasko, service, revision,
  CASE WHEN couple_id IS NULL THEN 'personal' ELSE 'couple' END AS scope,
  owner_user_id::text=current_setting('app.user_id',true) AS "isOwner"`;
export const vehicleSelect = `SELECT ${vehicleFields} FROM vehicles`;

const requiredName = (value, label) => {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 60 || /\p{Cc}/u.test(value))
    throw new RangeError(`Укажите ${label} автомобиля, до 60 символов.`);
  return value.trim().replace(/\s+/gu, " ");
};

function checkDate(value, label) {
  if (!isValidDateOnly(value) || +value.slice(0, 4) < CALENDAR_MIN_YEAR || +value.slice(0, 4) > CALENDAR_MAX_YEAR)
    throw new RangeError(`Проверьте ${label}.`);
  return value;
}

function checkCost(value) {
  if (value == null) return null;
  if (!Number.isFinite(value) || value < 0 || value > 999999999.99 || Math.round(value * 100) / 100 !== value)
    throw new RangeError("Введите стоимость в рублях от 0 до 999 999 999,99 с точностью до копейки.");
  return value;
}

function policy(input, label) {
  if (input === null) return null;
  const startDate = checkDate(input?.startDate, `дату начала ${label}`);
  const endDate = checkDate(input?.endDate, `дату окончания ${label}`);
  if (endDate < startDate) throw new RangeError(`Дата окончания ${label} раньше даты начала.`);
  return { startDate, endDate, cost: checkCost(input.cost) };
}

// PATCH replaces a complete draft. Missing sections must not silently clear stored policies.
export function normalizeVehicle(input) {
  const make = requiredName(input?.make, "марку");
  const model = requiredName(input.model, "модель");
  if (input.scope !== "personal" && input.scope !== "couple") throw new RangeError("Выберите, кому виден автомобиль.");
  const extras = {};
  if (input.nickname != null && input.nickname !== "") extras.nickname = requiredName(input.nickname, "название");
  for (const kind of ["osago", "kasko", "service"]) {
    const field = kind + "Days";
    const days = input[field];
    if (days == null || !input[kind]) continue;
    if (!Number.isInteger(days) || days < 0 || days > 30) throw new RangeError("Выберите от 0 до 30 дней.");
    extras[field] = days;
  }
  return {
    make, model, scope: input.scope, ...extras,
    osago: policy(input.osago, "ОСАГО"),
    kasko: policy(input.kasko, "КАСКО"),
    service: input.service === null ? null : {
      date: checkDate(input.service?.date, "дату ТО"), cost: checkCost(input.service.cost),
    },
  };
}

const labels = { osago: "Окончание ОСАГО", kasko: "Окончание КАСКО", service: "Техобслуживание" };
const shortDate = date => date.split("-").reverse().join(".");

// A deadline is a date on the calendar, not a local midnight instant. Derive
// it directly from the car so moving or removing a policy cannot orphan events.
export function buildVehicleEvents(rows, rangeStart, rangeEnd) {
  const from = new Date(rangeStart).getTime(), to = new Date(rangeEnd).getTime();
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return [];
  const events = [];
  for (const car of rows) {
    for (const [kind, label] of Object.entries(labels)) {
      const item = car[kind];
      const date = kind === "service" ? item?.date : item?.endDate;
      if (!isValidDateOnly(date)) continue;
      const startsAt = date + "T00:00:00.000Z";
      const start = Date.parse(startsAt);
      const reminderDays = car[kind + "Days"];
      if (start - (reminderDays ?? 0) * 86400000 >= to || start + 86400000 <= from) continue;
      const details = [];
      if (kind !== "service" && isValidDateOnly(item.startDate))
        details.push(`Срок полиса с ${shortDate(item.startDate)} по ${shortDate(date)}`);
      if (Number.isFinite(item.cost)) details.push(`Ориентировочная стоимость · ${formatCurrencyAmount(item.cost, "RUB")}`);
      const scope = car.scope === "couple" ? "couple" : "personal";
      const event = {
        id: `auto-vehicle-${car.id}-${kind}-${date}`, category: "vehicle", vehicleId: car.id,
        title: `${label} · ${car.nickname || car.make + " " + car.model}`, description: details.join("\n"),
        startsAt, endsAt: null, allDay: true, location: null, url: null,
        recurrence: { frequency: "none", interval: 1, until: null }, reminders: [],
        visibility: scope === "personal" ? "private" : "partner",
        canEdit: false, exceptions: [], scope, automatic: true,
        reminderDays,
      };
      if (start < to) events.push(event);
      if (reminderDays > 0) {
        const earlier = start - reminderDays * 86400000;
        if (earlier + 86400000 > from) events.push({
          ...event, id: "advance-" + event.id, startsAt: new Date(earlier).toISOString(),
          title: "Напоминание · " + event.title, description: "Дата события · " + shortDate(date) + "\n" + event.description,
          advance: true,
        });
      }
    }
  }
  return events;
}
