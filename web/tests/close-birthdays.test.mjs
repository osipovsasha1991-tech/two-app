import test from "node:test";
import assert from "node:assert/strict";
import {
  RELATIONS, birthdayForYear, birthdayLabel, fromLegacyChild, normalizeBirthday,
  upcomingBirthdays,
} from "../src/lib/close-birthdays.mjs";

const today = "2026-12-17";
const draft = { id: "p1", name: " Мария ", relation: "mother", day: "03", month: "01" };
const person = (changes = {}) => normalizeBirthday({ ...draft, ...changes }, today);

test("all built-in relation types support a date without a birth year", () => {
  for (const relation of Object.keys(RELATIONS)) {
    const record = person({ relation, year: "" });
    assert.equal(record.relation, relation);
    assert.equal(record.year, null);
    assert.equal(record.name, "Мария");
    const [item] = upcomingBirthdays([record], today);
    assert.equal(item.age, null);
    assert.equal(item.date, "2027-01-03");
    assert.equal(item.daysUntil, 17);
  }
});

test("the side is relative to the viewer; creator and visibility are independent", () => {
  const record = person({ relativeOfId: "a", createdBy: "b", visibility: "private" });
  assert.equal(birthdayLabel(record, "a"), "Мама · С моей стороны");
  assert.equal(birthdayLabel(record, "b"), "Мама · Со стороны партнёра");
  assert.equal(birthdayLabel(person({ relativeOfId: "" }), "b"), "Мама · Общий круг");
  assert(!("visibility" in record));
  assert(!("createdBy" in record));
});

test("custom labels are optional and stale labels are removed on edit", () => {
  const original = Object.freeze(person({ relation: "other", customLabel: " Крёстная " }));
  assert.equal(birthdayLabel(original, "a"), "Крёстная · Общий круг");
  const changed = normalizeBirthday({ ...original, relation: "aunt", year: "1976" }, today);
  assert.equal(changed.customLabel, null);
  assert.equal(changed.id, original.id);
  assert.equal(changed.year, 1976);
  assert.equal(original.customLabel, "Крёстная");
  assert.equal(birthdayLabel(person({ relation: "other" }), "a"), "Другое · Общий круг");
});

test("legacy child keeps ID and date without mutating its original data", () => {
  const child = Object.freeze({
    id: "old", name: "Миша", birthDate: "2019-01-09", visibility: "private",
    reminder: true, relativeOfId: "a",
  });
  const projected = fromLegacyChild(child, today);
  assert.deepEqual(projected, {
    id: "old", name: "Миша", relation: "child", customLabel: null, relativeOfId: "a",
    day: 9, month: 1, year: 2019,
  });
  assert.equal(child.visibility, "private");
  assert.equal(child.reminder, true);
  assert.throws(() => fromLegacyChild({ ...child, relation: "friend_m" }, today), RangeError);
  assert.throws(() => fromLegacyChild({ ...child, birthDate: "2019-02-29" }, today), RangeError);
});

test("a legacy child's shadow is omitted by stable ID only", () => {
  const legacy = fromLegacyChild({ id: "old", name: "Алёна", birthDate: "2018-03-13" }, today);
  const corrected = normalizeBirthday({ ...legacy, day: 14 }, today);
  const sibling = normalizeBirthday({ ...corrected, id: "twin" }, today);
  const list = upcomingBirthdays([corrected, legacy, sibling], today);
  assert.deepEqual(list.map(({ date }) => date), ["2027-03-14", "2027-03-14"]);
  assert.deepEqual(list.map(({ person: p }) => p.id), ["old", "twin"]);
});

test("today, same month, New Year and a birthday already passed use the next occurrence", () => {
  const people = Object.freeze([
    person({ id: "past", day: 16, month: 12, year: 1976 }),
    person({ id: "nextYear", day: 1, month: 1 }),
    person({ id: "future", day: 31, month: 12, year: "2001" }),
    person({ id: "today", day: 17, month: 12, year: 2026 }),
  ]);
  const list = upcomingBirthdays(people, today);
  assert.deepEqual(list.map(({ date, daysUntil, age }) => [date, daysUntil, age]), [
    ["2026-12-17", 0, 0],
    ["2026-12-31", 14, 25],
    ["2027-01-01", 15, null],
    ["2027-12-16", 364, 51],
  ]);
  assert.equal(people[0].id, "past");
  assert.equal(birthdayForYear(people[2], 2000), null);
});

test("29 February respects the chosen policy and does not drift in later years", () => {
  const leap = Object.freeze(person({ day: 29, month: 2, year: 2000 }));
  assert.equal(birthdayForYear(leap, 2027).date, "2027-02-28");
  assert.equal(birthdayForYear(leap, 2027, "mar1").date, "2027-03-01");
  assert.equal(birthdayForYear(leap, 2027, "leapOnly"), null);
  assert.equal(birthdayForYear(leap, 2028, "mar1").date, "2028-02-29");
  assert.equal(birthdayForYear(leap, 2100, "leapOnly"), null);
  const [next] = upcomingBirthdays([leap], "2096-03-01", "leapOnly");
  assert.equal(next.date, "2104-02-29");
  assert.equal(next.age, 104);
  const [unknown] = upcomingBirthdays([person({ day: 29, month: 2 })], "2027-02-28");
  assert.equal(unknown.daysUntil, 0);
  assert.equal(unknown.age, null);
});

test("calendar differences stay integral around daylight saving transitions", () => {
  const list = upcomingBirthdays([person({ month: 3, day: 30 })], "2026-03-28");
  assert.equal(list[0].daysUntil, 2);
  assert.equal(upcomingBirthdays([person({ month: 10, day: 26 })], "2026-10-24")[0].daysUntil, 2);
});

test("reject malformed fields, impossible dates, future birth dates and unknown policies", () => {
  for (const invalid of [
    { name: "  " }, { id: "" }, { relativeOfId: 123 },
    { day: 31, month: 4 }, { day: 29, month: 2, year: 1900 }, { year: 0 },
    { day: 18, month: 12, year: 2026 }, { year: 2027 }, { month: 13 }, { day: 0 },
    { month: null }, { day: true }, { year: "2e3" }, { year: "-1" }, { day: 1.5 },
    { relation: "__proto__" }, { relation: "toString" }, { relation: "unknown" },
    { relation: "other", customLabel: 42 },
  ]) {
    assert.throws(() => person(invalid), RangeError);
  }
  for (const badToday of ["2026-02-29", "2026-12-17T00:00:00Z", "0000-11-01", "2026-1-2"]) {
    assert.throws(() => normalizeBirthday(draft, badToday), RangeError);
  }
  assert.throws(() => upcomingBirthdays([], today, "unknown"), RangeError);
});
