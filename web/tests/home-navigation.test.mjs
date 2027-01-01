import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { currentHomeEvent, russianEntryNoun, selectHomeEvents } from "../src/lib/home-summary-core.mjs";
import { daysInclusive, relationshipDay, buildAutomaticCalendarEvents } from "../src/lib/calendar-core.mjs";
import { dateInTimeZone } from "../src/lib/notification-time-core.mjs";
import { buildNotificationCandidates, formatNotificationBody } from "../src/lib/notification-core.mjs";
import { buildNotificationDeliveryCandidates } from "../src/lib/notification-push-core.mjs";

const start = "2026-02-20";
const source = {relationshipDates:[{id:"start",kind:"relationship_start",event_date:start}]};
test("inclusive relationship days and milestones agree on home and calendar",()=>{
  for(const [date,count] of [[start,1],["2026-12-14",298],["2026-12-15",299],["2026-12-16",300],["2026-12-17",301]]){
    assert.equal(daysInclusive(start,date),count);
    assert.equal(relationshipDay(start,count),date);
  }
  for(const surface of ["home","calendar"]){
    const events=buildAutomaticCalendarEvents(source,start,"2029-01-01",surface);
    for(const [count,date] of [[100,"2026-05-30"],[200,"2026-09-07"],[300,"2026-12-16"],[500,"2027-07-04"],[1000,"2028-11-15"]]){
      assert.deepEqual(events.filter(e=>e.title===count+" дней вместе").map(e=>e.startsAt.slice(0,10)),[date]);
      assert.equal(daysInclusive(start,date),count);
    }
    assert.ok(events.some(e=>e.title==="Вашим отношениям 1 год"&&e.startsAt.startsWith("2027-02-20")));
  }
});

test("home skips today's repeated day count, keeping the next event even on the same day", () => {
  const today = dateInTimeZone("2026-12-15T21:00Z", "Europe/Moscow");
  const counter = { sourceId: "start", daysFromRelationshipStart: true, daysTogether: daysInclusive(start, today) };
  const [milestone, anniversary] = buildAutomaticCalendarEvents(source, today, "2027-03-01", "home");
  assert.equal(milestone.title, "300 дней вместе");
  assert.equal(anniversary.title, "Вашим отношениям 1 год");
  const manual = { id: "manual", title: milestone.title, startsAt: today + "T12:00:00Z" };
  const later = { id: "later", title: "Театр", startsAt: "2026-12-18T18:00:00Z" };
  const candidates = [milestone, manual, later, anniversary];
  assert.deepEqual(selectHomeEvents(candidates, counter, today), [manual, later, anniversary]);
  assert.deepEqual(selectHomeEvents([milestone, anniversary], counter, today), [anniversary]);
  assert.deepEqual(selectHomeEvents([milestone], counter, today), []);
  assert.equal(candidates[0], milestone, "the calendar source is unchanged");
});

test("home keeps milestones before local midnight and when the counter is missing or different", () => {
  const today = "2026-12-16";
  const yesterday = dateInTimeZone("2026-12-15T20:59Z", "Europe/Moscow");
  const [milestone] = buildAutomaticCalendarEvents(source, yesterday, "2026-12-17", "home");
  const counter = { sourceId: "start", daysFromRelationshipStart: true, daysTogether: 300 };
  assert.deepEqual(selectHomeEvents([milestone], { ...counter, daysTogether: 299 }, yesterday), [milestone]);
  for (const other of [undefined, { ...counter, daysFromRelationshipStart: false },
    { ...counter, sourceId: "other" }, { ...counter, daysTogether: 301 }]) {
    assert.deepEqual(selectHomeEvents([milestone], other, today), [milestone]);
  }
  const [anniversary] = buildAutomaticCalendarEvents(source, "2027-02-20", "2027-02-21", "home");
  assert.deepEqual(selectHomeEvents([anniversary], { ...counter, daysTogether: 366 }, "2027-02-20"), [anniversary]);
});

