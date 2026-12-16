import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { COLLECTION_CATEGORIES, isCollectionCategory, normalizeCollectionCategory, normalizeCollectionDetails, normalizeCollectionFilter, normalizeCollectionOrder } from "../src/lib/collection-core.mjs";

const migration = await readFile(new URL("../database/migrations/2026120906_collection_workflows.sql", import.meta.url), "utf8");
const detailsMigration = await readFile(new URL("../database/migrations/2026120909_collection_details.sql", import.meta.url), "utf8");
const tripAlbumMigration = await readFile(new URL("../database/migrations/2026120910_trip_album_links.sql", import.meta.url), "utf8");
const schema = await readFile(new URL("../database/schema.sql", import.meta.url), "utf8");
const route = await readFile(new URL("../src/app/api/couples/entries/route.ts", import.meta.url), "utf8");
const ui = await readFile(new URL("../src/app/space/couple-entries.tsx", import.meta.url), "utf8");
const photosUi = await readFile(new URL("../src/app/space/couple-photos.tsx", import.meta.url), "utf8");
const photosRoute = await readFile(new URL("../src/app/api/couples/photos/route.ts", import.meta.url), "utf8");
const checker = await readFile(new URL("../scripts/check-schema.mjs", import.meta.url), "utf8");

test("collection categories and sorting values use a fixed bounded allowlist", () => {
  assert.deepEqual(COLLECTION_CATEGORIES, ["recipe", "travel", "shopping", "date_idea", "media", "task", "goal", "place", "link", "custom", "other"]);
  assert.equal(normalizeCollectionCategory(undefined), "date_idea");
  assert.equal(normalizeCollectionCategory("recipe"), "recipe");
  assert.equal(normalizeCollectionCategory("recipe; DROP TABLE users"), null);
  assert.equal(isCollectionCategory("shopping"), true);
  assert.equal(normalizeCollectionFilter(null), "all");
  assert.equal(normalizeCollectionFilter("travel"), "travel");
  assert.equal(normalizeCollectionFilter("unknown"), null);
  assert.equal(normalizeCollectionOrder(-1000000), -1000000);
  assert.equal(normalizeCollectionOrder(1000001), null);
  assert.equal(normalizeCollectionOrder("1"), null);
});

test("specialized collection details are normalized, bounded, and keep only safe links", () => {
  const recipe = normalizeCollectionDetails("recipe", {
    ingredients: [{ name: "Мука", quantity: "200", unit: "г" }], method: "Смешать.", notes: "К завтраку", status: "want",
  });
  assert.deepEqual(recipe.details.ingredients, [{ name: "Мука", quantity: "200", unit: "г" }]);
  assert.equal(normalizeCollectionDetails("recipe", { ingredients: Array(81).fill({ name: "x", quantity: "1", unit: "г" }) }).error.includes("80"), true);
  assert.equal(normalizeCollectionDetails("travel", { startsOn: "2027-05-10", endsOn: "2027-05-01" }).error.includes("окончания"), true);
  assert.equal(normalizeCollectionDetails("travel", { bookingUrls: ["javascript:alert(1)"] }).error.includes("HTTP"), true);
  assert.equal(normalizeCollectionDetails("shopping", { listName: "Дом", quantity: "2", unit: "шт", price: 250, currency: "RUB" }).details.listName, "Дом");
  assert.equal(normalizeCollectionDetails("media", { mediaStatus: "watched", ratings: { "550e8400-e29b-41d4-a716-446655440000": 5 } }).details.ratings["550e8400-e29b-41d4-a716-446655440000"], 5);
  assert.match(normalizeCollectionDetails("custom", {}).error, /название пользовательской категории/u);
  assert.match(normalizeCollectionDetails("goal", { priority: "urgent", checklist: [] }).error, /срок, приоритет/u);
});

