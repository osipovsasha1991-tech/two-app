const GENDERS = new Set(["woman", "man", "non_binary", "unspecified"]);
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/u;

function normalizedOptionalText(value, maxLength) {
  if (value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (text.length > maxLength) return undefined;
  return text || null;
}

export function normalizeProfilePatch(input, today = new Date().toISOString().slice(0, 10)) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "Проверьте данные профиля." };
  const updates = {};
  if (Object.hasOwn(input, "displayName")) {
    const value = normalizedOptionalText(input.displayName, 60);
    if (value === undefined) return { error: "Имя должно быть не длиннее 60 символов." };
    updates.display_name = value;
  }
  if (Object.hasOwn(input, "birthday")) {
    const value = input.birthday;
    if (value === null || value === "") updates.birthday = null;
    else {
      const parsed = typeof value === "string" && DATE_ONLY.test(value) ? new Date(`${value}T00:00:00.000Z`) : null;
      if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value || value > today) {
      return { error: "Укажите корректную дату рождения не позднее сегодняшнего дня." };
      }
      updates.birthday = value;
    }
  }
  if (Object.hasOwn(input, "birthdayVisibility")) {
    if (input.birthdayVisibility !== "private" && input.birthdayVisibility !== "partner") return { error: "Выберите, кому показывать дату рождения." };
    updates.birthday_visibility = input.birthdayVisibility;
  }
  if (Object.hasOwn(input, "gender")) {
    const value = input.gender === "" ? null : input.gender;
    if (value !== null && (typeof value !== "string" || !GENDERS.has(value))) return { error: "Выберите значение из списка." };
    updates.gender = value;
  }
  if (Object.hasOwn(input, "city")) {
    const value = normalizedOptionalText(input.city, 120);
    if (value === undefined) return { error: "Название города должно быть не длиннее 120 символов." };
    updates.city = value;
  }
  if (!Object.keys(updates).length) return { error: "Нет данных для сохранения." };
  return { updates };
}

export function buildProfileUpsert(userId, updates) {
  const allowedColumns = ["display_name", "birthday", "birthday_visibility", "gender", "city"];
  const columns = allowedColumns.filter((column) => Object.hasOwn(updates, column));
  if (!columns.length) throw new TypeError("Profile update is empty.");
  const values = [userId, ...columns.map((column) => updates[column])];
  const fields = ["user_id", ...columns];
  const placeholders = values.map((_, index) => `$${index + 1}`);
  const updateSet = columns.map((column) => `${column} = EXCLUDED.${column}`);
  updateSet.push("updated_at = NOW()");
  return {
    sql: `INSERT INTO profiles (${fields.join(", ")}) VALUES (${placeholders.join(", ")}) ON CONFLICT (user_id) DO UPDATE SET ${updateSet.join(", ")} RETURNING user_id, display_name, birthday, birthday_visibility, gender, city`,
    values,
  };
}
