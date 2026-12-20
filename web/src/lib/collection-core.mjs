import { watchSettings } from "./ozon-price.mjs";

export const COLLECTION_CATEGORIES = Object.freeze([
  "recipe",
  "travel",
  "shopping",
  "date_idea",
  "media",
  "task",
  "goal",
  "place",
  "link",
  "custom",
  "other",
]);

const COLLECTION_CATEGORY_SET = new Set(COLLECTION_CATEGORIES);

export function normalizeCollectionCategory(value) {
  if (value === undefined || value === null || value === "") return "date_idea";
  return typeof value === "string" && COLLECTION_CATEGORY_SET.has(value) ? value : null;
}

export function isCollectionCategory(value) {
  return typeof value === "string" && COLLECTION_CATEGORY_SET.has(value);
}

export function normalizeCollectionOrder(value) {
  if (!Number.isInteger(value) || value < -1000000 || value > 1000000) return null;
  return value;
}

export function normalizeCollectionFilter(value) {
  if (value === null || value === undefined || value === "") return "all";
  return isCollectionCategory(value) ? value : null;
}

const MAX_DETAILS_BYTES = 12 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function boundedText(value, maxLength, fallback = "") {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") return null;
  const result = value.trim();
  return result.length <= maxLength ? result : null;
}

function dateOnly(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return undefined;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : undefined;
}

function listOfText(value, maxCount, maxLength) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maxCount) return null;
  const result = value.map((item) => boundedText(item, maxLength));
  return result.some((item) => item === null || !item) ? null : result;
}

function integerValue(value, minimum, maximum, fallback = null) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : undefined;
}

function normalizeBool(value, fallback = false) {
  return value === undefined ? fallback : typeof value === "boolean" ? value : null;
}

function safeHttpUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.toString() : null;
  } catch { return null; }
}