test("collection migration is additive, repeatable, and pair-scopes calendar links", () => {
  assert.match(migration, /ADD COLUMN IF NOT EXISTS collection_category/u);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS calendar_event_id/u);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS sort_order/u);
  assert.match(migration, /kind = 'collection' AND \(collection_category IS NULL OR collection_category IN/u);
  assert.match(migration, /collection_category IN \('recipe', 'travel', 'shopping', 'date_idea', 'media', 'task', 'goal', 'other'\)/u);
  assert.match(migration, /UNIQUE \(couple_id, id\)/u);
  assert.match(migration, /FOREIGN KEY \(couple_id, calendar_event_id\)[\s\S]*REFERENCES calendar_events\(couple_id, id\)[\s\S]*ON DELETE SET NULL \(calendar_event_id\)/u);
  assert.match(migration, /CREATE INDEX IF NOT EXISTS couple_entries_collection_order_idx/u);
  assert.doesNotMatch(migration, /\b(DROP TABLE|TRUNCATE|DELETE FROM)\b/iu);
  assert.match(schema, /couple_entries_collection_category_allowed/u);
  assert.match(schema, /couple_entries_calendar_event_scope_fk/u);
  assert.match(schema, /couple_entries_collection_order_idx/u);
  assert.match(detailsMigration, /ADD COLUMN IF NOT EXISTS details JSONB NOT NULL DEFAULT '\{\}'::jsonb/u);
  assert.match(detailsMigration, /couple_entries_details_object/u);
  assert.match(detailsMigration, /collection_category IN \('recipe', 'travel', 'shopping', 'date_idea', 'media', 'task', 'goal', 'custom', 'other'\)/u);
  assert.match(schema, /details JSONB NOT NULL DEFAULT '\{\}'::jsonb/u);
  assert.match(checker, /couple_entries_calendar_link_is_pair_scoped|couple entry calendar link is pair-scoped/u);
});

