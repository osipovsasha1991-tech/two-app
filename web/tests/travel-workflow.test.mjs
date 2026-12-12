import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { getCalendarEventDayRange } from "../src/lib/calendar-core.mjs";
import { normalizeCollectionDetails } from "../src/lib/collection-core.mjs";
import { formatTripRange, tripDuration } from "../src/lib/trip-date-core.mjs";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const [migration,schema,tripRoute,itemRoute,calendarRoute,homeRoute,calendarUi,travelUi,bookingUpload,attachmentRoute,storage,schemaCheck,attachmentUi] = await Promise.all([
  read("../database/migrations/2026121201_trip_booking_attachments.sql"),
  read("../database/schema.sql"),
  read("../src/app/api/couples/trips/route.ts"),
  read("../src/app/api/couples/trips/items/route.ts"),
  read("../src/app/api/calendar/events/route.ts"),
  read("../src/app/api/home/summary/route.ts"),
  read("../src/app/space/calendar-view.tsx"),
  read("../src/app/space/trips-workspace.tsx"),
  read("../src/app/api/couples/trips/bookings/[bookingId]/attachments/route.ts"),
  read("../src/app/api/couples/trips/attachments/[attachmentId]/route.ts"),
  read("../src/lib/object-storage.ts"),
  read("../scripts/check-schema.mjs"),
  read("../src/app/space/trip-booking-attachments.tsx"),
]);

function normalizedSql(value) {
  return value.replace(/\r\n/gu, "\n").replace(/\n{2,}/gu, "\n").trim();
}

test("2026121201 additive baseline block matches its migration", () => {
  const marker = "-- 2026121201_trip_booking_attachments.sql — cumulative schema reference.";
  const start = schema.lastIndexOf(marker);
  const nextMarker = schema.indexOf("-- 2026121202_outbox_conflict_visibility.sql — cumulative schema reference.", start);
  assert.notEqual(start, -1);
  assert.notEqual(nextMarker, -1);
  assert.equal(normalizedSql(schema.slice(start + marker.length, nextMarker)), normalizedSql(migration));
  assert.match(migration, /ADD COLUMN IF NOT EXISTS departure/u);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS arrival/u);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS status/u);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS trip_booking_attachments/u);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY[\s\S]*FORCE ROW LEVEL SECURITY/u);
  assert.match(migration, /FOREIGN KEY \(couple_id, booking_id\)[\s\S]*REFERENCES trip_bookings\(couple_id, id\)/u);
  assert.match(migration, /two_trip_booking_attachment_deletion[\s\S]*BEFORE DELETE/u);
  assert.match(migration, /INSERT INTO object_storage_deletions\(object_key\)[\s\S]*OLD\.object_key/u);
  assert.doesNotMatch(migration, /\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|DELETE\s+FROM)\b/iu);
  assert.match(schemaCheck, /booking attachment deletion trigger queues private object cleanup/u);
});

test("New Year trip dates retain all six calendar days without timezone drift", () => {
  assert.equal(formatTripRange("2026-12-30", "2027-01-04"), "30 декабря 2026 г. — 4 января 2027 г.");
  assert.deepEqual(tripDuration("2026-12-30", "2027-01-04"), { days: 6, nights: 5 });
  assert.deepEqual(getCalendarEventDayRange({
    allDay: true,
    occurrenceStart: "2026-12-30T00:00:00.000Z",
    occurrenceEnd: "2027-01-05T00:00:00.000Z",
  }), { startDate: "2026-12-30", endDate: "2027-01-04" });
  assert.deepEqual(getCalendarEventDayRange({
    allDay: true,
    occurrenceStart: "2028-02-28T00:00:00.000Z",
    occurrenceEnd: "2028-03-02T00:00:00.000Z",
  }), { startDate: "2028-02-28", endDate: "2028-03-01" });
});