/** Validates and projects category-specific collection data onto a small JSONB contract. */
export function normalizeCollectionDetails(category, value = {}) {
  if (!isCollectionCategory(category) || !value || typeof value !== "object" || Array.isArray(value)) {
    return { error: "Проверьте дополнительные поля записи." };
  }
  const input = value;
  const details = {};
  const copyText = (key, maxLength, fallback = "") => {
    const result = boundedText(input[key], maxLength, fallback);
    if (result === null) return false;
    if (result) details[key] = result;
    return true;
  };
  const copyDate = (key) => {
    const result = dateOnly(input[key]);
    if (result === undefined) return false;
    if (result) details[key] = result;
    return true;
  };
  const copyTextList = (key, count, length) => {
    const result = listOfText(input[key], count, length);
    if (!result) return false;
    if (result.length) details[key] = result;
    return true;
  };
  const copyMoney = (key) => {
    if (input[key] === undefined || input[key] === null || input[key] === "") return true;
    const amount = typeof input[key] === "number" ? input[key] : Number(input[key]);
    if (!Number.isFinite(amount) || amount < 0 || amount > 1000000000) return false;
    details[key] = Math.round(amount * 100) / 100;
    return true;
  };
  const copyCurrency = () => {
    const currency = input.currency === undefined || input.currency === "" ? "RUB" : input.currency;
    if (typeof currency !== "string" || !/^[A-Z]{3}$/u.test(currency)) return false;
    details.currency = currency;
    return true;
  };

  if (category === "recipe") {
    if (!Array.isArray(input.ingredients ?? []) || (input.ingredients ?? []).length > 80) return { error: "В рецепте может быть не больше 80 ингредиентов." };
    const ingredients = (input.ingredients ?? []).map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return null;
      const name = boundedText(item.name, 120);
      const quantity = boundedText(item.quantity, 40);
      const unit = boundedText(item.unit, 30);
      return name && quantity !== null && unit !== null ? { name, quantity, unit } : null;
    });
    if (ingredients.some((item) => !item)) return { error: "Проверьте название, количество и единицы ингредиентов." };
    if (ingredients.length) details.ingredients = ingredients;
    if (!copyText("method", 6000) || !copyText("notes", 2000) || !["want", "made"].includes(input.status ?? "want")) return { error: "Проверьте рецепт и его статус." };
    const servings = integerValue(input.servings, 1, 100, 2);
    const prepMinutes = integerValue(input.prepMinutes, 0, 1440, null);
    const favorite = normalizeBool(input.favorite);
    if (servings === undefined || prepMinutes === undefined || favorite === null) return { error: "Проверьте количество порций, время и избранное." };
    details.servings = servings;
    if (prepMinutes !== null) details.prepMinutes = prepMinutes;
    details.favorite = favorite;
    if (input.steps !== undefined) {
      const steps = listOfText(input.steps, 80, 1000);
      if (!steps) return { error: "Проверьте шаги приготовления." };
      details.steps = steps;
    }
    details.status = input.status ?? "want";
  } else if (category === "travel") {
    if (!copyText("country", 100) || !copyText("city", 100) || !copyDate("startsOn") || !copyDate("endsOn") ||
        !copyTextList("places", 100, 160) || !copyTextList("hotels", 40, 160) || !copyTextList("transport", 40, 160) ||
        !copyText("notes", 3000) || !copyTextList("checklist", 100, 200) || !copyMoney("budget") || !copyCurrency()) {
      return { error: "Проверьте параметры путешествия." };
    }
    const startsOn = details.startsOn;
    const endsOn = details.endsOn;
    if (startsOn && endsOn && endsOn < startsOn) return { error: "Дата окончания путешествия должна быть не раньше начала." };
    if (input.bookingUrls !== undefined) {
      if (!Array.isArray(input.bookingUrls) || input.bookingUrls.length > 20) return { error: "Проверьте ссылки бронирования." };
      const urls = input.bookingUrls.map(safeHttpUrl);
      if (urls.some((url) => !url)) return { error: "Ссылки бронирования должны использовать HTTP или HTTPS." };
      details.bookingUrls = urls;
    }
  } else if (category === "shopping") {
    if (!copyText("listName", 100, "Покупки") || !copyText("quantity", 40) || !copyText("unit", 30) ||
        !copyText("productCategory", 80) || !copyMoney("price") || !copyCurrency() ||
        !copyDate("purchaseDate") || !copyText("store", 120) ||
        (input.purchased !== undefined && typeof input.purchased !== "boolean")) return { error: "Проверьте товар, список и стоимость." };
    const watch = watchSettings(input);
    if (watch.error) return { error: watch.error };
    Object.assign(details, watch);
    details.purchased = input.purchased === true;
    if (input.shoppingListId !== undefined && input.shoppingListId !== null && input.shoppingListId !== "") {
      if (!UUID.test(input.shoppingListId)) return { error: "Выберите список покупок." };
      details.shoppingListId = input.shoppingListId;
    }
    if (input.sourceRecipeId !== undefined || input.sourceIngredientIndex !== undefined) {
      if (!UUID.test(input.sourceRecipeId) || !Number.isInteger(input.sourceIngredientIndex) || input.sourceIngredientIndex < 0 || input.sourceIngredientIndex >= 80) return { error: "Источник ингредиента некорректен." };
      details.sourceRecipeId = input.sourceRecipeId;
      details.sourceIngredientIndex = input.sourceIngredientIndex;
    }
  } else if (category === "media") {
    if (!copyText("mediaStatus", 20, "want") || !["want", "watching", "watched"].includes(details.mediaStatus)) return { error: "Проверьте статус просмотра." };
    if (input.ratings !== undefined) {
      if (!input.ratings || typeof input.ratings !== "object" || Array.isArray(input.ratings)) return { error: "Проверьте оценки участников." };
      const ratings = {};
      for (const [userId, rating] of Object.entries(input.ratings)) {
        if (!UUID.test(userId) || !Number.isInteger(rating) || rating < 1 || rating > 5) return { error: "Оценка должна быть целым числом от 1 до 5." };
        ratings[userId] = rating;
      }
      if (Object.keys(ratings).length > 2) return { error: "Можно сохранить оценки двух участников." };
      details.ratings = ratings;
    }
  } else if (category === "date_idea") {
    if (!copyText("location", 240) || !copyMoney("estimatedCost") || !copyCurrency()) return { error: "Проверьте место и стоимость идеи." };
  } else if (category === "place") {
    if (!copyText("placeCategory", 80, "Другое") || !copyText("address", 300) || !copyText("status", 20, "want") || !["want", "visited"].includes(details.status)) return { error: "Проверьте место, адрес и статус посещения." };
    const favorite = normalizeBool(input.favorite);
    if (favorite === null) return { error: "Проверьте отметку избранного." };
    details.favorite = favorite;
  } else if (category === "link") {
    if (!copyText("linkCategory", 80, "Другое")) return { error: "Проверьте категорию ссылки." };
  } else if (category === "task" || category === "goal") {
    if (!copyDate("dueDate") || !copyText("priority", 16, "normal") || !["low", "normal", "high"].includes(details.priority) ||
        !copyText("assignee", 36, "both") || (details.assignee !== "both" && !UUID.test(details.assignee)) ||
        !["open", "in_progress", "done"].includes(input.status ?? "open") || (category === "task" && (!copyText("listName", 80, "Задачи") || (input.taskListId !== undefined && input.taskListId !== null && input.taskListId !== "" && !UUID.test(input.taskListId))))) return { error: "Проверьте срок, приоритет, ответственного и статус." };
    if (category === "task") {
      const reminderDaysBefore = integerValue(input.reminderDaysBefore, 0, 7, 0);
      if (reminderDaysBefore === undefined || ![0, 1, 3, 7].includes(reminderDaysBefore)) return { error: "Выберите напоминание: в день срока, за 1, 3 или 7 дней." };
      if (reminderDaysBefore) details.reminderDaysBefore = reminderDaysBefore;
    }
    if (category === "task" && typeof input.taskListId === "string" && UUID.test(input.taskListId)) details.taskListId = input.taskListId;
    details.status = input.status ?? "open";
    const checklist = input.checklist ?? [];
    if (!Array.isArray(checklist) || checklist.length > 100 || checklist.some((item) => !item || typeof item !== "object" || Array.isArray(item) || !boundedText(item.text, 200) || (item.done !== undefined && typeof item.done !== "boolean"))) return { error: "Проверьте пункты чек-листа." };
    if (checklist.length) details.checklist = checklist.map((item) => ({ text: item.text.trim(), done: item.done === true }));
  } else if (category === "custom") {
    if (!copyText("customCategory", 80) || !details.customCategory) return { error: "Укажите название пользовательской категории." };
  }

  if (new TextEncoder().encode(JSON.stringify(details)).length > MAX_DETAILS_BYTES) return { error: "Дополнительные данные записи слишком велики." };
  return { details };
}