test("collection API scopes reads and writes to the locked active couple", () => {
  assert.match(route, /WHERE entry\.couple_id = \$1 AND entry\.kind = \$2::text/u);
  assert.match(route, /normalizeCollectionFilter/u);
  assert.match(route, /normalizeCollectionDetails/u);
  assert.match(route, /entry\.details/u);
  assert.match(route, /collection_category, details, sort_order/u);
  assert.match(route, /details = CASE WHEN \$11::boolean/u);
  assert.match(route, /transfer-ingredients/u);
  assert.match(route, /rate-media/u);
  assert.match(route, /toggle-checklist/u);
  assert.match(route, /clear-shopping-completed/u);
  assert.match(route, /SELECT id FROM couple_entries WHERE couple_id = \$1 AND kind = 'collection'[\s\S]*FOR UPDATE/u);
  assert.match(route, /FROM unnest\(\$2::uuid\[\]\) WITH ORDINALITY/u);
  assert.match(route, /INSERT INTO calendar_events[\s\S]*VALUES \(NULL, \$1[\s\S]*'partner'/u);
  assert.match(route, /UPDATE couple_entries SET calendar_event_id = \$3[\s\S]*WHERE id = \$1 AND couple_id = \$2/u);
  const create = route.indexOf("if (createCalendarEvent)");
  const commit = route.indexOf('transaction.client.query("COMMIT")', create);
  assert.ok(create >= 0 && commit > create, "the event, entry link and ledger row commit atomically");
  assert.match(route, /transaction\.client\.release\(destroy\)/u);
});

test("an existing collection entry can be linked or rescheduled without duplicate events", () => {
  const schedule = route.indexOf('input.action === "schedule-calendar"');
  const move = route.indexOf('input.action === "move"');
  const schedulingCode = route.slice(schedule, move);
  assert.ok(schedule >= 0 && move > schedule);
  assert.match(schedulingCode, /WHERE id=\$1 AND couple_id=\$2 AND kind='collection' FOR UPDATE/u);
  assert.match(schedulingCode, /if \(calendarEventId\)[\s\S]*UPDATE calendar_events SET starts_at/u);
  assert.match(schedulingCode, /else \{[\s\S]*INSERT INTO calendar_events[\s\S]*UPDATE couple_entries SET calendar_event_id/u);
  assert.match(schedulingCode, /UPDATE couple_entries SET calendar_event_id=NULL/u);
  assert.match(schedulingCode, /transaction\.client\.query\("COMMIT"\)/u);
  assert.match(schedulingCode, /transaction\.client\.release\(destroy\)/u);
  assert.doesNotMatch(schedulingCode, /DELETE FROM calendar_events/u);
});

test("calendar events link back to a pair-scoped collection entry", async () => {
  const calendarRoute = await readFile(new URL("../src/app/api/calendar/events/route.ts", import.meta.url), "utf8");
  const calendarUi = await readFile(new URL("../src/app/space/calendar-view.tsx", import.meta.url), "utf8");
  const page = await readFile(new URL("../src/app/space/page.tsx", import.meta.url), "utf8");
  assert.match(calendarRoute, /LEFT JOIN LATERAL[\s\S]*entry\.calendar_event_id=event\.id AND entry\.couple_id=event\.couple_id/u);
  assert.match(calendarUi, /К записи:/u);
  assert.match(calendarUi, /two:navigate/u);
  assert.match(page, /focusCalendarEventId/u);
  assert.match(page, /focusCollectionEntryId/u);
});

test("trip albums are idempotently linked to an event in the same couple", async () => {
  const albumApi = await readFile(new URL("../src/app/api/couples/albums/route.ts", import.meta.url), "utf8");
  assert.match(tripAlbumMigration, /ADD COLUMN IF NOT EXISTS calendar_event_id UUID/u);
  assert.match(tripAlbumMigration, /FOREIGN KEY \(couple_id, calendar_event_id\)[\s\S]*REFERENCES calendar_events\(couple_id, id\)/u);
  assert.match(tripAlbumMigration, /CREATE UNIQUE INDEX IF NOT EXISTS couple_albums_event_unique_idx/u);
  assert.match(albumApi, /FROM calendar_events WHERE id=\$1 AND couple_id=\$2 FOR KEY SHARE/u);
  assert.match(albumApi, /ON CONFLICT \(couple_id, calendar_event_id\) WHERE calendar_event_id IS NOT NULL DO NOTHING/u);
  assert.match(albumApi, /SELECT id, title, description, starts_on AS "startsOn"[\s\S]*FROM couple_albums WHERE couple_id=\$1 AND calendar_event_id=\$2 FOR UPDATE/u);
  assert.match(schema, /couple_albums_calendar_event_scope_fk/u);
  assert.match(checker, /trip album event scope foreign key/u);
});

test("collection UI exposes categories, filtering, event creation, edit, completion and ordering", () => {
  for (const phrase of ["Раздел коллекции", "Показать", "Добавить событие в общий календарь", "Открыть в календаре", "Запланировать в календаре", "Ингредиенты", "Перенести выбранное", "Название нового списка покупок", "Список покупок", "Статус просмотра", "Чек-лист", "Очистить купленное", "Отметить выполненным", "Переместить выше", "Переместить ниже"]) {
    assert.ok(ui.includes(phrase), `missing UI behavior: ${phrase}`);
  }
  assert.match(ui, /AppDialog title="Удалить запись\?"/u);
  assert.match(ui, /fetch\("\/api\/couples\/entries"/u);
  assert.match(photosUi, /Связать с местом или рецептом/u);
  assert.match(photosUi, /entryId: recipeEntryId \|\| null/u);
  assert.match(photosRoute, /const entryId = input\.entryId/u);
  assert.match(route, /recipe_photo\.id AS "recipePhotoId"/u);
  assert.match(ui, /api\/couples\/photos\/\$\{entry\.recipePhotoId\}/u);
});
test("shopping keeps legacy metadata and validates planned purchases",()=>{
  const legacy={quantity:"3",unit:"кг",productCategory:"Овощи",currency:"EUR",price:5.75,store:"Рынок",purchaseDate:"2028-02-29"};
  for(const purchased of [true,false]){
    const {details}=normalizeCollectionDetails("shopping",{...legacy,purchased});
    for(const [key,value] of Object.entries(legacy))assert.equal(details[key],value);
    assert.equal(details.purchased,purchased);
  }
  assert.equal(normalizeCollectionDetails("shopping",{quantity:"1,5 л"}).details.currency,"RUB");
  for(const bad of [{purchaseDate:"2027-02-29"},{store:"x".repeat(121)}])assert.ok(normalizeCollectionDetails("shopping",bad).error);
});
