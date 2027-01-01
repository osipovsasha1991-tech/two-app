import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  COLLECTION_CATEGORIES,
  normalizeCollectionDetails,
  normalizeIngredientSelection,
  normalizeSharedEntryDetails,
  recordGoalProgressChange,
  summarizeHabitProgress,
} from "../src/lib/collection-core.mjs";

const migration = await readFile(new URL("../database/migrations/2026120914_collection_modules.sql", import.meta.url), "utf8");
const schema = await readFile(new URL("../database/schema.sql", import.meta.url), "utf8");
const entriesApi = await readFile(new URL("../src/app/api/couples/entries/route.ts", import.meta.url), "utf8");
const listsApi = await readFile(new URL("../src/app/api/couples/shopping-lists/route.ts", import.meta.url), "utf8");
const taskListsApi = await readFile(new URL("../src/app/api/couples/task-lists/route.ts", import.meta.url), "utf8");
const workspace = await readFile(new URL("../src/app/space/collection-workspace.tsx", import.meta.url), "utf8");
const entriesUi = await readFile(new URL("../src/app/space/couple-entries.tsx", import.meta.url), "utf8");
const photosUi = await readFile(new URL("../src/app/space/couple-photos.tsx", import.meta.url), "utf8");
const schemaChecker = await readFile(new URL("../scripts/check-schema.mjs", import.meta.url), "utf8");
const stagingChecker = await readFile(new URL("../scripts/staging-db-core.mjs", import.meta.url), "utf8");

test("all requested collection modules are discoverable in a dedicated catalog", () => {
  for (const title of ["Рецепты", "Покупки", "Планы и задачи", "Путешествия", "Места", "Заметки", "Ссылки", "Цели", "Привычки"]) {
    assert.ok(workspace.includes(`title: "${title}"`), `module missing: ${title}`);
  }
  assert.ok(COLLECTION_CATEGORIES.includes("place"));
  assert.ok(COLLECTION_CATEGORIES.includes("link"));
  assert.match(workspace, /<CoupleEntries key=\{selected\.id\}/u);
});

test("module-specific detail contracts validate bounds and retain structured fields", () => {
  const recipe = normalizeCollectionDetails("recipe", {
    ingredients: [{ name: "Томаты", quantity: "300", unit: "г" }],
    servings: 4, prepMinutes: 35, steps: ["Нарезать", "Запечь"], favorite: true,
  });
  assert.equal(recipe.details.servings, 4);
  assert.equal(recipe.details.prepMinutes, 35);
  assert.deepEqual(recipe.details.steps, ["Нарезать", "Запечь"]);
  assert.equal(recipe.details.favorite, true);

  const listId = "550e8400-e29b-41d4-a716-446655440000";
  const shopping = normalizeCollectionDetails("shopping", { shoppingListId: listId, listName: "Дом", quantity: "2", unit: "шт" });
  assert.equal(shopping.details.shoppingListId, listId);
  assert.equal(normalizeCollectionDetails("shopping", { shoppingListId: "bad" }).error.includes("список"), true);

  const taskListId = "550e8400-e29b-41d4-a716-446655440001";
  const task = normalizeCollectionDetails("task", { listName: "На выходные", taskListId, priority: "high", assignee: "both", status: "open" });
  assert.equal(task.details.listName, "На выходные");
  assert.equal(task.details.taskListId, taskListId);
  assert.ok(normalizeCollectionDetails("task", { taskListId: "invalid" }).error);
  const place = normalizeCollectionDetails("place", { placeCategory: "Кафе", address: "Москва", status: "want", favorite: true });
  assert.equal(place.details.favorite, true);
  assert.equal(normalizeCollectionDetails("place", { status: "deleted" }).error.includes("место"), true);
  assert.equal(normalizeCollectionDetails("link", {}).details.linkCategory, "Другое");

  assert.deepEqual(normalizeSharedEntryDetails("note", { category: "Важное", pinned: true }).details, { category: "Важное", pinned: true });
  const goal = normalizeSharedEntryDetails("goal", { startsOn: "2026-12-01", dueDate: "2027-01-01", progress: 45, milestones: [{ text: "Первый этап", done: true }] });
  assert.equal(goal.details.progress, 45);
  assert.equal(goal.details.milestones[0].done, true);
  const habit = normalizeSharedEntryDetails("habit", { frequency: "custom", customDays: [1, 3, 5], startDate: "2026-12-01" });
  assert.deepEqual(habit.details.customDays, [1, 3, 5]);
  assert.ok(normalizeSharedEntryDetails("habit", { frequency: "custom", customDays: [1, 1] }).error);
});

