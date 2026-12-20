import { restorePrices, rubles } from "@/lib/ozon-price.mjs";
import { savePrice } from "@/lib/shopping-prices";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { normalizeCollectionCategory, normalizeCollectionDetails, normalizeCollectionFilter, normalizeCollectionOrder, normalizeSharedEntryDetails, normalizeIngredientSelection, recordGoalProgressChange } from "@/lib/collection-core.mjs";
import { isValidIanaTimeZone } from "@/lib/calendar-core.mjs";

const ENTRY_KINDS = new Set(["plan", "memory", "collection", "note", "goal", "habit"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type CollectionDetails = Record<string, unknown> & { ingredients?: Array<{ name: string; quantity: string; unit: string }>; assignee?: string; ratings?: Record<string, number>; checklist?: Array<{ text: string; done: boolean }> };
type CollectionDetailsResult = { details: CollectionDetails; error?: string };

function normalizeDetails(category: string | null, value: unknown): CollectionDetailsResult {
  const result = normalizeCollectionDetails(category, value);
  return { details: result.details ?? {}, error: result.error };
}

function normalizeSharedDetails(kind: "note" | "goal" | "habit", value: unknown): CollectionDetailsResult {
  const result = normalizeSharedEntryDetails(kind, value);
  return { details: result.details ?? {}, error: result.error };
}

async function getMembership() {
  const user = await getCurrentUser();
  if (!user) return { response: NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 }) };

  const result = await db.query(
    "SELECT couple_id FROM couple_members WHERE user_id = $1 LIMIT 1",
    [user.id]
  );
  if (!result.rows[0]) return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403 }) };

  return { user, coupleId: result.rows[0].couple_id as string };
}

async function beginMembershipTransaction(userId: string) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const membership = await client.query("SELECT couple_id, role FROM couple_members WHERE user_id = $1 LIMIT 1", [userId]);
    const coupleId = membership.rows[0]?.couple_id as string | undefined;
    if (!coupleId) {
      await client.query("ROLLBACK");
      client.release();
      return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403 }) };
    }
    await client.query("SELECT id FROM couples WHERE id = $1 FOR UPDATE", [coupleId]);
    // Same transaction lock as join/leave. RLS permits membership row locks only for owners.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))", [coupleId]);
    const stillMember = await client.query(
      membership.rows[0].role === "owner"
        ? "SELECT 1 FROM couple_members WHERE user_id = $1 AND couple_id = $2 FOR UPDATE"
        : "SELECT 1 FROM couple_members WHERE user_id=$1 AND couple_id=$2 AND role='member'",
      [userId, coupleId]
    );
    if (!stillMember.rowCount) {
      await client.query("ROLLBACK");
      client.release();
      return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403 }) };
    }
    return { client, coupleId };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { client.release(true); throw error; }
    client.release();
    throw error;
  }
}

async function allowRequest(userId: string, operation: "read" | "write") {
  const globalLimit = operation === "read" ? 10000 : 3000;
  const userLimit = operation === "read" ? 600 : 120;
  if (!(await consumeRateLimit(`couple-entries:${operation}:global`, globalLimit, 3600))) return false;
  return consumeRateLimit(`couple-entries:${operation}:user:${userId}`, userLimit, 3600);
}

function parseEntry(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const input = body as Record<string, unknown>;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  if (!title || title.length > 160 || description.length > 10000) return null;

  let url: string | null = null;
  if (input.url !== undefined && input.url !== null && input.url !== "") {
    if (typeof input.url !== "string" || input.url.length > 2048) return null;
    try {
      const parsed = new URL(input.url);
      if (!(parsed.protocol === "https:" || parsed.protocol === "http:") || parsed.username || parsed.password) return null;
      url = parsed.toString();
    } catch { return null; }
  }

  let startsAt: Date | null = null;
  if (input.startsAt !== undefined && input.startsAt !== null && input.startsAt !== "") {
    if (typeof input.startsAt !== "string") return null;
    startsAt = new Date(input.startsAt);
    if (!Number.isFinite(startsAt.getTime())) return null;
  }
  if (input.completed !== undefined && typeof input.completed !== "boolean") return null;

  return { title, description, url, startsAt, completed: input.completed === true };
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const body = await readBoundedJson(request, 64 * 1024);
  return body && typeof body === "object" ? body as Record<string, unknown> : null;
}