/** Validates details for the note, goal and habit modules backed by couple_entries. */
export function normalizeSharedEntryDetails(kind, value = {}) {
  if (!["note", "goal", "habit"].includes(kind) || !value || typeof value !== "object" || Array.isArray(value)) {
    return { error: "Проверьте дополнительные поля записи." };
  }
  const input = value;
  const details = {};
  const copyText = (key, maxLength, fallback = "") => {
    const result = boundedText(input[key], maxLength, fallback);
    if (result === null) return false;
    if (result) details[key] = result;
    return true;
  };
  if (kind === "note") {
    if (!copyText("category", 80, "Общее")) return { error: "Проверьте категорию заметки." };
    const pinned = normalizeBool(input.pinned);
    if (pinned === null) return { error: "Проверьте закрепление заметки." };
    details.pinned = pinned;
  } else if (kind === "goal") {
    const startsOn = dateOnly(input.startsOn);
    const dueDate = dateOnly(input.dueDate);
    const progress = integerValue(input.progress, 0, 100, 0);
    if (startsOn === undefined || dueDate === undefined || progress === undefined || (startsOn && dueDate && dueDate < startsOn)) return { error: "Проверьте даты и прогресс цели." };
    if (startsOn) details.startsOn = startsOn;
    if (dueDate) details.dueDate = dueDate;
    details.progress = progress;
    if (input.milestones !== undefined) {
      if (!Array.isArray(input.milestones) || input.milestones.length > 50 || input.milestones.some((item) => !item || typeof item !== "object" || Array.isArray(item) || !boundedText(item.text, 200) || (item.done !== undefined && typeof item.done !== "boolean"))) return { error: "Проверьте этапы цели." };
      details.milestones = input.milestones.map((item) => ({ text: item.text.trim(), done: item.done === true }));
    }
    if (input.history !== undefined) {
      if (!Array.isArray(input.history) || input.history.length > 100 || input.history.some((item) => !item || typeof item !== "object" || !Number.isInteger(item.progress) || item.progress < 0 || item.progress > 100 || typeof item.changedAt !== "string" || !Number.isFinite(Date.parse(item.changedAt)))) return { error: "История прогресса цели некорректна." };
      details.history = input.history.map((item) => ({ progress: item.progress, changedAt: new Date(item.changedAt).toISOString() }));
    }
  } else {
    if (!copyText("frequency", 20, "daily") || !["daily", "weekdays", "weekly", "custom"].includes(details.frequency)) return { error: "Выберите периодичность привычки." };
    const startDate = dateOnly(input.startDate);
    if (startDate === undefined) return { error: "Укажите корректную дату начала привычки." };
    if (startDate) details.startDate = startDate;
    if (input.customDays !== undefined) {
      if (!Array.isArray(input.customDays) || input.customDays.length > 7 || input.customDays.some((day) => !Number.isInteger(day) || day < 0 || day > 6) || new Set(input.customDays).size !== input.customDays.length) return { error: "Выберите дни привычки от понедельника до воскресенья." };
      details.customDays = input.customDays;
    }
    if (details.frequency === "custom" && !details.customDays?.length) return { error: "Для своего расписания выберите хотя бы один день." };
  }
  if (new TextEncoder().encode(JSON.stringify(details)).length > MAX_DETAILS_BYTES) return { error: "Дополнительные данные записи слишком велики." };
  return { details };
}

