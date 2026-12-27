import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const profilePanels = await readFile(new URL("../src/app/space/profile-panels.tsx", import.meta.url), "utf8");
const homePage = await readFile(new URL("../src/app/space/page.tsx", import.meta.url), "utf8");
const calendarPage = await readFile(new URL("../src/app/space/calendar-view.tsx", import.meta.url), "utf8");
const homeApi = await readFile(new URL("../src/app/api/home/summary/route.ts", import.meta.url), "utf8");
const notifications = await readFile(new URL("../src/lib/notification-data.ts", import.meta.url), "utf8");

test("milestone, child and profile birthday changes refresh local calendar and home immediately", () => {
  assert.match(profilePanels, /resetDateForm\(\); notifyCalendarDataUpdated\(\)/u);
  assert.match(profilePanels, /resetChildForm\(\); notifyCalendarDataUpdated\(\)/u);
  assert.match(profilePanels, /request\.kind === "date" \|\| request\.kind === "child"\) notifyCalendarDataUpdated/u);
  assert.match(homePage, /notifyCalendarDataUpdated\(\)/u);
  assert.match(homePage, /addEventListener\(CALENDAR_DATA_UPDATED_EVENT, refresh\)/u);
  assert.match(calendarPage, /addEventListener\(CALENDAR_DATA_UPDATED_EVENT, refreshVisibleCalendar\)/u);
  assert.match(calendarPage, /setInterval\(refreshVisibleCalendar, 60000\)/u);
});

test("automatic milestones remain virtual, date-based and honor explicit privacy settings", () => {
  assert.match(homeApi, /buildAutomaticCalendarEvents\(/u);
  assert.match(homeApi, /currentHomeEvent\([\s\S]*now\.getTime\(\), todayDate/u);
  assert.match(homeApi, /calendarStart = new Date\(todayDate/u);
  assert.match(notifications, /relationship_dates WHERE show_in_calendar=TRUE/u);
  assert.doesNotMatch(notifications, /sensitive=FALSE/u);
  assert.doesNotMatch(profilePanels, /INSERT INTO calendar_events/u);
});