test("trip calendar sync is pair-scoped, idempotent and opens the related trip", () => {
  assert.match(tripRoute, /INSERT INTO calendar_events[\s\S]*\$5::date \+ 1[\s\S]*trip_id/u);
  assert.match(tripRoute, /ON CONFLICT \(couple_id, trip_id\)[\s\S]*DO UPDATE SET/u);
  assert.match(tripRoute, /WHERE t\.couple_id=\$1/u);
  assert.match(calendarRoute, /event\.trip_id/u);
  assert.match(homeRoute, /tripId: row\.trip_id/u);
  assert.match(calendarUi, /event\.tripId[\s\S]*Открыть путешествие/u);
  assert.match(travelUi, /window\.history\.pushState/u);
  assert.doesNotMatch(travelUi, /const \[selectedId, setSelectedId\] = useState\(trips\[0\]/u);
});

test("trip delete removes only generated calendar items and preserves shared ledgers and memories", () => {
  assert.match(tripRoute, /export async function DELETE/u);
  assert.match(tripRoute, /category='trip-itinerary' AND id=ANY\(\$2::uuid\[\]\)/u);
  assert.match(tripRoute, /category='trip'[\s\S]*DELETE FROM couple_trips/u);
  assert.match(tripRoute, /source_entry_id[\s\S]*collection_category='travel'/u);
  assert.match(travelUi, /альбом, фотографии, задачи и финансовые записи сохранятся/u);
  assert.doesNotMatch(tripRoute, /DELETE FROM couple_photos|DELETE FROM couple_finance_expenses|DELETE FROM couple_finance_budgets/iu);
});

test("trip tasks can be created, linked once, unlinked only from their trip, and use existing reminders", () => {
  assert.match(itemRoute, /input\.mode === "create"[\s\S]*INSERT INTO couple_entries/u);
  assert.match(itemRoute, /trip_id IS NULL OR trip_id=\$3/u);
  assert.match(itemRoute, /trip_id=\$3 AND kind='collection' AND collection_category='task'/u);
  assert.match(itemRoute, /FOR UPDATE/u);
  assert.match(travelUi, /mode: "create"/u);
  assert.match(travelUi, /Привязать/u);
  assert.match(travelUi, /Отвязать/u);
  assert.match(travelUi, /task\.dueDate \? `Срок · \$\{formatTripDate/u);
  assert.match(itemRoute, /details->>'dueDate'/u);
  assert.match(itemRoute, /reminderDaysBefore/u);
  assert.match(tripRoute, /COALESCE\(details->>'reminderDaysBefore','0'\)/u);
  assert.match(travelUi, /Срок напоминания задачи/u);
});

test("itinerary insert parameters match the date and title SQL positions", () => {
  assert.match(itemRoute, /VALUES\s*\(\$1,\$2,\$3,\$4::date,\$5,\$6::time[\s\S]*?\[auth\.coupleId,tripId,placeId,date,title,time,location,description,url,calendarEventId,auth\.user\.id\]/u);
});

test("task reminder offsets are stored only for supported values", () => {
  for (const reminderDaysBefore of [0, 1, 3, 7]) {
    const result = normalizeCollectionDetails("task", {
      listName: "Задачи поездки", dueDate: "2027-01-10", priority: "normal",
      assignee: "both", reminderDaysBefore, status: "open",
    });
    assert.equal(result.error, undefined);
    assert.equal(result.details?.reminderDaysBefore ?? 0, reminderDaysBefore);
  }
  for (const reminderDaysBefore of [-1, 2, 8, 1.5]) {
    const result = normalizeCollectionDetails("task", {
      listName: "Задачи поездки", dueDate: "2027-01-10", priority: "normal",
      assignee: "both", reminderDaysBefore, status: "open",
    });
    assert.match(result.error ?? "", /напоминание/u);
  }
});

test("route reorder is serialized by trip and updates the linked calendar event atomically", () => {
  assert.match(itemRoute, /input\.move !== "up" && input\.move !== "down"/u);
  assert.match(itemRoute, /ORDER BY sort_order,starts_at NULLS FIRST,id FOR UPDATE/u);
  assert.match(itemRoute, /UPDATE trip_itinerary_items SET sort_order=\$4/u);
  assert.match(itemRoute, /UPDATE calendar_events SET title=\$3,description=\$4,starts_at/u);
  assert.match(travelUi, /moveItinerary\(item,"up"\)/u);
  assert.match(travelUi, /Поднять \$\{item\.title\}/u);
  assert.match(travelUi, /Опустить \$\{item\.title\}/u);
});

test("booking attachments are bounded, signature-checked and served only through pair-scoped private APIs", () => {
  assert.match(bookingUpload, /isSameOriginRequest/u);
  assert.match(bookingUpload, /readBoundedBody\(request, MAX_TRIP_ATTACHMENT_BYTES \+ 128 \* 1024\)/u);
  assert.match(bookingUpload, /detectTripAttachmentType\(bytes, file\.type\)/u);
  assert.match(bookingUpload, /WHERE id=\$1 AND couple_id=\$2 FOR KEY SHARE/u);
  assert.match(bookingUpload, /putPrivateTripAttachment/u);
  assert.match(attachmentRoute, /WHERE id=\$1 AND couple_id=\$2/u);
  assert.match(attachmentRoute, /getPrivateTripAttachment\(result\.rows\[0\]\.objectKey\)/u);
  assert.match(attachmentRoute, /Cache-Control.*no-store/u);
  assert.match(attachmentRoute, /DELETE FROM trip_booking_attachments WHERE id=\$1 AND couple_id=\$2/u);
  assert.match(storage, /assertAllowedStagingObjectKey\(key\)/u);
  assert.match(migration, /byte_size BETWEEN 1 AND 20971520/u);
  assert.match(migration, /image\/heic.*image\/heif/u);
  assert.match(attachmentUi, /multiple accept="\.pdf/u);
  assert.match(attachmentUi, /upload\.progress/u);
  assert.match(attachmentUi, /Повторить/u);
});