test("local midnight, leap day, DST and date-only anniversary reminders",()=>{
  for(const [before,after,zone] of [
    ["2026-12-15T20:59Z","2026-12-15T21:00Z","Europe/Moscow"],
    ["2026-03-08T05:00Z","2026-03-09T04:00Z","America/New_York"],
    ["2026-11-01T04:00Z","2026-11-02T05:00Z","America/New_York"],
    ["2026-12-31T09:59Z","2026-12-31T10:00Z","Pacific/Kiritimati"]
  ])assert.equal(daysInclusive(dateInTimeZone(before,zone),dateInTimeZone(after,zone)),2);
  assert.equal(relationshipDay("2024-02-28",2),"2024-02-29");
  assert.equal(daysInclusive("2024-02-28","2024-03-01"),3);
  const automaticEvents=buildAutomaticCalendarEvents(source,"2026-12-01","2027-01-01");
  const settings={timeZone:"Europe/Moscow"};
  for(const [instant,label] of [["2026-12-14T12:00Z","Через 2 дн."],["2026-12-15T20:59Z","Завтра"],["2026-12-15T21:00Z","Сегодня"]]){
    const now=new Date(instant);
    const inbox=buildNotificationCandidates({automaticEvents,settings,now});
    assert.equal(inbox.length,1);
    assert.equal(inbox[0].targetDate,"2026-12-16");
    assert.equal(inbox[0].body,label);
    assert.equal(formatNotificationBody("",inbox[0].targetDate,settings.timeZone,now),label);
    assert.equal(buildNotificationDeliveryCandidates({automaticEvents,settings,now})[0].scheduledAt,"2026-12-16T06:00:00.000Z");
  }
});

test("entry counts use Russian singular, few and many including teens", () => {
  for (const [noun, counts] of [
    ["запись", [1, 21, 101]],
    ["записи", [2, 4, 22, 104]],
    ["записей", [0, 5, 11, 12, 14, 111]],
  ]) {
    for (const count of counts) assert.equal(russianEntryNoun(count), noun, String(count));
  }
});

const home = await readFile(new URL("../src/app/space/page.tsx", import.meta.url), "utf8");
const calendar = await readFile(new URL("../src/app/space/calendar-view.tsx", import.meta.url), "utf8");
const profilePanels = await readFile(new URL("../src/app/space/profile-panels.tsx", import.meta.url), "utf8");
const summaryApi = await readFile(new URL("../src/app/api/home/summary/route.ts", import.meta.url), "utf8");
const globals = await readFile(new URL("../src/app/globals.css", import.meta.url), "utf8");
const photos = await readFile(new URL("../src/app/space/couple-photos.tsx", import.meta.url), "utf8");
const retryablePhoto = await readFile(new URL("../src/components/retryable-photo-image.tsx", import.meta.url), "utf8");
const coupleApi = await readFile(new URL("../src/app/api/couples/mine/route.ts", import.meta.url), "utf8");

test("home partner-wishlist cards open the wishlist profile and prioritize the selected item", () => {
  assert.match(home, /onClick=\{\(\) => openPartnerWishlistItem\(item\.id\)\}/u);
  assert.match(home, /function openPartnerWishlistItem\(itemId: string\)[\s\S]*setProfileSection\("wishlist"\)[\s\S]*setFocusWishlistItemId\(itemId\)[\s\S]*activateTab\("profile"\)/u);
  assert.match(home, /focusWishlistItemId=\{profileSection === "wishlist" \? focusWishlistItemId : null\}/u);
  assert.match(profilePanels, /left\.id === focusWishlistItemId/u);
  assert.match(profilePanels, /right\.id === focusWishlistItemId/u);
});

test("home summary uses authenticated couple data and private no-store responses", () => {
  assert.match(summaryApi, /const user = await getCurrentUser\(\)/u);
  assert.match(summaryApi, /owner_user_id <> \$1 AND visibility='partner' AND status='want'/u);
  assert.match(summaryApi, /const noStore = \{ "Cache-Control": "no-store, private", "Vary": "Cookie" \}/u);
  assert.doesNotMatch(summaryApi, /demo|placeholder|fixture/iu);
});

