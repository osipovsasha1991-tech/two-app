import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  CALENDAR_MAX_YEAR,
  CALENDAR_MIN_YEAR,
  calendarCategoryLabel,
  calendarTimeZoneLabel,
  calendarTimeZoneOptions,
  getCalendarGridDays,
  selectCalendarMonth,
  selectCalendarYear,
  shiftCalendarMonth,
} from "../src/lib/calendar-core.mjs";

const calendarUi = await readFile(new URL("../src/app/space/calendar-view.tsx", import.meta.url), "utf8");

test("changing the year preserves the selected month and clamps an invalid leap day", () => {
  const changed = selectCalendarYear(new Date(2024, 1, 1), 2025, "2024-02-29");
  assert.equal(changed.month.getFullYear(), 2025);
  assert.equal(changed.month.getMonth(), 1);
  assert.equal(changed.selectedDay, "2025-02-28");
  assert.equal(selectCalendarYear(new Date(2026, 4, 1), 1899, "2026-05-10"), null);
  assert.equal(selectCalendarYear(new Date(2026, 4, 1), 2101, "2026-05-10"), null);
});

test("changing the month preserves the selected year and clamps the day to the new month", () => {
  const changed = selectCalendarMonth(new Date(2026, 0, 1), 1, "2026-01-31");
  assert.equal(changed.month.getFullYear(), 2026);
  assert.equal(changed.month.getMonth(), 1);
  assert.equal(changed.selectedDay, "2026-02-28");
});

test("calendar navigation crosses December and January without losing its year", () => {
  const january = shiftCalendarMonth(new Date(2026, 11, 1), 1, "2026-12-31");
  assert.equal(january.month.getFullYear(), 2027);
  assert.equal(january.month.getMonth(), 0);
  assert.equal(january.selectedDay, "2027-01-31");

  const december = shiftCalendarMonth(new Date(2027, 0, 1), -1, "2027-01-31");
  assert.equal(december.month.getFullYear(), 2026);
  assert.equal(december.month.getMonth(), 11);
  assert.equal(december.selectedDay, "2026-12-31");
  assert.equal(shiftCalendarMonth(new Date(CALENDAR_MIN_YEAR, 0, 1), -1, "1900-01-01"), null);
  assert.equal(shiftCalendarMonth(new Date(CALENDAR_MAX_YEAR, 11, 1), 1, "2100-12-01"), null);
});

test("42-day calendar grid includes leap day and handles the year boundary", () => {
  const leapGrid = getCalendarGridDays(new Date(2024, 1, 1));
  assert.equal(leapGrid.length, 42);
  assert.ok(leapGrid.some((day) => day.getFullYear() === 2024 && day.getMonth() === 1 && day.getDate() === 29));

  const decemberGrid = getCalendarGridDays(new Date(2026, 11, 1));
  assert.ok(decemberGrid.some((day) => day.getFullYear() === 2027 && day.getMonth() === 0 && day.getDate() === 1));
});

test("calendar UI has independent selected month and year dropdowns plus working navigation", () => {
  assert.match(calendarUi, /<select id="calendar-month"[\s\S]*value=\{month\.getMonth\(\)\}[\s\S]*changeMonth\(Number\(event\.target\.value\)\)/u);
  assert.match(calendarUi, /<select id="calendar-year"[\s\S]*value=\{month\.getFullYear\(\)\}[\s\S]*changeYear\(Number\(event\.target\.value\)\)/u);
  assert.match(calendarUi, /length: CALENDAR_MAX_YEAR - CALENDAR_MIN_YEAR \+ 1/u);
  assert.doesNotMatch(calendarUi, /id="calendar-year" type="number"/u);
  assert.match(calendarUi, /pointer-events-none absolute right-2/u);
  assert.match(calendarUi, /aria-label="Предыдущий месяц"[\s\S]*onClick=\{\(\) => moveMonth\(-1\)\}/u);
  assert.match(calendarUi, /aria-label="Следующий месяц"[\s\S]*onClick=\{\(\) => moveMonth\(1\)\}/u);
  assert.match(calendarUi, /onClick=\{goToday\}[^>]*aria-label="Сегодня"/u);
  assert.match(calendarUi, /onClick=\{\(\) => selectDay\(day\)\}/u);
  assert.match(calendarUi, /setEvents\(expandCalendarEvents\(result\.events as CalendarEvent\[\], from, to\)\)/u);
});

test("calendar labels internal categories in Russian and uses the local zone without asking during event creation", () => {
  assert.equal(calendarCategoryLabel("RELATIONSHIP"), "Отношения");
  assert.equal(calendarCategoryLabel("DATE"), "Свидание");
  assert.equal(calendarCategoryLabel("relationship_start"), "Памятная дата");
  assert.equal(calendarCategoryLabel("unknown_internal_value"), "Событие");
  assert.equal(calendarTimeZoneLabel("Europe/Moscow", "2026-12-13"), "Москва · UTC+03:00");
  const options = calendarTimeZoneOptions("Europe/Moscow", "2026-12-13");
  assert.ok(options.some((item) => item.value === "Europe/Moscow" && item.label === "Москва · UTC+03:00"));
  assert.ok(options.every((item) => !item.label.includes("Europe/Moscow") && !item.label.includes("/")));
  assert.match(calendarUi, /calendarCategoryLabel\(event\.category\)/u);
  assert.doesNotMatch(calendarUi, /Часовой пояс события/u);
  assert.ok(calendarUi.includes('setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC")'));
  assert.ok(calendarUi.includes("zonedLocalDateTimeToIso(eventDate, eventTime, timeZone"));
  assert.match(calendarUi, /stickyHeader showCloseButton closeButtonLabel="Закрыть окно события"/u);
  assert.doesNotMatch(calendarUi, /Укажите зону IANA/u);
});
