import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const route = await readFile(new URL("../src/app/api/calendar/events/route.ts", import.meta.url), "utf8");
const calendar = await readFile(new URL("../src/app/space/calendar-view.tsx", import.meta.url), "utf8");
const space = await readFile(new URL("../src/app/space/page.tsx", import.meta.url), "utf8");

test("calendar only exposes the latest photo attached to the same shared couple event", () => {
  assert.match(route, /link\.calendar_event_id=event\.id AND link\.couple_id=event\.couple_id/u);
  assert.match(route, /event\.couple_id IS NOT NULL/u);
  assert.match(route, /ORDER BY photo\.created_at DESC,photo\.id DESC/u);
  assert.match(route, /const relevant = links\.filter\(\(link\) => link\.occurrenceStart === null \|\| link\.occurrenceStart === seriesStart\)/u);
  assert.match(route, /linkedPhotoId: relevant\[0\]\?\.photoId/u);
  assert.match(route, /linkedPhotoCount: new Set\(relevant\.map\(\(link\) => link\.photoId\)\.filter\(Boolean\)\)\.size/u);
});

test("calendar photo links open the exact image through the private memories viewer", () => {
  assert.match(calendar, /event\.linkedPhotoId && <button/u);
  assert.match(calendar, /detail: \{ tab: "memories", photoId: event\.linkedPhotoId \}/u);
  assert.match(calendar, /Фото события · \{event\.linkedPhotoCount \|\| 1\}/u);
  assert.match(space, /const photoId = typeof data\.photoId === "string"[\s\S]*setFocusPhotoId\(tab === "memories" \? photoId : null\)/u);
});
