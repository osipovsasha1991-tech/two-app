// Project only records the viewer may see. The caller owns membership checks,
// storage, the existing visibility rules and the choice of local calendar date.
export const RELATIONS = Object.freeze({
  child: "Ребёнок",
  mother: "Мама",
  father: "Папа",
  brother: "Брат",
  sister: "Сестра",
  grandmother: "Бабушка",
  grandfather: "Дедушка",
  aunt: "Тётя",
  uncle: "Дядя",
  cousin: "Двоюродный брат или сестра",
  nephew: "Племянник",
  niece: "Племянница",
  friend_m: "Друг",
  friend_f: "Подруга",
  other: "Другое",
});

function identifier(value) {
  if (typeof value !== "string" || !value || value !== value.trim()) {
    throw new RangeError("Некорректный идентификатор.");
  }
  return value;
}

function integer(value, max, error) {
  const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) throw new RangeError(error);
  return parsed;
}

function leapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function parts(input) {
  const year = input.year == null || input.year === ""
    ? null
    : integer(input.year, 9999, "Проверьте год рождения.");
  const month = integer(input.month, 12, "Укажите месяц рождения.");
  const february = year === null || leapYear(year) ? 29 : 28;
  const maxDay = [31, february, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  const day = integer(input.day, maxDay, "Проверьте день рождения для выбранного месяца.");
  return { day, month, year };
}

function parseDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new RangeError("Укажите дату в формате ГГГГ-ММ-ДД.");
  }
  const [year, month, day] = value.split("-");
  return parts({ year, month, day });
}

function iso(year, month, day) {
  return [String(year).padStart(4, "0"), String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
}

function requireRelation(value) {
  if (typeof value !== "string" || !Object.hasOwn(RELATIONS, value)) {
    throw new RangeError("Выберите, кем приходится этот человек.");
  }
  return value;
}

// Use this as a projection for add/edit. Never replace a stored row with it:
// existing visibility, reminders and unrelated metadata belong to the caller.
export function normalizeBirthday(input, todayISO) {
  parseDate(todayISO);
  if (typeof input?.name !== "string" || !input.name.trim()) throw new RangeError("Укажите имя.");
  if (input.name.trim().length > 80) throw new RangeError("Имя должно содержать до 80 символов.");
  const relation = requireRelation(input.relation);
  const { day, month, year } = parts(input);
  if (year !== null && iso(year, month, day) > todayISO) {
    throw new RangeError("Дата рождения не может быть в будущем.");
  }
  if (relation === "other" && input.customLabel != null && typeof input.customLabel !== "string") {
    throw new RangeError("Проверьте подпись.");
  }
  if (relation === "other" && input.customLabel?.trim().length > 60) throw new RangeError("Укажите подпись до 60 символов.");
  return {
    id: identifier(input.id),
    name: input.name.trim(),
    relation,
    customLabel: relation === "other" ? input.customLabel?.trim() || null : null,
    relativeOfId: input.relativeOfId == null || input.relativeOfId === "" ? null : identifier(input.relativeOfId),
    day, month, year,
  };
}

// Call only on the subset explicitly identified as children by the existing model.
export function fromLegacyChild(child, todayISO) {
  if (!child || (child.relation != null && child.relation !== "child")) {
    throw new RangeError("Ожидалась запись ребёнка.");
  }
  return normalizeBirthday({
    id: child.id, name: child.name, relativeOfId: child.relativeOfId,
    relation: "child", ...parseDate(child.birthDate),
  }, todayISO);
}

export function birthdayLabel(person, viewerId) {
  identifier(viewerId);
  const role = RELATIONS[requireRelation(person.relation)];
  const label = person.relation === "other" && person.customLabel ? person.customLabel : role;
  const side = person.relativeOfId === null
    ? "Общий круг"
    : person.relativeOfId === viewerId ? "С моей стороны" : "Со стороны партнёра";
  return `${label} · ${side}`;
}

function requirePolicy(policy) {
  if (!["feb28", "mar1", "leapOnly"].includes(policy)) {
    throw new RangeError("Неизвестное правило для 29 февраля.");
  }
}

export function birthdayForYear(person, year, leapPolicy = "feb28") {
  requirePolicy(leapPolicy);
  const target = integer(year, 9999, "Проверьте год календаря.");
  let { day, month, year: birthYear } = parts(person);
  if (birthYear !== null && target < birthYear) return null;
  if (month === 2 && day === 29 && !leapYear(target)) {
    if (leapPolicy === "leapOnly") return null;
    [month, day] = leapPolicy === "mar1" ? [3, 1] : [2, 28];
  }
  return {
    person,
    date: iso(target, month, day),
    age: birthYear === null ? null : target - birthYear,
  };
}

// Date-only differences must not depend on device time zone or DST transitions.
function dayIndex(dateISO) {
  const [year, month, day] = dateISO.split("-").map(Number);
  return new Date(0).setUTCFullYear(year, month - 1, day) / 86400000;
}

// Supply canonical records before matching legacy projections. The same stable
// id appears only once. People with identical names or dates remain distinct.
export function upcomingBirthdays(people, todayISO, leapPolicy = "feb28") {
  requirePolicy(leapPolicy);
  const today = parseDate(todayISO);
  const now = dayIndex(todayISO);
  const seen = new Set();
  const result = [];
  for (const person of people) {
    const id = identifier(person.id);
    if (seen.has(id)) continue;
    seen.add(id);
    let year = today.year;
    let next = birthdayForYear(person, year, leapPolicy);
    while (!next || next.date < todayISO) {
      year += 1;
      next = birthdayForYear(person, year, leapPolicy);
    }
    result.push({ ...next, daysUntil: dayIndex(next.date) - now });
  }
  return result.sort((a, b) => a.daysUntil - b.daysUntil || a.person.name.localeCompare(b.person.name, "ru"));
}

// Expand only short form input, never a stored date or an API year.
export function fullBirthdayYear(year, month, day, todayISO) {
  if (!/^\d{2}$/.test(year)) return year;
  const current = Number(todayISO.slice(0,4));
  const candidate = Math.floor(current / 100) * 100 + Number(year);
  return String(iso(candidate, month, day) > todayISO ? candidate - 100 : candidate);
}
