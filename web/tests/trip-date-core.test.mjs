import test from "node:test";
import assert from "node:assert/strict";
import { daysUntilTrip, effectiveTripStatus, formatTripDate, formatTripRange, parseTripDate, tripDuration } from "../src/lib/trip-date-core.mjs";

test("date-only trip labels stay stable across timezones and year boundaries", () => {
  assert.equal(formatTripDate("2026-12-30"), "30 декабря 2026 г.");
  assert.equal(formatTripRange("2026-12-30", "2027-01-04"), "30 декабря 2026 г. — 4 января 2027 г.");
  assert.deepEqual(tripDuration("2026-12-30", "2027-01-04"), { days: 6, nights: 5 });
  assert.deepEqual(tripDuration("2028-02-28", "2028-03-01"), { days: 3, nights: 2 });
  assert.equal(parseTripDate("2027-02-29"), null);
  assert.equal(daysUntilTrip("2027-01-04", "2026-12-30"), 5);
});

test("planned trips in the past are presented as completed without changing stored status", () => {
  assert.equal(effectiveTripStatus({ status: "planned", endsOn: "2026-12-29" }, "2026-12-30"), "completed");
  assert.equal(effectiveTripStatus({ status: "archived", endsOn: "2026-12-29" }, "2026-12-30"), "archived");
  assert.equal(effectiveTripStatus({ status: "planned", endsOn: "2027-01-04" }, "2026-12-30"), "planned");
});
