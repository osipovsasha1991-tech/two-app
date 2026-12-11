import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const home = await readFile(new URL("../src/app/space/page.tsx", import.meta.url), "utf8");
const calendar = await readFile(new URL("../src/app/space/calendar-view.tsx", import.meta.url), "utf8");
const profilePanels = await readFile(new URL("../src/app/space/profile-panels.tsx", import.meta.url), "utf8");
const summaryApi = await readFile(new URL("../src/app/api/home/summary/route.ts", import.meta.url), "utf8");
const photos = await readFile(new URL("../src/app/space/couple-photos.tsx", import.meta.url), "utf8");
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
  assert.match(home, /onClick=\{\(\) => openRecentMemory\(photo\.id\)\}/u);
  assert.match(home, /function openRecentMemory\(photoId: string\)[\s\S]*setFocusPhotoId\(photoId\)[\s\S]*activateTab\("memories"\)/u);
  assert.match(home, /<CouplePhotos focusPhotoId=\{focusPhotoId\}/u);
  assert.match(photos, /photos\.find\(\(item\) => item\.id === focusPhotoId\)/u);
  assert.match(photos, /handledFocusPhotoId\.current = focusPhotoId;[\s\S]*openPhoto\(photo\)/u);
  assert.match(photos, /requestAnimationFrame\([\s\S]*openPhoto\(photo\)[\s\S]*cancelAnimationFrame\(frame\)/u);
  assert.match(home, /homeSummary\.onThisDay\.map\(\(photo\) => <button[\s\S]*onClick=\{\(\) => openRecentMemory\(photo\.id\)\}/u);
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
  const overviewStart = home.indexOf('<div className="home-overview">');
  const quickSection = home.indexOf('<section className="quick-section">', overviewStart);
  const overview = home.slice(overviewStart, quickSection);
  const daysCard = overview.indexOf('<section className="days-card">');
  const nextEventCard = overview.indexOf('<section aria-label="Ближайшее событие"');
  assert.ok(daysCard >= 0 && nextEventCard > daysCard);
  assert.match(overview, /<section className="days-card">[\s\S]*?<\/section>\s*\}\s*<section aria-label="Ближайшее событие"/u, "next event card follows immediately after the days-together card");
  assert.match(home, /homeSummary\?\.nextEvents\[0\]/u);
  assert.doesNotMatch(home, /homeSummary\.nextEvents\.map/u, "the former duplicate list is removed");
  assert.match(home, /eventId: event\.id, eventDate: event\.startsAt/u);
  assert.match(home, /"Пока нет ближайших событий"/u);
  assert.match(home, /createEvent: true/u);
  assert.match(home, /setCalendarCreateEventRequested\(data\.createEvent === true\)/u);
  assert.match(home, /openCreateEvent=\{calendarCreateEventRequested\}/u);
  assert.match(calendar, /showForm \|\| openCreateEvent/u);
  assert.equal((home.match(/Создать событие/gu) ?? []).length, 1, "the home contains a single create-event action");
});

test("home calendar navigation opens the exact event day and selected occurrence details", () => {
  assert.match(home, /setFocusCalendarEventDate\(eventDate\)/u);
  assert.match(calendar, /event\.occurrenceStart === focusEventDate[\s\S]*eventDateKey\(target, target\.occurrenceStart\)/u);
  assert.match(calendar, /if \(selectedDay !== targetDay\) setSelectedDay\(targetDay\)/u);
  assert.match(calendar, /onCreateEventHandled\?\.\(\)/u);
});