test("recipe ingredient selection is bounded, unique, and preserves original indexes", () => {
  assert.deepEqual(normalizeIngredientSelection([3, 0, 2], 4), [0, 2, 3]);
  assert.equal(normalizeIngredientSelection([], 4), null);
  assert.equal(normalizeIngredientSelection([1, 1], 4), null);
  assert.equal(normalizeIngredientSelection([4], 4), null);
});

test("goal progress history is server-timestamped and ignores client history", () => {
  const previous = { progress: 20, history: [{ progress: 20, changedAt: "2026-12-01T10:00:00.000Z" }] };
  const next = { progress: 60, history: [{ progress: 100, changedAt: "forged" }] };
  const saved = recordGoalProgressChange(previous, next, "2026-12-10T12:00:00.000Z");
  assert.deepEqual(saved.history, [previous.history[0], { progress: 60, changedAt: "2026-12-10T12:00:00.000Z" }]);
  assert.equal(recordGoalProgressChange({}, { progress: 0, history: [{ progress: 100, changedAt: "forged" }] }).history, undefined);
});

test("habit progress reports scheduled streaks for each partner independently", () => {
  const completions = [
    { habitId: "h1", userId: "u1", completionDate: "2026-12-08" },
    { habitId: "h1", userId: "u1", completionDate: "2026-12-09" },
    { habitId: "h1", userId: "u1", completionDate: "2026-12-10" },
    { habitId: "h1", userId: "u2", completionDate: "2026-12-09" },
  ];
  assert.equal(summarizeHabitProgress(completions, "h1", "u1", "daily", [], "2026-12-10").streak, 3);
  assert.equal(summarizeHabitProgress(completions, "h1", "u2", "daily", [], "2026-12-10").streak, 1);
  assert.equal(summarizeHabitProgress(completions, "h1", "u1", "weekdays", [], "2026-12-10").expectedLast30, 22);
  const weekly = [
    { habitId: "h2", userId: "u1", completionDate: "2026-12-07" },
    { habitId: "h2", userId: "u1", completionDate: "2026-11-30" },
  ];
  assert.equal(summarizeHabitProgress(weekly, "h2", "u1", "weekly", [], "2026-12-10").streak, 2);
});

test("collection migration is additive, repeatable, and pair-scopes new records", () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS couple_shopping_lists/u);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS couple_task_lists/u);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS couple_habit_completions/u);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS shopping_list_id/u);
  assert.match(migration, /couple_entries_shopping_list_scope_fk/u);
  assert.match(migration, /couple_entries_task_list_scope_fk/u);
  assert.match(migration, /FOREIGN KEY \(couple_id, habit_id\)[\s\S]*REFERENCES couple_entries\(couple_id, id\)/u);
  assert.match(migration, /FOREIGN KEY \(couple_id, user_id\)[\s\S]*REFERENCES couple_members\(couple_id, user_id\)/u);
  assert.match(migration, /UNIQUE \(habit_id, user_id, completion_date\)/u);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY[\s\S]*FORCE ROW LEVEL SECURITY/u);
  assert.match(migration, /two_couple_shopping_lists_access/u);
  assert.match(migration, /ALTER TABLE couple_task_lists ENABLE ROW LEVEL SECURITY/u);
  assert.match(migration, /ALTER TABLE couple_task_lists FORCE ROW LEVEL SECURITY/u);
  assert.match(migration, /two_couple_task_lists_access/u);
  assert.match(migration, /two_couple_habit_completions_insert/u);
  assert.match(migration, /INSERT INTO couple_shopping_lists[\s\S]*ON CONFLICT DO NOTHING/u);
  assert.match(migration, /UPDATE couple_entries AS entry[\s\S]*shopping_list_id IS NULL/u);
  assert.match(migration, /UPDATE couple_entries AS entry[\s\S]*task_list_id IS NULL/u);
  assert.doesNotMatch(migration, /\b(DROP TABLE|TRUNCATE|DELETE FROM)\b/iu);
  for (const object of ["couple_shopping_lists", "couple_habit_completions", "shopping_list_id", "two_couple_habit_completions_delete"]) assert.ok(schema.includes(object), `schema missing ${object}`);
});