/** Adds a server-timestamped progress point while keeping the bounded goal history. */
export function recordGoalProgressChange(previousDetails, nextDetails, changedAt = new Date().toISOString()) {
  const previous = previousDetails && typeof previousDetails === "object" ? previousDetails : {};
  const next = nextDetails && typeof nextDetails === "object" ? nextDetails : {};
  const oldProgress = Number.isInteger(previous.progress) ? previous.progress : 0;
  const newProgress = Number.isInteger(next.progress) ? next.progress : 0;
  const history = Array.isArray(previous.history)
    ? previous.history.filter((item) => item && Number.isInteger(item.progress) && typeof item.changedAt === "string" && Number.isFinite(Date.parse(item.changedAt)))
    : [];
  if (oldProgress !== newProgress) {
    history.push({ progress: newProgress, changedAt: new Date(changedAt).toISOString() });
  }
  const safeNext = { ...next };
  delete safeNext.history;
  return { ...safeNext, ...(history.length ? { history: history.slice(-100) } : {}) };
}

/** Validates the original ingredient positions selected for a recipe transfer. */
export function normalizeIngredientSelection(value, ingredientCount) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 80 || !Number.isInteger(ingredientCount) || ingredientCount < 1 || ingredientCount > 80) return null;
  if (value.some((index) => !Number.isInteger(index) || index < 0 || index >= ingredientCount) || new Set(value).size !== value.length) return null;
  return [...value].sort((left, right) => left - right);
}

/** Summarizes one user's scheduled habit streak and a trailing 30-day rate. */
export function summarizeHabitProgress(completions, habitId, userId, frequency = "daily", customDays = [], today = new Date().toISOString().slice(0, 10)) {
  if (!Array.isArray(completions) || typeof habitId !== "string" || typeof userId !== "string" || !dateOnly(today)) return { streak: 0, completedLast30: 0, expectedLast30: 0, total: 0, lastCompleted: null };
  const dates = new Set(completions.filter((item) => item?.habitId === habitId && item?.userId === userId && dateOnly(item?.completionDate)).map((item) => item.completionDate));
  const lastCompleted = [...dates].sort().at(-1) ?? null;
  if (frequency === "weekly") {
    const weekStart = (date) => {
      const start = new Date(date);
      start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
      return start.toISOString().slice(0, 10);
    };
    const completedWeeks = new Set([...dates].map((date) => weekStart(new Date(`${date}T00:00:00.000Z`))));
    const todayDate = new Date(`${today}T00:00:00.000Z`);
    const currentWeek = weekStart(todayDate);
    let cursor = new Date(`${currentWeek}T00:00:00.000Z`);
    if (!completedWeeks.has(currentWeek)) cursor.setUTCDate(cursor.getUTCDate() - 7);
    let streak = 0;
    for (let checked = 0; checked < 366; checked += 1) {
      if (!completedWeeks.has(cursor.toISOString().slice(0, 10))) break;
      streak += 1;
      cursor.setUTCDate(cursor.getUTCDate() - 7);
    }
    let expectedLast30 = 0;
    let completedLast30 = 0;
    for (let offset = 0; offset < 30; offset += 7) {
      const date = new Date(`${today}T00:00:00.000Z`);
      date.setUTCDate(date.getUTCDate() - offset);
      expectedLast30 += 1;
      if (completedWeeks.has(weekStart(date))) completedLast30 += 1;
    }
    return { streak, completedLast30, expectedLast30, total: dates.size, lastCompleted };
  }
  const selectedDays = new Set(Array.isArray(customDays) ? customDays : []);
  const scheduled = (date) => frequency === "daily" || (frequency === "weekdays" && date.getUTCDay() >= 1 && date.getUTCDay() <= 5) ||
    (frequency === "custom" && selectedDays.has(date.getUTCDay())) || (frequency === "weekly" && date.getUTCDay() === 0);
  let expectedLast30 = 0;
  let completedLast30 = 0;
  for (let offset = 0; offset < 30; offset += 1) {
    const date = new Date(`${today}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() - offset);
    const key = date.toISOString().slice(0, 10);
    if (scheduled(date)) {
      expectedLast30 += 1;
      if (dates.has(key)) completedLast30 += 1;
    }
  }
  let cursor = new Date(`${today}T00:00:00.000Z`);
  if (scheduled(cursor) && !dates.has(today)) cursor.setUTCDate(cursor.getUTCDate() - 1);
  let streak = 0;
  for (let checked = 0; checked < 366; checked += 1) {
    const key = cursor.toISOString().slice(0, 10);
    if (scheduled(cursor)) {
      if (!dates.has(key)) break;
      streak += 1;
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return { streak, completedLast30, expectedLast30, total: dates.size, lastCompleted };
}
