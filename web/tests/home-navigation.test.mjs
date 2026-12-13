import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { russianEntryNoun } from "../src/lib/home-summary-core.mjs";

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
  assert.match(home, /homeSummary\.onThisDay\.map\(\(photo\) => <RetryablePhotoImage[\s\S]*onOpen=\{\(\) => openRecentMemory\(photo\.id\)\}/u);
  assert.match(retryablePhoto, /Фото временно недоступно/u);
  assert.match(retryablePhoto, /Повторить загрузку/u);
  assert.match(retryablePhoto, /setAttempt\(\(current\) => current \+ 1\)/u);
});

test("shared couple cover can only be set by the owner from a photo in the same couple", () => {
  assert.match(coupleApi, /cover_photo_id IS NOT NULL THEN '\/api\/couples\/photos\/' \|\| c\.cover_photo_id::text/u);
  assert.match(coupleApi, /if \(currentMembership\.rows\[0\]\?\.role !== "owner"\)/u);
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
  assert.match(home, /Пока нет ближайших событий/u);
  assert.match(home, /createEvent: true/u);
  assert.match(home, /setCalendarCreateEventRequested\(data\.createEvent === true\)/u);
  assert.match(home, /openCreateEvent=\{calendarCreateEventRequested\}/u);
  assert.match(calendar, /showForm \|\| openCreateEvent/u);
  assert.equal((home.match(/Создать событие/gu) ?? []).length, 1, "the home contains a single create-event action");
});

test("home block DOM order stays fixed on mobile and desktop despite data states", () => {
  const welcome = home.indexOf('<section className="welcome">');
  const cover = home.indexOf('alt="Общая фотография пары"', welcome);
  const feature = home.indexOf('<div className="home-feature-grid">');
  const days = home.indexOf('<section className="days-card">', feature);
  const event = home.indexOf('<section aria-label="Ближайшее событие"', feature);
  const actions = home.indexOf('<div className="home-actions-grid">', event);
  const createEvent = home.indexOf('<section className="create-event-prompt', actions);
  const quick = home.indexOf('<section className="quick-section">', actions);
  const content = home.indexOf('<div className="home-content-grid">', quick);
  const trip = home.indexOf('ВАШЕ ПУТЕШЕСТВИЕ', content);
  const tasks = home.indexOf('ВАШИ ДЕЛА', content);
  const wishlist = home.indexOf('ИДЕИ ДЛЯ ПАРТНЁРА', content);
  const memories = home.indexOf('Недавние моменты', content);
  assert.ok(welcome >= 0 && cover > welcome && days > feature && event > days);
  assert.ok(createEvent > event && quick > createEvent);
  assert.ok(trip > content && tasks > trip && wishlist > tasks && memories > wishlist);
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
  assert.match(summaryApi, /return Math\.max\(1, Math\.floor\(\(today - start\) \/ 86400000\) \+ 1\)/u);
  assert.match(home, /homeSummary\.daysTogether \?\? "—"/u);
  assert.match(home, /homeSummary\?\.daysFromRelationshipStart \? "Дней вместе" : "Дней в TWO"/u);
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