test("shopping list API serializes pair writes and requires explicit consent to delete items", async () => {
  assert.match(listsApi, /isSameOriginRequest/u);
  assert.match(listsApi, /SELECT id FROM couples WHERE id=\$1 FOR UPDATE/u);
  assert.match(listsApi, /lower\(name\)=lower\(\$2\)/u);
  assert.match(listsApi, /SELECT COUNT\(\*\)::integer AS count FROM couple_entries/u);
  assert.ok(listsApi.includes('searchParams.get("deleteItems") === "1"'));
  assert.ok(listsApi.includes("if (!deleteItems && Number(count.rows[0]?.count) > 0)"));
  const server = await readFile(new URL("../src/lib/shopping-server.ts",import.meta.url),"utf8");
  assert.match(server,/if \(deleteItems\)[\s\S]*DELETE FROM couple_entries WHERE couple_id=\$1 AND shopping_list_id=\$2[\s\S]*collection_category='shopping'[\s\S]*DELETE FROM couple_shopping_lists WHERE couple_id=\$1 AND id=\$2/u);
  assert.match(listsApi, /Сначала переместите или удалите товары/u);
  assert.match(listsApi, /WHERE couple_id=\$1 AND id=\$2/u);
  assert.match(listsApi, /Cache-Control.*no-store/u);
  assert.match(taskListsApi, /SELECT COUNT\(\*\)::integer AS count FROM couple_entries/u);
  assert.match(taskListsApi, /if \(Number\(count\.rows\[0\]\?\.count\) > 0\)/u);
});

test("entry API scopes list operations and habit logs to the active couple and user", () => {
  assert.match(entriesApi, /LEFT JOIN couple_shopping_lists shopping_list ON shopping_list\.id=entry\.shopping_list_id AND shopping_list\.couple_id=entry\.couple_id/u);
  assert.match(entriesApi, /action === "transfer-ingredients"[\s\S]*normalizeIngredientSelection/u);
  assert.match(entriesApi, /FROM couple_shopping_lists WHERE couple_id=\$1 AND id=\$2 FOR KEY SHARE/u);
  assert.match(entriesApi, /ingredientIndexes/u);
  assert.match(entriesApi, /action === "toggle-habit-completion"/u);
  assert.match(entriesApi, /SELECT details FROM couple_entries WHERE id=\$1 AND couple_id=\$2 AND kind='habit' FOR UPDATE/u);
  assert.match(entriesApi, /user_id=\$2 AND completion_date=\$3::date/u);
  assert.match(entriesApi, /ON CONFLICT \(habit_id,user_id,completion_date\) DO NOTHING/u);
  assert.match(entriesApi, /recordGoalProgressChange/u);
  assert.match(entriesApi, /shopping_list_id = CASE WHEN \$9::text='shopping'/u);
  assert.match(entriesApi, /task_list_id = CASE WHEN \$9::text='task'/u);
  assert.match(entriesApi, /LEFT JOIN couple_task_lists task_list ON task_list\.id=entry\.task_list_id AND task_list\.couple_id=entry\.couple_id/u);
});

test("module UI exposes focused workflows for purchases, photos, links, places, goals and habits", () => {
  for (const phrase of ["Создать список", "Очистить купленное", "Перенести выбранное", "Избранное", "Открыть адрес на карте", "Открыть ссылку", "Прогресс цели", "История прогресса", "Отметить выполнение", "Список задач"]) assert.ok(entriesUi.includes(phrase), `missing UI flow: ${phrase}`);
  assert.match(entriesUi, /target="_blank" rel="noopener noreferrer"/u);
  assert.match(entriesUi, /two:navigate.*tab: "memories", photoId/u);
  assert.match(photosUi, /Связать с местом или рецептом/u);
  assert.match(entriesApi, /entry\.shopping_list_id AS "shoppingListId"/u);
  assert.match(schemaChecker, /couple_habit_completions/u);
  assert.match(stagingChecker, /couple_shopping_lists\.two_couple_shopping_lists_access/u);
  assert.match(stagingChecker, /couple_task_lists\.two_couple_task_lists_access/u);
  assert.match(stagingChecker, /couple_task_lists_name_ci_unique/u);
  assert.match(stagingChecker, /couple_entries_task_list_order_idx/u);
  assert.match(schemaChecker, /couple_entries_task_list_order_idx/u);
  assert.match(schemaChecker, /two_couple_task_lists_access/u);
  assert.match(entriesUi, /Название нового списка задач/u);
  assert.match(entriesUi, /Изменено \{new Date\(entry\.updatedAt\)\.toLocaleString/u);
});
