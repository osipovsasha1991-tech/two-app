import { test } from "node:test";
import assert from "node:assert/strict";
import { buildVehicleEvents, normalizeVehicle } from "../src/lib/vehicle-core.mjs";
import { calendarCategoryLabel, expandCalendarEvents } from "../src/lib/calendar-core.mjs";

const emptyCar = { make: "ГАЗ", model: "Волга", scope: "personal", osago: null, kasko: null, service: null };
const policy = { startDate: "2027-03-01", endDate: "2028-02-29", cost: 8500.55 };
const car = { ...emptyCar, id: "c2d67c31-060b-4cc7-8448-fee039c0333e", osago: policy, kasko: { ...policy, cost: null }, service: { date: "2028-03-01", cost: 0 } };

test("vehicle draft is independent of unrelated IDs and accepts a car before its first policy", () => {
  assert.deepEqual(normalizeVehicle({ ...emptyCar, make: " ГАЗ  ", owner_user_id: "ignored", id: "ignored" }), emptyCar);
  assert.deepEqual(buildVehicleEvents([emptyCar], "2026-01-01", "2029-01-01"), []);
  assert.equal(normalizeVehicle(car).service.cost, 0);
  assert.equal(normalizeVehicle(car).kasko.cost, null);
  assert.equal(normalizeVehicle(car).osago.cost, 8500.55);
});

test("incomplete edits, bad dates, reversed terms, invalid costs and visibility are rejected", () => {
  for (const patch of [
    { model: " " }, { make: "a".repeat(61) }, { scope: "public" }, { service: undefined },
    { kasko: {} }, { osago: { ...policy, endDate: "2027-02-29" } },
    { kasko: { ...policy, startDate: "2028-03-01" } }, { service: { date: "2101-01-02" } },
    { service: { date: "2029-02-29" } }, { osago: { ...policy, startDate: "2026-10-10T00:00Z" } },
    ...[-1, 0.001, "123", 1e9, NaN, Infinity].map(cost => ({ service: { date: "2029-01-01", cost } })),
  ]) assert.throws(() => normalizeVehicle({ ...car, ...patch }), RangeError);
});

test("calendar projects expirations only, as separate full days with cost and no editable copies", () => {
  const events = buildVehicleEvents([car], "2027-01-01", "2028-03-01");
  assert.equal(events.length, 2);
  assert.notEqual(events[0].id, events[1].id);
  for (const event of events) {
    assert.equal(calendarCategoryLabel(event.category), "Автомобиль");
    assert.equal(event.startsAt, "2028-02-29T00:00:00.000Z");
    assert.equal(event.allDay, true);
    assert.equal(event.automatic, true);
    assert.equal(event.canEdit, false);
    assert.equal(event.visibility, "private");
  }
  assert.match(events[0].description, /8\s?500,55\s*₽/u);
  assert.doesNotMatch(events[1].description, /₽/u);
  assert.equal(expandCalendarEvents(events, "2028-02-29T23:59:59Z", "2028-03-01").length, 2);
  const [service] = buildVehicleEvents([{...car, scope:"couple"}], "2028-03-01", "2028-03-02");
  assert.equal(service.visibility, "partner");
  assert.match(service.description, /0\s*₽/u);
  assert.equal(buildVehicleEvents([{ ...car, osago: null, kasko: null }], "2027-01-01","2028-03-01").length, 0);
});

test("renewing a policy replaces only its occurrence, including on the turn of the year", () => {
  const get = row => buildVehicleEvents([row], "2027-12-01", "2029-01-02");
  const original = get(car);
  const renewed = get({ ...car, osago: { startDate: "2028-03-01", endDate: "2029-01-01", cost: 8100 } });
  assert.equal(renewed.length, 3);
  assert.deepEqual(renewed.slice(1), original.slice(1));
  assert.notEqual(renewed[0].id, original[0].id);
  assert.equal(renewed[0].startsAt, "2029-01-01T00:00:00.000Z");
});
