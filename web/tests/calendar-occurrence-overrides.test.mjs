import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const route = await readFile(new URL("../src/app/api/calendar/events/route.ts", import.meta.url), "utf8");
const ui = await readFile(new URL("../src/app/space/calendar-view.tsx", import.meta.url), "utf8");

test("calendar API includes moved overrides even when the base series starts after the requested window", () => {
  const query = route.match(/const result = await db\.query\(`([\s\S]*?)`, \[from, to\]\);/)?.[1];
  assert.ok(query, "calendar read query should exist");
  assert.match(query, /WHERE \(\s*\(event\.starts_at < \$2::timestamptz AND \(/u);
  assert.match(query, /OR EXISTS \([\s\S]*?override_row\.override IS NOT NULL[\s\S]*?override_row\.override->>'startsAt'/u);
});

test("single recurrence edit validates and persists only an authorized exact occurrence", () => {
  assert.match(route, /if \(input\.editScope === "one"\)/u);
  assert.match(route, /FOR UPDATE/u);
  assert.match(route, /isSeriesOccurrence\(seriesEvent, splitAt\)/u);
  assert.match(route, /if \(prior\.rowCount && !prior\.rows\[0\]\.override\)/u);
  assert.match(route, /INSERT INTO calendar_event_exceptions \(event_id, occurrence_start, created_by, override\)/u);
  assert.match(route, /SET created_by=EXCLUDED\.created_by, override=EXCLUDED\.override, created_at=NOW\(\)/u);
  assert.match(route, /try \{ await client\.query\("ROLLBACK"\); \} catch \{ destroy = true; \}/u);
  assert.match(route, /SET created_by=EXCLUDED\.created_by, override=NULL, created_at=NOW\(\)/u);
});

test("calendar UI exposes per-occurrence, following-occurrence, and series edit scopes", () => {
  assert.match(ui, /useState<"one" \| "series" \| "future">/u);
  assert.match(ui, /value="one">Только выбранное повторение/u);
  assert.match(ui, /value="future">Выбранное и последующие/u);
  assert.match(ui, /value="series">Всю серию/u);
  assert.match(ui, /event\.seriesOccurrenceStart \?\? event\.occurrenceStart/u);
  assert.match(ui, /event\.hasOccurrenceOverride \? "one" : "series"/u);
});