export async function GET(request: Request) {
  try {
    const membership = await getMembership();
    if ("response" in membership) return membership.response;
    const kind = new URL(request.url).searchParams.get("kind") ?? "";
    if (!ENTRY_KINDS.has(kind)) return NextResponse.json({ error: "Неизвестный раздел." }, { status: 400 });
    const rawCategory = new URL(request.url).searchParams.get("category");
    const categoryFilter = kind === "collection" ? normalizeCollectionFilter(rawCategory) : "all";
    const params = new URL(request.url).searchParams;
    const list = params.get("shoppingListId");
    const offset = Number(params.get("offset") ?? 0);
    if (list !== null && (categoryFilter !== "shopping" || !UUID_PATTERN.test(list) ||
      !Number.isSafeInteger(offset) || offset < 0)) {
      return NextResponse.json({error:"Проверьте список покупок."},{status:400});
    }
    if (categoryFilter === null) return NextResponse.json({ error: "Выберите категорию коллекции." }, { status: 400 });
    if (!(await allowRequest(membership.user.id, "read"))) return jsonTooManyRequests();

    const result = await db.query(
      `SELECT entry.id, entry.kind, entry.title, entry.body AS description, entry.url, entry.starts_at AS "startsAt",
              entry.completed_at AS "completedAt", COALESCE(entry.collection_category, 'date_idea') AS "collectionCategory",
              entry.details,
              entry.shopping_list_id AS "shoppingListId", shopping_list.name AS "shoppingListName",
              entry.task_list_id AS "taskListId", task_list.name AS "taskListName",
              entry.calendar_event_id AS "calendarEventId", linked_event.starts_at AS "calendarEventStartsAt",
              recipe_photo.id AS "recipePhotoId",
              entry.sort_order AS "sortOrder", entry.created_at AS "createdAt", entry.updated_at AS "updatedAt"
       FROM couple_entries entry
       LEFT JOIN calendar_events linked_event ON linked_event.id = entry.calendar_event_id AND linked_event.couple_id = entry.couple_id
       LEFT JOIN couple_shopping_lists shopping_list ON shopping_list.id=entry.shopping_list_id AND shopping_list.couple_id=entry.couple_id
       LEFT JOIN couple_task_lists task_list ON task_list.id=entry.task_list_id AND task_list.couple_id=entry.couple_id
       LEFT JOIN LATERAL (SELECT photo.id FROM couple_photos photo WHERE photo.entry_id=entry.id AND photo.couple_id=entry.couple_id ORDER BY photo.created_at DESC, photo.id DESC LIMIT 1) recipe_photo ON TRUE
       WHERE entry.couple_id = $1 AND entry.kind = $2::text
         AND ($3::text IS NULL OR COALESCE(entry.collection_category, 'date_idea') = $3::text)
         AND ($4::uuid IS NULL OR entry.shopping_list_id=$4)
       ORDER BY CASE WHEN $2::text = 'note' AND entry.details->>'pinned'='true' THEN 0 END ASC NULLS LAST,
                CASE WHEN $2::text = 'plan' THEN entry.starts_at END ASC NULLS LAST,
                CASE WHEN $2::text = 'collection' THEN COALESCE(entry.collection_category, 'date_idea') END ASC NULLS LAST,
                CASE WHEN $2::text = 'collection' THEN entry.sort_order END ASC NULLS LAST, entry.created_at DESC, entry.id
       LIMIT 200 OFFSET $5::bigint`,
      [membership.coupleId, kind, categoryFilter === "all" ? null : categoryFilter, list, list ? offset : 0]
    );
    let habitCompletions: unknown[] = [];
    if (kind === "habit") {
      const completionRows = await db.query(
        `SELECT habit_id AS "habitId", user_id AS "userId", completion_date::text AS "completionDate"
         FROM couple_habit_completions WHERE couple_id=$2 AND habit_id=ANY($1::uuid[]) AND completion_date >= CURRENT_DATE - 365
         ORDER BY completion_date DESC, created_at DESC`,
        [result.rows.map((row) => row.id), membership.coupleId]
      );
      habitCompletions = completionRows.rows;
    }
    return NextResponse.json({ entries: result.rows, ...(kind === "habit" ? { habitCompletions } : {}) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Couple entries could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить записи." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const membership = await getMembership();
    if ("response" in membership) return membership.response;
    if (!(await allowRequest(membership.user.id, "write"))) return jsonTooManyRequests();

    const input = await readJsonObject(request);
    if (!input) return NextResponse.json({ error: "Проверьте введённые данные." }, { status: 400 });
    const kind = input.kind;
    const observation = input.observedPrice ? rubles(input.observedPrice) : null;
    if (input.observedPrice && !observation) return NextResponse.json({ error: "Укажите цену Ozon больше нуля с точностью до копеек." }, { status: 400 });
    const entry = parseEntry(input);
    if (typeof kind !== "string" || !ENTRY_KINDS.has(kind) || !entry) {
      return NextResponse.json({ error: "Проверьте название и описание." }, { status: 400 });
    }
    const collectionCategory = kind === "collection" ? normalizeCollectionCategory(input.collectionCategory) : null;
    const detailsResult = kind === "collection" ? normalizeDetails(collectionCategory, input.details ?? {})
      : ["note", "goal", "habit"].includes(kind) ? normalizeSharedDetails(kind as "note" | "goal" | "habit", input.details ?? {}) : { details: {} };
    const createCalendarEvent = input.createCalendarEvent === true;
    const timeZone = input.timeZone === undefined ? "UTC" : input.timeZone;
    if ((kind === "collection" && (!collectionCategory || detailsResult.error)) || (["note", "goal", "habit"].includes(kind) && detailsResult.error) || (input.createCalendarEvent !== undefined && typeof input.createCalendarEvent !== "boolean") ||
        (createCalendarEvent && !isValidIanaTimeZone(timeZone)) ||
        (createCalendarEvent && (kind !== "collection" || !entry.startsAt || entry.description.length > 5000)) ||
        (kind === "collection" && entry.startsAt && !createCalendarEvent)) {
      return NextResponse.json({ error: detailsResult.error || "Проверьте категорию и дату события." }, { status: 400 });
    }
    const completedAt = entry.completed ? new Date() : null;
    const transaction = await beginMembershipTransaction(membership.user.id);
    if ("response" in transaction) return transaction.response;
    let destroy = false;
    try {
    if (kind === "collection" && detailsResult.details.assignee && detailsResult.details.assignee !== "both") {
      const assignee = await transaction.client.query("SELECT 1 FROM couple_members WHERE couple_id=$1 AND user_id=$2", [transaction.coupleId, detailsResult.details.assignee]);
      if (!assignee.rowCount) {
        await transaction.client.query("ROLLBACK");
        return NextResponse.json({ error: "Ответственным может быть только участник вашей пары." }, { status: 400 });
      }
    }
    let shoppingListId: string | null = null;
    if (kind === "collection" && collectionCategory === "shopping") {
      const requestedId = typeof detailsResult.details.shoppingListId === "string" ? detailsResult.details.shoppingListId : null;
      let list;
      if (requestedId) {
        const found = await transaction.client.query("SELECT id,name FROM couple_shopping_lists WHERE couple_id=$1 AND id=$2 FOR KEY SHARE", [transaction.coupleId, requestedId]);
        list = found.rows[0];
      } else {
        const listName = String(detailsResult.details.listName || "Покупки").slice(0, 100);
        await transaction.client.query("INSERT INTO couple_shopping_lists (couple_id,name,created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [transaction.coupleId, listName, membership.user.id]);
        const found = await transaction.client.query("SELECT id,name FROM couple_shopping_lists WHERE couple_id=$1 AND lower(name)=lower($2) LIMIT 1", [transaction.coupleId, listName]);
        list = found.rows[0];
      }
      if (!list) {
        await transaction.client.query("ROLLBACK");
        return NextResponse.json({ error: "Выберите список покупок вашей пары." }, { status: 400 });
      }
      shoppingListId = String(list.id);
      const normalized = normalizeDetails("shopping", { ...detailsResult.details, shoppingListId, listName: list.name });
      if (normalized.error) throw new Error("shopping_list_details_invalid");
      detailsResult.details = normalized.details ?? {};
    }
    let taskListId: string | null = null;
    if (kind === "collection" && collectionCategory === "task") {
      const requestedId = typeof detailsResult.details.taskListId === "string" ? detailsResult.details.taskListId : null;
      let list;
      if (requestedId) {
        const found = await transaction.client.query("SELECT id,name FROM couple_task_lists WHERE couple_id=$1 AND id=$2 FOR KEY SHARE", [transaction.coupleId, requestedId]);
        list = found.rows[0];
      } else {
        const listName = String(detailsResult.details.listName || "Задачи").slice(0, 100);
        await transaction.client.query("INSERT INTO couple_task_lists (couple_id,name,created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [transaction.coupleId, listName, membership.user.id]);
        const found = await transaction.client.query("SELECT id,name FROM couple_task_lists WHERE couple_id=$1 AND lower(name)=lower($2) LIMIT 1", [transaction.coupleId, listName]);
        list = found.rows[0];
      }
      if (!list) {
        await transaction.client.query("ROLLBACK");
        return NextResponse.json({ error: "Выберите список задач вашей пары." }, { status: 400 });
      }
      taskListId = String(list.id);
      const normalized = normalizeDetails("task", { ...detailsResult.details, taskListId, listName: list.name });
      if (normalized.error) throw new Error("task_list_details_invalid");
      detailsResult.details = normalized.details ?? {};
    }
    const result = await transaction.client.query(
      `INSERT INTO couple_entries (couple_id, kind, title, body, url, starts_at, completed_at, collection_category, details, sort_order, shopping_list_id, task_list_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, CASE WHEN $2::text = 'collection' THEN
         COALESCE((SELECT MAX(sort_order) + 1 FROM couple_entries WHERE couple_id = $1 AND kind = 'collection'
                   AND COALESCE(collection_category, 'date_idea') = $8::text), 0) ELSE 0 END, $10, $11, $12)
       RETURNING id, kind, title, body AS description, url, starts_at AS "startsAt",
                 completed_at AS "completedAt", collection_category AS "collectionCategory",
                 details, shopping_list_id AS "shoppingListId", task_list_id AS "taskListId",
                 calendar_event_id AS "calendarEventId", sort_order AS "sortOrder",
                 created_at AS "createdAt", updated_at AS "updatedAt"`,
      [transaction.coupleId, kind, entry.title, entry.description, entry.url, entry.startsAt, completedAt, collectionCategory, JSON.stringify(detailsResult.details), shoppingListId, taskListId, membership.user.id]
    );
    if (createCalendarEvent) {
      const event = await transaction.client.query(
        `INSERT INTO calendar_events
          (owner_user_id, couple_id, title, description, category, starts_at, url, time_zone, visibility, created_by)
         VALUES (NULL, $1, $2, $3, $4, $5::timestamptz, $6, $7, 'partner', $8)
         RETURNING id`,
        [transaction.coupleId, entry.title, entry.description, collectionCategory, entry.startsAt, entry.url, timeZone, membership.user.id]
      );
      const linked = await transaction.client.query(
        `UPDATE couple_entries SET calendar_event_id = $3, updated_at = NOW()
         WHERE id = $1 AND couple_id = $2
          RETURNING id, kind, title, body AS description, url, starts_at AS "startsAt",
                   completed_at AS "completedAt", collection_category AS "collectionCategory",
                   details, shopping_list_id AS "shoppingListId", task_list_id AS "taskListId",
                   calendar_event_id AS "calendarEventId", sort_order AS "sortOrder",
                   created_at AS "createdAt", updated_at AS "updatedAt"`,
        [result.rows[0].id, transaction.coupleId, event.rows[0].id]
      );
      result.rows[0] = linked.rows[0];
    }
    if (shoppingListId && observation && !entry.completed) await savePrice(transaction.client, result.rows[0], observation, "manual");
    await transaction.client.query("COMMIT");
    return NextResponse.json({ entry: result.rows[0] }, { status: 201, headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
      throw error;
    } finally { transaction.client.release(destroy); }
  } catch {
    console.error("Couple entry could not be created.");
    return NextResponse.json({ error: "Не удалось сохранить запись." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const membership = await getMembership();
    if ("response" in membership) return membership.response;
    if (!(await allowRequest(membership.user.id, "write"))) return jsonTooManyRequests();
    const input = await readJsonObject(request);
    if (!input) return NextResponse.json({ error: "Проверьте введённые данные." }, { status: 400 });
    const id = typeof input.id === "string" ? input.id : "";
    if (input.action === "transfer-ingredients") {
      const requestedListId = typeof input.shoppingListId === "string" ? input.shoppingListId : "";
      if (!UUID_PATTERN.test(id) || !UUID_PATTERN.test(requestedListId)) return NextResponse.json({ error: "Выберите рецепт и список покупок." }, { status: 400 });
      const transaction = await beginMembershipTransaction(membership.user.id);
      if ("response" in transaction) return transaction.response;
      let destroy = false;
      try {
        const source = await transaction.client.query(
          `SELECT title, details FROM couple_entries WHERE id=$1 AND couple_id=$2 AND kind='collection' AND collection_category='recipe' FOR UPDATE`,
          [id, transaction.coupleId]
        );
        if (!source.rowCount) {
          await transaction.client.query("ROLLBACK");
          return NextResponse.json({ error: "Рецепт не найден." }, { status: 404 });
        }
        const normalized = normalizeDetails("recipe", source.rows[0].details);
        if (normalized.error || !normalized.details?.ingredients?.length) {
          await transaction.client.query("ROLLBACK");
          return NextResponse.json({ error: "В рецепте пока нет ингредиентов для списка покупок." }, { status: 409 });
        }
        const selectedIndexes = normalizeIngredientSelection(input.ingredientIndexes, normalized.details.ingredients.length);
        if (!selectedIndexes) {
          await transaction.client.query("ROLLBACK");
          return NextResponse.json({ error: "Выберите хотя бы один ингредиент." }, { status: 400 });
        }
        const targetList = await transaction.client.query("SELECT id,name FROM couple_shopping_lists WHERE couple_id=$1 AND id=$2 FOR KEY SHARE", [transaction.coupleId, requestedListId]);
        if (!targetList.rowCount) {
          await transaction.client.query("ROLLBACK");
          return NextResponse.json({ error: "Список покупок не найден." }, { status: 404 });
        }
        const selectedIngredients = selectedIndexes.map((ingredientIndex) => ({
          ...normalized.details!.ingredients![ingredientIndex],
          source_index: ingredientIndex,
        }));
        const inserted = await transaction.client.query(
          `INSERT INTO couple_entries (couple_id, kind, title, body, collection_category, details, shopping_list_id, created_by)
           SELECT $1, 'collection', ingredient.name, '', 'shopping',
             jsonb_build_object('listName', $3::text, 'shoppingListId', $6::text, 'quantity', ingredient.quantity, 'unit', ingredient.unit, 'purchased', false, 'currency', 'RUB',
               'sourceRecipeId', $5::text, 'sourceIngredientIndex', ingredient.source_index::integer), $6, $2
           FROM jsonb_to_recordset($4::jsonb) AS ingredient(name text, quantity text, unit text, source_index integer)
           WHERE NOT EXISTS (SELECT 1 FROM couple_entries prior WHERE prior.couple_id=$1 AND prior.kind='collection' AND prior.collection_category='shopping'
             AND prior.details->>'sourceRecipeId'=$5::text AND prior.details->>'sourceIngredientIndex'=ingredient.source_index::text)
           RETURNING id`,
          [transaction.coupleId, membership.user.id, String(targetList.rows[0].name).slice(0, 100), JSON.stringify(selectedIngredients), id, requestedListId]
        );
        await transaction.client.query("COMMIT");
        return NextResponse.json({ success: true, count: inserted.rowCount ?? 0, listName: targetList.rows[0].name }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
        throw error;
      } finally { transaction.client.release(destroy); }
    }
    if (input.action === "toggle-habit-completion") {
      const completionDate = typeof input.completionDate === "string" ? input.completionDate : "";
      const timeZone = typeof input.timeZone === "string" ? input.timeZone : "";
      const validDate = /^\d{4}-\d{2}-\d{2}$/u.test(completionDate) && Number.isFinite(Date.parse(`${completionDate}T00:00:00.000Z`)) && new Date(`${completionDate}T00:00:00.000Z`).toISOString().slice(0, 10) === completionDate;
      let today = "";
      if (isValidIanaTimeZone(timeZone)) {
        const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
        const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
        today = `${values.year}-${values.month}-${values.day}`;
      }
      if (!UUID_PATTERN.test(id) || !validDate || !today || completionDate > today) return NextResponse.json({ error: "Выберите корректную дату выполнения привычки." }, { status: 400 });
      const transaction = await beginMembershipTransaction(membership.user.id);
      if ("response" in transaction) return transaction.response;
      let destroy = false;
      try {
        const habit = await transaction.client.query("SELECT details FROM couple_entries WHERE id=$1 AND couple_id=$2 AND kind='habit' FOR UPDATE", [id, transaction.coupleId]);
        if (!habit.rowCount) {
          await transaction.client.query("ROLLBACK");
          return NextResponse.json({ error: "Привычка не найдена." }, { status: 404 });
        }
        const normalized = normalizeSharedEntryDetails("habit", habit.rows[0].details);
        const startDate = typeof normalized.details?.startDate === "string" ? normalized.details.startDate : null;
        if (startDate && completionDate < startDate) {
          await transaction.client.query("ROLLBACK");
          return NextResponse.json({ error: "Нельзя отметить выполнение раньше даты начала привычки." }, { status: 400 });
        }
        const frequency = String(normalized.details?.frequency || "daily");
        const weekday = new Date(`${completionDate}T00:00:00.000Z`).getUTCDay();
        const customDays = Array.isArray(normalized.details?.customDays) ? normalized.details.customDays as number[] : [];
        const scheduled = frequency === "daily" || (frequency === "weekdays" && weekday >= 1 && weekday <= 5) || (frequency === "custom" && customDays.includes(weekday)) || frequency === "weekly";
        if (!scheduled) {
          await transaction.client.query("ROLLBACK");
          return NextResponse.json({ error: "Эта дата не входит в расписание привычки." }, { status: 400 });
        }
        const existing = await transaction.client.query("SELECT id FROM couple_habit_completions WHERE habit_id=$1 AND user_id=$2 AND completion_date=$3::date FOR UPDATE", [id, membership.user.id, completionDate]);
        let completed = false;
        if (existing.rowCount) {
          await transaction.client.query("DELETE FROM couple_habit_completions WHERE id=$1 AND couple_id=$2", [existing.rows[0].id, transaction.coupleId]);
        } else {
          if (frequency === "weekly") {
            const weekCompletion = await transaction.client.query(
              `SELECT id FROM couple_habit_completions WHERE habit_id=$1 AND user_id=$2
               AND completion_date >= date_trunc('week',$3::date)::date
               AND completion_date < date_trunc('week',$3::date)::date + 7 FOR UPDATE`, [id, membership.user.id, completionDate]
            );
            if (weekCompletion.rowCount) {
              await transaction.client.query("ROLLBACK");
              return NextResponse.json({ error: "Эта привычка уже отмечена на этой неделе." }, { status: 409 });
            }
          }
          await transaction.client.query("INSERT INTO couple_habit_completions (couple_id,habit_id,user_id,completion_date) VALUES ($1,$2,$3,$4::date) ON CONFLICT (habit_id,user_id,completion_date) DO NOTHING", [transaction.coupleId, id, membership.user.id, completionDate]);
          completed = true;
        }
        await transaction.client.query("COMMIT");
        return NextResponse.json({ success: true, completed, completionDate }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
        throw error;
      } finally { transaction.client.release(destroy); }
    }
    if (input.action === "rate-media") {
      const rating = input.rating === null ? null : typeof input.rating === "number" ? input.rating : Number.NaN;
      if (!UUID_PATTERN.test(id) || (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 5))) return NextResponse.json({ error: "Выберите оценку от 1 до 5." }, { status: 400 });
      const transaction = await beginMembershipTransaction(membership.user.id);
      if ("response" in transaction) return transaction.response;
      let destroy = false;
      try {
        const target = await transaction.client.query("SELECT details FROM couple_entries WHERE id=$1 AND couple_id=$2 AND kind='collection' AND collection_category='media' FOR UPDATE", [id, transaction.coupleId]);
        if (!target.rowCount) {
          await transaction.client.query("ROLLBACK");
          return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
        }
        const current = normalizeDetails("media", target.rows[0].details).details ?? {};
        const ratings = { ...(current.ratings ?? {}) } as Record<string, number>;
        if (rating === null) delete ratings[membership.user.id];
        else ratings[membership.user.id] = rating;
        const updated = normalizeDetails("media", { ...current, ratings });
        if (updated.error) throw new Error("media_ratings_invalid");
        await transaction.client.query("UPDATE couple_entries SET details=$3::jsonb, updated_at=NOW() WHERE id=$1 AND couple_id=$2", [id, transaction.coupleId, JSON.stringify(updated.details)]);
        await transaction.client.query("COMMIT");
        return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
        throw error;
      } finally { transaction.client.release(destroy); }
    }
    if (input.action === "toggle-checklist") {
      const index = typeof input.index === "number" ? input.index : -1;
      if (!UUID_PATTERN.test(id) || !Number.isInteger(index) || index < 0 || index >= 100) return NextResponse.json({ error: "Пункт чек-листа не найден." }, { status: 400 });
      const transaction = await beginMembershipTransaction(membership.user.id);
      if ("response" in transaction) return transaction.response;
      let destroy = false;
      try {
        const target = await transaction.client.query("SELECT collection_category, details FROM couple_entries WHERE id=$1 AND couple_id=$2 AND kind='collection' AND collection_category IN ('task','goal') FOR UPDATE", [id, transaction.coupleId]);
        if (!target.rowCount) {
          await transaction.client.query("ROLLBACK");
          return NextResponse.json({ error: "Задача не найдена." }, { status: 404 });
        }
        const normalized = normalizeDetails(target.rows[0].collection_category, target.rows[0].details);
        const checklist = normalized.details?.checklist ?? [];
        if (index >= checklist.length) {
          await transaction.client.query("ROLLBACK");
          return NextResponse.json({ error: "Пункт чек-листа не найден." }, { status: 404 });
        }
        checklist[index] = { ...checklist[index], done: !checklist[index].done };
        const status = checklist.length && checklist.every((item: { done?: boolean }) => item.done) ? "done" : checklist.some((item: { done?: boolean }) => item.done) ? "in_progress" : "open";
        const updated = normalizeDetails(target.rows[0].collection_category, { ...(normalized.details ?? {}), checklist, status });
        await transaction.client.query("UPDATE couple_entries SET details=$3::jsonb, completed_at=CASE WHEN $4::text='done' THEN COALESCE(completed_at,NOW()) ELSE NULL END, updated_at=NOW() WHERE id=$1 AND couple_id=$2", [id, transaction.coupleId, JSON.stringify(updated.details), status]);
        await transaction.client.query("COMMIT");
        return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
        throw error;
      } finally { transaction.client.release(destroy); }
    }
    if (input.action === "clear-shopping-completed") {
      const listId = input.shoppingListId === null || input.shoppingListId === undefined ? null : typeof input.shoppingListId === "string" ? input.shoppingListId : "invalid";
      if (listId === "invalid" || (listId && !UUID_PATTERN.test(listId))) return NextResponse.json({ error: "Список покупок не найден." }, { status: 400 });
      const transaction = await beginMembershipTransaction(membership.user.id);
      if ("response" in transaction) return transaction.response;
      let destroy = false;
      try {
        const deleted = await transaction.client.query(
          `DELETE FROM couple_entries WHERE couple_id=$1 AND kind='collection' AND collection_category='shopping'
             AND ($2::uuid IS NULL OR shopping_list_id=$2::uuid)
             AND (completed_at IS NOT NULL OR details->>'purchased'='true') RETURNING id`, [transaction.coupleId, listId]
        );
        await transaction.client.query("COMMIT");
        return NextResponse.json({ success: true, count: deleted.rowCount ?? 0 }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
        throw error;
      } finally { transaction.client.release(destroy); }
    }
    if (input.action === "schedule-calendar" || input.action === "unlink-calendar") {
      if (!UUID_PATTERN.test(id)) return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
      let startsAt: Date | null = null;
      if (input.action === "schedule-calendar") {
        if (typeof input.startsAt !== "string") return NextResponse.json({ error: "Выберите дату события." }, { status: 400 });
        startsAt = new Date(input.startsAt);
        if (!Number.isFinite(startsAt.getTime()) || startsAt.toISOString() !== input.startsAt) return NextResponse.json({ error: "Выберите корректную дату события." }, { status: 400 });
      }
      const timeZone = input.timeZone === undefined ? "UTC" : input.timeZone;
      if (input.action === "schedule-calendar" && !isValidIanaTimeZone(timeZone)) return NextResponse.json({ error: "Укажите корректный часовой пояс." }, { status: 400 });
      const transaction = await beginMembershipTransaction(membership.user.id);
      if ("response" in transaction) return transaction.response;
      let destroy = false;
      try {
        const target = await transaction.client.query(
          `SELECT id, title, body, url, collection_category, calendar_event_id
           FROM couple_entries WHERE id=$1 AND couple_id=$2 AND kind='collection' FOR UPDATE`, [id, transaction.coupleId]
        );
        if (!target.rowCount) {
          await transaction.client.query("ROLLBACK");
          return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
        }
        const entry = target.rows[0];
        if (input.action === "unlink-calendar") {
          await transaction.client.query(
            "UPDATE couple_entries SET calendar_event_id=NULL, updated_at=NOW() WHERE id=$1 AND couple_id=$2",
            [id, transaction.coupleId]
          );
          await transaction.client.query("COMMIT");
          return NextResponse.json({ success: true, calendarEventId: null }, { headers: { "Cache-Control": "no-store" } });
        }

        let calendarEventId = entry.calendar_event_id as string | null;
        if (calendarEventId) {
          const currentEvent = await transaction.client.query(
            `SELECT id FROM calendar_events WHERE id=$1 AND couple_id=$2 AND owner_user_id IS NULL
             AND recurrence->>'frequency'='none' FOR UPDATE`, [calendarEventId, transaction.coupleId]
          );
          if (!currentEvent.rowCount) {
            await transaction.client.query("ROLLBACK");
            return NextResponse.json({ error: "Связанное событие нельзя изменить этим действием." }, { status: 409 });
          }
          await transaction.client.query(
            "UPDATE calendar_events SET starts_at=$3::timestamptz, ends_at=NULL, time_zone=$4::text, updated_at=NOW() WHERE id=$1 AND couple_id=$2",
            [calendarEventId, transaction.coupleId, startsAt, timeZone]
          );
        } else {
          const event = await transaction.client.query(
            `INSERT INTO calendar_events
              (owner_user_id, couple_id, title, description, category, starts_at, url, time_zone, visibility, created_by)
             VALUES (NULL, $1, $2, $3, $4, $5::timestamptz, $6, $7, 'partner', $8)
             RETURNING id`,
            [transaction.coupleId, entry.title, entry.body ?? "", entry.collection_category ?? "other", startsAt, entry.url, timeZone, membership.user.id]
          );
          calendarEventId = event.rows[0].id as string;
          await transaction.client.query(
            "UPDATE couple_entries SET calendar_event_id=$3, updated_at=NOW() WHERE id=$1 AND couple_id=$2",
            [id, transaction.coupleId, calendarEventId]
          );
        }
        await transaction.client.query("COMMIT");
        return NextResponse.json({ success: true, calendarEventId }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
        throw error;
      } finally { transaction.client.release(destroy); }
    }
    if (input.action === "move") {
      if (!UUID_PATTERN.test(id) || (input.direction !== "up" && input.direction !== "down")) return NextResponse.json({ error: "Не удалось изменить порядок." }, { status: 400 });
      const transaction = await beginMembershipTransaction(membership.user.id);
      if ("response" in transaction) return transaction.response;
      let destroy = false;
      try {
        const target = await transaction.client.query(
          `SELECT COALESCE(collection_category, 'date_idea') AS category FROM couple_entries
           WHERE id = $1 AND couple_id = $2 AND kind = 'collection' FOR UPDATE`, [id, transaction.coupleId]
        );
        if (!target.rowCount) {
          await transaction.client.query("ROLLBACK");
          return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
        }
        const ordered = await transaction.client.query(
          `SELECT id FROM couple_entries WHERE couple_id = $1 AND kind = 'collection'
             AND COALESCE(collection_category, 'date_idea') = $2::text
           ORDER BY sort_order ASC, created_at DESC, id FOR UPDATE`, [transaction.coupleId, target.rows[0].category]
        );
        const ids = ordered.rows.map((row) => String(row.id));
        const index = ids.indexOf(id);
        if (index < 0) {
          await transaction.client.query("ROLLBACK");
          return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
        }
        const adjacent = input.direction === "up" ? index - 1 : index + 1;
        if (adjacent >= 0 && adjacent < ids.length) {
          [ids[index], ids[adjacent]] = [ids[adjacent], ids[index]];
          await transaction.client.query(
            `UPDATE couple_entries AS entry SET sort_order = ranked.position::integer - 1
             FROM unnest($2::uuid[]) WITH ORDINALITY AS ranked(id, position)
             WHERE entry.id = ranked.id AND entry.couple_id = $1 AND entry.kind = 'collection'
               AND COALESCE(entry.collection_category, 'date_idea') = $3::text`,
            [transaction.coupleId, ids, target.rows[0].category]
          );
        }
        await transaction.client.query("COMMIT");
        return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
        throw error;
      } finally { transaction.client.release(destroy); }
    }
    const observation = input.observedPrice ? rubles(input.observedPrice) : null;
    if (input.observedPrice && !observation) return NextResponse.json({ error: "Укажите цену Ozon больше нуля с точностью до копеек." }, { status: 400 });
    const entry = parseEntry(input);
    if (!UUID_PATTERN.test(id) || !entry || typeof input.kind !== "string" || !ENTRY_KINDS.has(input.kind)) {
      return NextResponse.json({ error: "Проверьте данные записи." }, { status: 400 });
    }
    const collectionCategory = input.kind === "collection" ? normalizeCollectionCategory(input.collectionCategory) : null;
    const detailsProvided = Object.hasOwn(input, "details");
    const detailsResult = input.kind === "collection" ? normalizeDetails(collectionCategory, detailsProvided ? input.details : {})
      : ["note", "goal", "habit"].includes(input.kind) ? normalizeSharedDetails(input.kind as "note" | "goal" | "habit", detailsProvided ? input.details : {}) : { details: {} };
    const requestedOrder = input.sortOrder === undefined ? null : normalizeCollectionOrder(input.sortOrder);
    if ((input.kind === "collection" && (!collectionCategory || (detailsProvided && detailsResult.error))) || (["note", "goal", "habit"].includes(input.kind) && detailsProvided && detailsResult.error) || (input.sortOrder !== undefined && requestedOrder === null)) {
      return NextResponse.json({ error: detailsProvided ? detailsResult.error || "Проверьте категорию и порядок записи." : "Проверьте категорию и порядок записи." }, { status: 400 });
    }
    const transaction = await beginMembershipTransaction(membership.user.id);
    if ("response" in transaction) return transaction.response;
    let destroy = false;
    try {
    const current = await transaction.client.query("SELECT details,shopping_list_id AS \"shoppingListId\",task_list_id AS \"taskListId\" FROM couple_entries WHERE id=$1 AND couple_id=$2 AND kind=$3 FOR UPDATE", [id, transaction.coupleId, input.kind]);
    if (!current.rowCount) {
      await transaction.client.query("ROLLBACK");
      return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
    }
    let updatedDetails = detailsProvided ? detailsResult.details : current.rows[0].details as Record<string, unknown>;
    let shoppingListId: string | null = null;
    let taskListId: string | null = null;
    if (input.kind === "goal" && detailsProvided) {
      updatedDetails = recordGoalProgressChange(current.rows[0].details as Record<string, unknown>, updatedDetails);
      const normalizedGoal = normalizeSharedEntryDetails("goal", updatedDetails);
      if (normalizedGoal.error) throw new Error("goal_progress_invalid");
      updatedDetails = normalizedGoal.details ?? {};
    }
    if (input.kind === "collection" && collectionCategory === "shopping") {
      const requestedId = typeof updatedDetails.shoppingListId === "string" ? updatedDetails.shoppingListId : String(current.rows[0].shoppingListId || "");
      let list;
      if (requestedId) {
        const found = await transaction.client.query("SELECT id,name FROM couple_shopping_lists WHERE couple_id=$1 AND id=$2 FOR KEY SHARE", [transaction.coupleId, requestedId]);
        list = found.rows[0];
      } else {
        const listName = String(updatedDetails.listName || "Покупки").slice(0, 100);
        await transaction.client.query("INSERT INTO couple_shopping_lists (couple_id,name,created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [transaction.coupleId, listName, membership.user.id]);
        const found = await transaction.client.query("SELECT id,name FROM couple_shopping_lists WHERE couple_id=$1 AND lower(name)=lower($2) LIMIT 1", [transaction.coupleId, listName]);
        list = found.rows[0];
      }
      if (!list) {
        await transaction.client.query("ROLLBACK");
        return NextResponse.json({ error: "Выберите список покупок вашей пары." }, { status: 400 });
      }
      shoppingListId = String(list.id);
      const normalizedShopping = normalizeDetails("shopping", { ...updatedDetails, shoppingListId, listName: list.name });
      if (normalizedShopping.error) throw new Error("shopping_list_details_invalid");
      updatedDetails = restorePrices(current.rows[0].details, normalizedShopping.details ?? {});
    }
    if (input.kind === "collection" && collectionCategory === "task") {
      const requestedId = typeof updatedDetails.taskListId === "string" ? updatedDetails.taskListId : String(current.rows[0].taskListId || "");
      let list;
      if (requestedId) {
        const found = await transaction.client.query("SELECT id,name FROM couple_task_lists WHERE couple_id=$1 AND id=$2 FOR KEY SHARE", [transaction.coupleId, requestedId]);
        list = found.rows[0];
      } else {
        const listName = String(updatedDetails.listName || "Задачи").trim().slice(0, 100) || "Задачи";
        await transaction.client.query("INSERT INTO couple_task_lists (couple_id,name,created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [transaction.coupleId, listName, membership.user.id]);
        const found = await transaction.client.query("SELECT id,name FROM couple_task_lists WHERE couple_id=$1 AND lower(name)=lower($2) LIMIT 1", [transaction.coupleId, listName]);
        list = found.rows[0];
      }
      if (!list) {
        await transaction.client.query("ROLLBACK");
        return NextResponse.json({ error: "Выберите список задач вашей пары." }, { status: 400 });
      }
      taskListId = String(list.id);
      const normalizedTask = normalizeDetails("task", { ...updatedDetails, taskListId, listName: list.name });
      if (normalizedTask.error) throw new Error("task_list_details_invalid");
      updatedDetails = normalizedTask.details ?? {};
    }
    if (input.kind === "collection" && detailsProvided && detailsResult.details.assignee && detailsResult.details.assignee !== "both") {
      const assignee = await transaction.client.query("SELECT 1 FROM couple_members WHERE couple_id=$1 AND user_id=$2", [transaction.coupleId, detailsResult.details.assignee]);
      if (!assignee.rowCount) {
        await transaction.client.query("ROLLBACK");
        return NextResponse.json({ error: "Ответственным может быть только участник вашей пары." }, { status: 400 });
      }
    }
    const result = await transaction.client.query(
      `UPDATE couple_entries
       SET title = $3, body = $4, url = $5, starts_at = $6,
           completed_at = CASE WHEN $7 THEN COALESCE(completed_at, NOW()) ELSE NULL END,
            collection_category = $9, sort_order = COALESCE($10::integer, sort_order),
            details = CASE WHEN $11::boolean THEN $12::jsonb WHEN $9::text IS DISTINCT FROM collection_category THEN '{}'::jsonb ELSE details END,
            shopping_list_id = CASE WHEN $9::text='shopping' THEN $13::uuid ELSE NULL END,
            task_list_id = CASE WHEN $9::text='task' THEN $14::uuid ELSE NULL END,
            updated_at = NOW()
       WHERE id = $1 AND couple_id = $2 AND kind = $8
       RETURNING id, kind, title, body AS description, url, starts_at AS "startsAt",
                 completed_at AS "completedAt", collection_category AS "collectionCategory",
                 details, shopping_list_id AS "shoppingListId", task_list_id AS "taskListId", calendar_event_id AS "calendarEventId", sort_order AS "sortOrder",
                 created_at AS "createdAt", updated_at AS "updatedAt"`,
       [id, transaction.coupleId, entry.title, entry.description, entry.url, entry.startsAt, entry.completed, input.kind, collectionCategory, requestedOrder, detailsProvided, JSON.stringify(updatedDetails), shoppingListId, taskListId]
    );
    if (!result.rows[0]) {
      await transaction.client.query("ROLLBACK");
      return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
    }
    if (shoppingListId && observation && !entry.completed) await savePrice(transaction.client, result.rows[0], observation, "manual");
    await transaction.client.query("COMMIT");
    return NextResponse.json({ entry: result.rows[0] }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
      throw error;
    } finally { transaction.client.release(destroy); }
  } catch {
    console.error("Couple entry could not be updated.");
    return NextResponse.json({ error: "Не удалось обновить запись." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const membership = await getMembership();
    if ("response" in membership) return membership.response;
    if (!(await allowRequest(membership.user.id, "write"))) return jsonTooManyRequests();
    const params = new URL(request.url).searchParams;
    const id = params.get("id") ?? "";
    const kind = params.get("kind") ?? "";
    if (!UUID_PATTERN.test(id) || !ENTRY_KINDS.has(kind)) return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
    const transaction = await beginMembershipTransaction(membership.user.id);
    if ("response" in transaction) return transaction.response;
    let destroy = false;
    try {
    const result = await transaction.client.query(
      "DELETE FROM couple_entries WHERE id = $1 AND couple_id = $2 AND kind = $3 RETURNING id",
      [id, transaction.coupleId, kind]
    );
    if (!result.rows.length) {
      await transaction.client.query("ROLLBACK");
      return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
    }
    await transaction.client.query("COMMIT");
    return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
      throw error;
    } finally { transaction.client.release(destroy); }
  } catch {
    console.error("Couple entry could not be deleted.");
    return NextResponse.json({ error: "Не удалось удалить запись." }, { status: 500 });
  }
}