test("recent memory cards open the selected private photo in the memories viewer", () => {
  assert.match(home, /onOpen=\{\(\) => openRecentMemory\(photo\.id\)\}/u);
  assert.match(home, /function openRecentMemory\(photoId: string\)[\s\S]*setFocusPhotoId\(photoId\)[\s\S]*activateTab\("memories"\)/u);
  assert.match(home, /<CouplePhotos focusPhotoId=\{focusPhotoId\}/u);
  assert.match(photos, /photos\.find\(\(item\) => item\.id === focusPhotoId\)/u);
  assert.match(photos, /handledFocusPhotoId\.current = focusPhotoId;[\s\S]*openPhoto\(photo\)/u);
  assert.match(photos, /requestAnimationFrame\([\s\S]*openPhoto\(photo\)[\s\S]*cancelAnimationFrame\(frame\)/u);
  assert.match(home, /anniversary \? homeSummary\?\.onThisDay : homeSummary\?\.recentMemories/u);
  assert.match(home, /memories\.map\(\(photo\) => <RetryablePhotoImage[\s\S]*onOpen=\{\(\) => openRecentMemory\(photo\.id\)\}/u);
  assert.match(home, /В этот день год назад[\s\S]*В этом месяце год назад[\s\S]*Недавние воспоминания/u);
  assert.match(retryablePhoto, /Фото временно недоступно/u);
  assert.match(retryablePhoto, /Повторить загрузку/u);
  assert.match(retryablePhoto, /setAttempt\(\(current\) => current \+ 1\)/u);
});

test("shared couple cover can only be set by the owner from a photo in the same couple", () => {
  assert.match(coupleApi, /cover_photo_id IS NOT NULL THEN '\/api\/couples\/photos\/' \|\| c\.cover_photo_id::text/u);
  assert.match(coupleApi, /role !== "owner" && \(setCover \|\| role !== "member"\)/u);
  assert.match(coupleApi, /SELECT id FROM couple_photos WHERE id=\$1 AND couple_id=\$2 FOR KEY SHARE/u);
  assert.match(coupleApi, /UPDATE couples SET cover_photo_id=\$2/u);
  assert.match(photos, /canManageCoupleCover && selectedPhoto\.visibility === "shared" && <button/u);
  assert.match(photos, /action: "set_cover", photoId: photo\.id/u);
  assert.match(home, /homeSummary\.couple\.coverPhotoUrl/u);
  assert.match(home, /two:couple-cover-updated/u);
});

test("the home highlights one next event directly after the days card and routes it to calendar details", () => {
  const featureStart = home.indexOf('<div className="home-feature-grid">');
  const actionsStart = home.indexOf('<div className="home-actions-grid">', featureStart);
  const overview = home.slice(featureStart, actionsStart);
  const daysCard = overview.indexOf('<section className="days-card">');
  const nextEventCard = overview.indexOf('<section aria-label="Ближайшее событие"');
  assert.ok(daysCard >= 0 && nextEventCard > daysCard);
  assert.match(overview, /<section className="days-card">[\s\S]*?<\/section>[\s\S]*?<section aria-label="Ближайшее событие"/u);
  assert.match(home, /homeSummary\?\.nextEvents\?\.\[0\]/u);
  assert.doesNotMatch(home, /homeSummary\.nextEvents\.map/u, "the former duplicate list is removed");
  assert.match(home, /eventId: event\.id, eventDate: event\.startsAt/u);
  assert.match(home, /Планов пока нет/u);
  assert.match(home, /createEvent: true/u);
  assert.match(home, /setCalendarCreateEventRequested\(data\.createEvent === true\)/u);
  assert.match(home, /openCreateEvent=\{calendarCreateEventRequested\}/u);
  assert.match(calendar, /showForm \|\| openCreateEvent/u);
  assert.equal((home.match(/Создать событие/gu) ?? []).length, 1, "the home contains a single create-event action");
});

test("home block DOM order stays fixed on mobile and desktop despite data states", () => {
  const welcome = home.indexOf('<section className="welcome ');
  const cover = home.indexOf('alt="Общая фотография пары"', welcome);
  const feature = home.indexOf('<div className="home-feature-grid">');
  const days = home.indexOf('<section className="days-card">', feature);
  const event = home.indexOf('<section aria-label="Ближайшее событие"', feature);
  const actions = home.indexOf('<div className="home-actions-grid">', event);
  const createEvent = home.indexOf('<div className="create-event-prompt', actions);
  const content = home.indexOf('<div className="home-content-grid">', createEvent);
  const shopping = home.indexOf('<Shopping home', content);
  const trip = home.indexOf('<section data-home-trip>', content);
  const tasks = home.indexOf('<section data-home-tasks>', content);
  const wishlist = home.indexOf('ИДЕИ ДЛЯ ПАРТНЁРА', content);
  const memories = home.indexOf('{memorySection}', content);
  assert.ok(welcome >= 0 && cover > welcome && days > feature && event > days);
  assert.ok(createEvent > event && content > createEvent && trip > content && tasks > trip);
  assert.ok(shopping > tasks && wishlist > shopping && memories > wishlist);
  assert.match(home, /homeSummary\?\.errors\?\.includes\("nextEvents"\)[\s\S]*Не удалось загрузить ближайшее событие[\s\S]*Повторить/u);
  assert.match(home, /homeSummaryLoadError \? <div[\s\S]*Не удалось обновить главную[\s\S]*retryHomeSummary/u);

  const mobileFeatureCss = globals.slice(globals.indexOf(".home-feature-grid,"), globals.indexOf("@media (min-width: 1024px)"));
  const desktopFeatureCss = globals.slice(globals.indexOf("@media (min-width: 1024px)"));
  assert.match(mobileFeatureCss, /\.home-feature-grid,[\s\S]*grid-template-columns:\s*minmax\(0, 1fr\)/u);
  assert.match(desktopFeatureCss, /\.home-feature-grid,[\s\S]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/u);
  assert.doesNotMatch(globals, /\.home-feature-grid[^{}]*\{[^}]*\border\s*:/su, "CSS does not visually reorder the days and event cards");
});

test("home summary isolates section failures and exposes explicit section diagnostics", () => {
  assert.match(summaryApi, /collectHomeSections\(\{/u);
  assert.match(summaryApi, /errors: sections\.errors/u);
  assert.match(summaryApi, /safeDatabaseDiagnostic\(error, `load_\$\{section\}`, requestId\)/u);
  assert.match(summaryApi, /Object\.hasOwn\(data, "nextEvents"\)/u);
  assert.match(summaryApi, /relationshipDuration/u);
  assert.match(home, /Не удалось загрузить ближайшее событие/u);
  assert.match(home, /Не удалось загрузить ближайшие задачи/u);
});

test("home relationship counter uses the profile relationship date and falls back to couple creation", () => {
  assert.match(summaryApi, /kind='relationship_start' AND show_on_home=TRUE/u);
  assert.match(summaryApi, /dateInTimeZone\(now, timeZone\)/u);
  assert.match(summaryApi, /daysTogether: daysInclusive\(startDate, todayDate\), daysInTwo, daysFromRelationshipStart: true/u);
  assert.match(summaryApi, /daysTogether: daysInTwo, daysInTwo, daysFromRelationshipStart: false/u);
  assert.match(summaryApi, /relationshipStartDate: relationship\.startDate/u);
  assert.match(summaryApi, /daysInclusive .*from "@\/lib\/calendar-core.mjs"/u);
  const next = home.slice(home.indexOf('aria-label="Ближайшее событие"'), home.indexOf('className="home-actions-grid"'));
  assert.doesNotMatch(next, /↗|ArrowUpRight|ExternalLink|target="_blank"/u);
  assert.match(next, /after:absolute after:inset-0/u);
  assert.match(home, /homeSummary\.daysTogether \?\? "—"/u);
  assert.match(home, /russianDayNoun\(homeSummary\?\.daysTogether .*homeSummary\?\.daysFromRelationshipStart \? "вместе" : "в TWO"/u);
  assert.match(home, /russianDuration\(homeSummary\.relationshipDuration\)/u);
  assert.match(home, /X-Two-Time-Zone/u);
  assert.match(home, /homeSummary\.daysInTwo/u);
  assert.match(home, /russianDayCount\(/u);
  assert.match(home, /Не удалось обновить счётчик\.[\s\S]*retryHomeSummary/u);
});

test("home calendar navigation opens the exact event day and selected occurrence details", () => {
  assert.match(home, /setFocusCalendarEventDate\(eventDate\)/u);
  assert.match(calendar, /event\.occurrenceStart === focusEventDate[\s\S]*eventDateKey\(target, target\.occurrenceStart\)/u);
  assert.match(calendar, /if \(selectedDay !== targetDay\) setSelectedDay\(targetDay\)/u);
  assert.match(calendar, /onCreateEventHandled\?\.\(\)/u);
});

test("home drops timed events at the exact end and preserves local all-day entries", () => {
  const event={startsAt:"2026-12-27T19:00:00+03:00",endsAt:"2026-12-27T20:00:00+03:00",allDay:false};
  const today="2026-12-27";
  const current=(row,time)=>currentHomeEvent(row,Date.parse(today+"T"+time+"+03:00"),today);
  assert.equal(current(event,"19:59:59"),true);
  assert.equal(current(event,"20:00:00"),false);
  assert.equal(current(event,"21:00:00"),false);
  assert.equal(current({...event,endsAt:null},"19:01:00"),false);
  assert.equal(current({...event,endsAt:"2026-12-28T00:15:00+03:00"},"23:59:00"),true);
  assert.equal(current({allDay:true,startsAt:today},"23:59:59"),true);
  assert.equal(current({allDay:true,startsAt:"2026-12-26",endsAt:today+"T00:00:00Z"},"00:01:00"),false);
  assert.equal(current({allDay:true,startsAt:"2026-12-26",endsAt:today+"T23:59:59.999Z"},"23:29:00"),true);
});
