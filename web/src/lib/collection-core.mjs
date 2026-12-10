export const COLLECTION_CATEGORIES = Object.freeze([
  "recipe",
  "travel",
  "shopping",
  "date_idea",
  "media",
  "task",
  "goal",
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
        (input.purchased !== undefined && typeof input.purchased !== "boolean")) return { error: "Проверьте товар, список и стоимость." };
    details.purchased = input.purchased === true;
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
  } else if (category === "task" || category === "goal") {
    if (!copyDate("dueDate") || !copyText("priority", 16, "normal") || !["low", "normal", "high"].includes(details.priority) ||
        !copyText("assignee", 36, "both") || (details.assignee !== "both" && !UUID.test(details.assignee)) ||
        !["open", "in_progress", "done"].includes(input.status ?? "open")) return { error: "Проверьте срок, приоритет, ответственного и статус." };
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
