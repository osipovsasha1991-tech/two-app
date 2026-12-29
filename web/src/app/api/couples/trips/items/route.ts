import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/offline-db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { isValidDateOnly } from "@/lib/calendar-core.mjs";
import { normalizeCurrency, parseMoneyUnits } from "@/lib/finance-core.mjs";
import { normalizeCollectionDetails } from "@/lib/collection-core.mjs";
import { isUuid } from "@/lib/image-upload";
import { safeDatabaseDiagnostic } from "@/lib/db-diagnostics-core.mjs";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", Vary: "Cookie" };
const kinds = new Set(["itinerary", "booking", "packing", "task"]);
const amountPattern = /^\d{1,14}(?:[.,]\d{1,4})?$/u;
const quantityPattern = /^\d{1,8}(?:[.,]\d{1,2})?$/u;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const bookingTypes = new Set(["flight", "train", "bus", "lodging", "apartment", "car", "transfer", "restaurant", "tour", "other"]);
const bookingStatuses = new Set(["planned", "confirmed", "cancelled", "completed"]);

async function getContext() {
  const user = await getCurrentUser();
  if (!user) return { response: NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore }) };
  const member = await db.query("SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1", [user.id]);
  if (!member.rows[0]) return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore }) };
  if (!(await consumeRateLimit(`trip-items:${user.id}`, 240, 3600))) return { response: jsonTooManyRequests() };
  return { user, coupleId: String(member.rows[0].couple_id) };
}

function safeUrl(value: unknown): string | null | undefined {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try { const url = new URL(value); return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.toString() : undefined; } catch { return undefined; }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  const requestId = randomUUID();
  let diagnosticStage = "authenticate_trip_item";
  try {
    const auth = await getContext();
    if ("response" in auth) return auth.response;
    diagnosticStage = "begin_trip_item";
    const body = await readBoundedJson(request, 24 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте данные путешествия." }, { status: 400, headers: noStore });
    const input = body as Record<string, unknown>;
    const type = typeof input.type === "string" ? input.type : "";
    const tripId = typeof input.tripId === "string" ? input.tripId : "";
    if (!kinds.has(type) || !isUuid(tripId)) return NextResponse.json({ error: "Путешествие не найдено." }, { status: 404, headers: noStore });
    const client = await db.connect();
    let destroy = false;
    try {
      await client.query("BEGIN");
      diagnosticStage = "load_trip_for_item";
      const tripResult = await client.query("SELECT id,title,starts_on::text AS starts_on,ends_on::text AS ends_on FROM couple_trips WHERE id=$1 AND couple_id=$2 FOR UPDATE", [tripId, auth.coupleId]);
      if (!tripResult.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Путешествие не найдено." }, { status: 404, headers: noStore }); }
      const trip = tripResult.rows[0];

      if (type === "itinerary") {
        const title = typeof input.title === "string" ? input.title.trim() : "";
        const date = input.tripDate;
        const time = input.startsAt === "" || input.startsAt == null ? null : input.startsAt;
        const location = typeof input.location === "string" ? input.location.trim() : "";
        const description = typeof input.description === "string" ? input.description.trim() : "";
        const url = safeUrl(input.url);
        const placeId = input.placeEntryId == null || input.placeEntryId === "" ? null : input.placeEntryId;
        if (!title || title.length > 180 || typeof date !== "string" || !isValidDateOnly(date) || date < trip.starts_on || date > trip.ends_on
          || time !== null && (typeof time !== "string" || !timePattern.test(time)) || location.length > 240 || description.length > 3000 || url === undefined
          || placeId !== null && !isUuid(placeId)) {
          await client.query("ROLLBACK"); return NextResponse.json({ error: "Проверьте название, дату и место пункта маршрута." }, { status: 400, headers: noStore });
        }
        if (placeId) {
          const place = await client.query("SELECT 1 FROM couple_entries WHERE id=$1 AND couple_id=$2 AND kind='collection' AND collection_category='place'", [placeId, auth.coupleId]);
          if (!place.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Выбранное место не найдено в пространстве пары." }, { status: 404, headers: noStore }); }
        }
        diagnosticStage = "insert_itinerary_event";
        const event = await client.query(`INSERT INTO calendar_events (owner_user_id,couple_id,title,description,category,starts_at,ends_at,all_day,location,url,time_zone,visibility,created_by)
          VALUES (NULL,$1,$2,$3,'trip-itinerary',($4::date + COALESCE($5::time,TIME '00:00')) AT TIME ZONE 'UTC',
            CASE WHEN $5::time IS NULL THEN ($4::date + 1)::timestamp AT TIME ZONE 'UTC' ELSE (($4::date + $5::time) + interval '1 hour') AT TIME ZONE 'UTC' END,
            $5::time IS NULL,NULLIF($6,''),$7,'UTC','partner',$8) RETURNING id`, [auth.coupleId,title,description,date,time,location,url,auth.user.id]);
        const calendarEventId = String(event.rows[0].id);
        diagnosticStage = "insert_itinerary_item";
        const result = await client.query(`INSERT INTO trip_itinerary_items (couple_id,trip_id,place_entry_id,trip_date,title,starts_at,location,description,url,sort_order,calendar_event_id,created_by)
          VALUES ($1,$2,$3,$4::date,$5,$6::time,$7,$8,$9,COALESCE((SELECT max(sort_order)+1 FROM trip_itinerary_items WHERE couple_id=$1 AND trip_id=$2),0),$10,$11)
          RETURNING id,trip_date::text AS "tripDate",title,starts_at AS "startsAt",location,description,url,sort_order AS "sortOrder",calendar_event_id AS "calendarEventId",place_entry_id AS "placeEntryId"`,
        [auth.coupleId,tripId,placeId,date,title,time,location,description,url,calendarEventId,auth.user.id]);
        diagnosticStage = "commit_trip_item";
        await client.query("COMMIT");
        return NextResponse.json({ item: result.rows[0] }, { status: 201, headers: noStore });
      }

      if (type === "booking") {
        diagnosticStage = "insert_trip_booking";
        const title = typeof input.title === "string" ? input.title.trim() : "";
        const bookingType = typeof input.bookingType === "string" ? input.bookingType : "";
        const departure = typeof input.departure === "string" ? input.departure.trim() : "";
        const arrival = typeof input.arrival === "string" ? input.arrival.trim() : "";
        const status = input.status ?? "planned";
        const start = input.startsAt == null || input.startsAt === "" ? null : input.startsAt;
        const end = input.endsAt == null || input.endsAt === "" ? null : input.endsAt;
        const amount = input.amount == null || input.amount === "" ? null : input.amount;
        const currency = normalizeCurrency(input.currency ?? "RUB");
        const url = safeUrl(input.url);
        if (!title || title.length > 180 || !bookingTypes.has(bookingType) || !bookingStatuses.has(String(status)) || departure.length > 240 || arrival.length > 240 || start !== null && (typeof start !== "string" || !Number.isFinite(Date.parse(start)))
          || end !== null && (typeof end !== "string" || !Number.isFinite(Date.parse(end)) || start !== null && Date.parse(end) < Date.parse(start))
          || amount !== null && (typeof amount !== "string" || !amountPattern.test(amount)) || !currency || url === undefined
          || typeof input.address === "string" && input.address.length > 500 || typeof input.reference === "string" && input.reference.length > 120 || typeof input.comment === "string" && input.comment.length > 3000) {
          await client.query("ROLLBACK"); return NextResponse.json({ error: "Проверьте данные бронирования." }, { status: 400, headers: noStore });
        }
        const saved = await client.query(`INSERT INTO trip_bookings (couple_id,trip_id,booking_type,title,starts_at,ends_at,address,reference,amount,currency,url,comment,departure,arrival,status,created_by)
          VALUES ($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7,$8,$9::numeric,$10,$11,$12,$13,$14,$15,$16)
          RETURNING id,booking_type AS "bookingType",title,starts_at AS "startsAt",ends_at AS "endsAt",address,reference,amount::text,currency,url,comment,departure,arrival,status`,
        [auth.coupleId,tripId,bookingType,title,start,end,typeof input.address === "string" ? input.address.trim() : "",typeof input.reference === "string" ? input.reference.trim() : "",amount,currency,url,typeof input.comment === "string" ? input.comment.trim() : "",departure,arrival,status,auth.user.id]);
        await client.query("COMMIT"); return NextResponse.json({ item: saved.rows[0] }, { status: 201, headers: noStore });
      }

      if (type === "packing") {
        const title = typeof input.title === "string" ? input.title.trim() : "";
        const category = typeof input.category === "string" ? input.category.trim() : "Прочее";
        const quantity = input.quantity === undefined ? "1" : typeof input.quantity === "string" && quantityPattern.test(input.quantity) ? input.quantity : "";
        const assigneeId = input.assigneeId == null || input.assigneeId === "" || input.assigneeId === "both" ? null : input.assigneeId;
        if (!title || title.length > 180 || !category || category.length > 80 || !quantity || (parseMoneyUnits(quantity) ?? BigInt(0)) <= BigInt(0) || assigneeId !== null && !isUuid(assigneeId)) {
          await client.query("ROLLBACK"); return NextResponse.json({ error: "Проверьте название и количество." }, { status: 400, headers: noStore });
        }
        if (assigneeId) {
          const member = await client.query("SELECT 1 FROM couple_members WHERE couple_id=$1 AND user_id=$2", [auth.coupleId,assigneeId]);
          if (!member.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Выберите участника этой пары." }, { status: 400, headers: noStore }); }
        }
        const saved = await client.query(`INSERT INTO trip_packing_items (couple_id,trip_id,category,title,quantity,assignee_id,created_by)
          VALUES ($1,$2,$3,$4,$5::numeric,$6,$7) RETURNING id,category,title,quantity::text,assignee_id AS "assigneeId",ready,sort_order AS "sortOrder"`,
        [auth.coupleId,tripId,category,title,quantity,assigneeId,auth.user.id]);
        await client.query("COMMIT"); return NextResponse.json({ item: saved.rows[0] }, { status: 201, headers: noStore });
      }

      if (type === "task" && input.mode === "create") {
        diagnosticStage = "insert_trip_task";
        const title = typeof input.title === "string" ? input.title.trim() : "";
        const description = typeof input.description === "string" ? input.description.trim() : "";
        const dueDate = input.dueDate == null || input.dueDate === "" ? null : input.dueDate;
        const priority = input.priority ?? "normal";
        const assignee = input.assignee ?? "both";
        const reminderDaysBefore = input.reminderDaysBefore ?? 0;
        if (!title || title.length > 180 || description.length > 3000
            || dueDate !== null && (typeof dueDate !== "string" || !isValidDateOnly(dueDate))
            || !["low", "normal", "high"].includes(String(priority))
            || typeof reminderDaysBefore !== "number" || !Number.isInteger(reminderDaysBefore) || ![0,1,3,7].includes(reminderDaysBefore)
            || typeof assignee !== "string" || assignee !== "both" && !isUuid(assignee)) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Проверьте название, срок и ответственного задачи." }, { status: 400, headers: noStore });
        }
        if (assignee !== "both") {
          const member = await client.query("SELECT 1 FROM couple_members WHERE couple_id=$1 AND user_id=$2", [auth.coupleId, assignee]);
          if (!member.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Выберите участника этой пары." }, { status: 400, headers: noStore }); }
        }
        await client.query("INSERT INTO couple_task_lists (couple_id,name,created_by) VALUES ($1,'Задачи поездки',$2) ON CONFLICT DO NOTHING", [auth.coupleId, auth.user.id]);
        const taskList = await client.query("SELECT id FROM couple_task_lists WHERE couple_id=$1 AND lower(name)=lower('Задачи поездки') LIMIT 1", [auth.coupleId]);
        if (!taskList.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Не удалось подготовить список задач." }, { status: 500, headers: noStore }); }
        const normalized = normalizeCollectionDetails("task", { listName: "Задачи поездки", taskListId: taskList.rows[0].id, dueDate, priority, assignee, reminderDaysBefore, status: "open" });
        if (normalized.error || !normalized.details) { await client.query("ROLLBACK"); return NextResponse.json({ error: normalized.error || "Проверьте задачу." }, { status: 400, headers: noStore }); }
        const created = await client.query(`INSERT INTO couple_entries
          (couple_id,kind,title,body,collection_category,details,task_list_id,trip_id,created_by)
          VALUES ($1,'collection',$2,$3,'task',$4::jsonb,$5,$6,$7)
          RETURNING id,title,body AS description,details->>'dueDate' AS "dueDate",details->>'priority' AS priority,details->>'assignee' AS assignee,trip_id AS "tripId",completed_at AS "completedAt"`,
        [auth.coupleId,title,description,JSON.stringify(normalized.details),taskList.rows[0].id,tripId,auth.user.id]);
        await client.query("COMMIT");
        return NextResponse.json({ task: created.rows[0] }, { status: 201, headers: noStore });
      }
      const taskId = typeof input.taskId === "string" ? input.taskId : "";
      if (!isUuid(taskId)) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Задача не найдена." }, { status: 400, headers: noStore }); }
      const linked = input.unlink === true
        ? await client.query(`UPDATE couple_entries SET trip_id=NULL,updated_at=NOW()
            WHERE id=$1 AND couple_id=$2 AND trip_id=$3 AND kind='collection' AND collection_category='task'
            RETURNING id,title,trip_id AS "tripId"`, [taskId,auth.coupleId,tripId])
        : await client.query(`UPDATE couple_entries SET trip_id=$3,updated_at=NOW()
            WHERE id=$1 AND couple_id=$2 AND kind='collection' AND collection_category='task'
              AND (trip_id IS NULL OR trip_id=$3)
            RETURNING id,title,trip_id AS "tripId"`, [taskId,auth.coupleId,tripId]);
      if (!linked.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Задача не найдена или уже связана." }, { status: 404, headers: noStore }); }
      await client.query("COMMIT"); return NextResponse.json({ task: linked.rows[0] }, { headers: noStore });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
      throw error;
    } finally { client.release(destroy); }
  } catch (error) {
    console.error("Trip item could not be saved.", safeDatabaseDiagnostic(error, diagnosticStage, requestId));
    return NextResponse.json({ error: "Не удалось сохранить запись путешествия." }, { status: 500, headers: noStore });
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const auth = await getContext();
    if ("response" in auth) return auth.response;
    const body = await readBoundedJson(request, 12 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте запись." }, { status: 400, headers: noStore });
    const input = body as Record<string, unknown>;
    const type = typeof input.type === "string" ? input.type : "";
    const tripId = typeof input.tripId === "string" ? input.tripId : "";
    const id = typeof input.id === "string" ? input.id : "";
    if (!kinds.has(type) || !isUuid(tripId) || !isUuid(id)) return NextResponse.json({ error: "Запись не найдена." }, { status: 404, headers: noStore });
    if (type === "task") {
      const editable = ["title", "description", "dueDate", "priority", "assignee"].some((key) => Object.hasOwn(input, key));
      if (!editable && typeof input.completed !== "boolean") return NextResponse.json({ error: "Проверьте состояние задачи." }, { status: 400, headers: noStore });
      const client = await db.connect(); let destroy = false;
      try {
        await client.query("BEGIN");
        const current = await client.query(`SELECT title,body AS description,details,completed_at AS "completedAt"
          FROM couple_entries WHERE id=$1 AND couple_id=$2 AND trip_id=$3 AND kind='collection' AND collection_category='task' FOR UPDATE`, [id,auth.coupleId,tripId]);
        if (!current.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Задача не найдена." }, { status: 404, headers: noStore }); }
        const row = current.rows[0];
        if (!editable) {
          const completed = input.completed as boolean;
          const result = await client.query(`UPDATE couple_entries SET completed_at=CASE WHEN $4 THEN COALESCE(completed_at,NOW()) ELSE NULL END,
            details=jsonb_set(details,'{status}',to_jsonb(CASE WHEN $4 THEN 'done' ELSE 'open' END),true),updated_at=NOW()
            WHERE id=$1 AND couple_id=$2 AND trip_id=$3 RETURNING id,completed_at AS "completedAt"`, [id,auth.coupleId,tripId,completed]);
          await client.query("COMMIT");
          return NextResponse.json({ item: result.rows[0] }, { headers: noStore });
        }
        const details = row.details && typeof row.details === "object" ? row.details as Record<string, unknown> : {};
        const title = Object.hasOwn(input, "title") ? typeof input.title === "string" ? input.title.trim() : "" : row.title;
        const description = Object.hasOwn(input, "description") ? typeof input.description === "string" ? input.description.trim() : "" : row.description;
        const dueDate = Object.hasOwn(input, "dueDate") ? input.dueDate : details.dueDate ?? null;
        const priority = Object.hasOwn(input, "priority") ? input.priority : details.priority ?? "normal";
        const assignee = Object.hasOwn(input, "assignee") ? input.assignee : details.assignee ?? "both";
        const reminderDaysBefore = Object.hasOwn(input, "reminderDaysBefore") ? input.reminderDaysBefore : details.reminderDaysBefore ?? 0;
        if (!title || title.length > 180 || typeof description !== "string" || description.length > 3000
            || dueDate !== null && (typeof dueDate !== "string" || !isValidDateOnly(dueDate))
            || !["low", "normal", "high"].includes(String(priority)) || typeof reminderDaysBefore !== "number" || !Number.isInteger(reminderDaysBefore) || ![0,1,3,7].includes(reminderDaysBefore) || typeof assignee !== "string"
            || assignee !== "both" && !isUuid(assignee)) {
          await client.query("ROLLBACK"); return NextResponse.json({ error: "Проверьте название, срок и ответственного задачи." }, { status: 400, headers: noStore });
        }
        if (assignee !== "both") {
          const member = await client.query("SELECT 1 FROM couple_members WHERE couple_id=$1 AND user_id=$2", [auth.coupleId,assignee]);
          if (!member.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Выберите участника этой пары." }, { status: 400, headers: noStore }); }
        }
        const normalized = normalizeCollectionDetails("task", { ...details, dueDate, priority, assignee, reminderDaysBefore, status: row.completedAt ? "done" : details.status ?? "open" });
        if (normalized.error || !normalized.details) { await client.query("ROLLBACK"); return NextResponse.json({ error: normalized.error || "Проверьте задачу." }, { status: 400, headers: noStore }); }
        const saved = await client.query(`UPDATE couple_entries SET title=$4,body=$5,details=$6::jsonb,updated_at=NOW()
          WHERE id=$1 AND couple_id=$2 AND trip_id=$3 RETURNING id,title,body AS description,details->>'dueDate' AS "dueDate",details->>'priority' AS priority,details->>'assignee' AS assignee,completed_at AS "completedAt"`,
        [id,auth.coupleId,tripId,title,description,JSON.stringify(normalized.details)]);
        await client.query("COMMIT");
        return NextResponse.json({ item: saved.rows[0] }, { headers: noStore });
      } catch (error) { try { await client.query("ROLLBACK"); } catch { destroy=true; } throw error; }
      finally { client.release(destroy); }
    }
    if (type === "packing") {
      const current = await db.query(`SELECT title,category,quantity::text,assignee_id AS "assigneeId",ready FROM trip_packing_items WHERE id=$1 AND couple_id=$2 AND trip_id=$3`, [id,auth.coupleId,tripId]);
      if (!current.rowCount) return NextResponse.json({ error: "Вещь не найдена." }, { status: 404, headers: noStore });
      const title=Object.hasOwn(input,"title")?typeof input.title==="string"?input.title.trim():"":current.rows[0].title;
      const category=Object.hasOwn(input,"category")?typeof input.category==="string"?input.category.trim():"":current.rows[0].category;
      const quantity=Object.hasOwn(input,"quantity")?typeof input.quantity==="string"&&quantityPattern.test(input.quantity)?input.quantity:"":current.rows[0].quantity;
      const assigneeId=Object.hasOwn(input,"assigneeId")?input.assigneeId===null||input.assigneeId==="both"?null:input.assigneeId:current.rows[0].assigneeId;
      const ready=typeof input.ready==="boolean"?input.ready:current.rows[0].ready;
      if(!title||title.length>180||!category||category.length>80||!quantity||(parseMoneyUnits(String(quantity))??BigInt(0))<=BigInt(0)||assigneeId!==null&&!isUuid(assigneeId)) return NextResponse.json({error:"Проверьте название, количество и участника."},{status:400,headers:noStore});
      if(assigneeId){const member=await db.query("SELECT 1 FROM couple_members WHERE couple_id=$1 AND user_id=$2",[auth.coupleId,assigneeId]);if(!member.rowCount)return NextResponse.json({error:"Выберите участника этой пары."},{status:400,headers:noStore});}
      const result = await db.query(`UPDATE trip_packing_items SET title=$4,category=$5,quantity=$6::numeric,assignee_id=$7,ready=$8,updated_at=NOW() WHERE id=$1 AND couple_id=$2 AND trip_id=$3 RETURNING id,title,category,quantity::text,assignee_id AS "assigneeId",ready`, [id,auth.coupleId,tripId,title,category,quantity,assigneeId,ready]);
      if (!result.rowCount) return NextResponse.json({ error: "Вещь не найдена." }, { status: 404, headers: noStore });
      return NextResponse.json({ item: result.rows[0] }, { headers: noStore });
    }
    if (type === "itinerary") {
      const client=await db.connect();let destroy=false;
      try{
        await client.query("BEGIN");
        const trip=(await client.query("SELECT starts_on::text,ends_on::text FROM couple_trips WHERE id=$1 AND couple_id=$2 FOR UPDATE",[tripId,auth.coupleId])).rows[0];
        const current=await client.query(`SELECT trip_date::text AS "tripDate",title,starts_at::text AS "startsAt",location,description,url,place_entry_id AS "placeEntryId",completed,calendar_event_id AS "calendarEventId",sort_order AS "sortOrder"
          FROM trip_itinerary_items WHERE id=$1 AND couple_id=$2 AND trip_id=$3 FOR UPDATE`,[id,auth.coupleId,tripId]);
        if(!trip||!current.rowCount){await client.query("ROLLBACK");return NextResponse.json({error:"Пункт маршрута не найден."},{status:404,headers:noStore});}
        if (Object.hasOwn(input,"move")) {
          if (input.move !== "up" && input.move !== "down") { await client.query("ROLLBACK"); return NextResponse.json({error:"Проверьте порядок маршрута."},{status:400,headers:noStore}); }
          const date = String(current.rows[0].tripDate);
          const siblings = await client.query(`SELECT id FROM trip_itinerary_items WHERE couple_id=$1 AND trip_id=$2 AND trip_date=$3::date
            ORDER BY sort_order,starts_at NULLS FIRST,id FOR UPDATE`,[auth.coupleId,tripId,date]);
          const orderedIds = siblings.rows.map((row) => String(row.id));
          const index = orderedIds.indexOf(id);
          const targetIndex = input.move === "up" ? index - 1 : index + 1;
          if (index >= 0 && targetIndex >= 0 && targetIndex < orderedIds.length) {
            [orderedIds[index],orderedIds[targetIndex]] = [orderedIds[targetIndex],orderedIds[index]];
            for (const [sortOrder, itemId] of orderedIds.entries()) {
              await client.query("UPDATE trip_itinerary_items SET sort_order=$4,updated_at=NOW() WHERE id=$1 AND couple_id=$2 AND trip_id=$3",[itemId,auth.coupleId,tripId,sortOrder]);
            }
          }
          const moved = await client.query(`SELECT id,trip_date::text AS "tripDate",title,sort_order AS "sortOrder"
            FROM trip_itinerary_items WHERE id=$1 AND couple_id=$2 AND trip_id=$3`,[id,auth.coupleId,tripId]);
          await client.query("COMMIT");
          return NextResponse.json({item:moved.rows[0]},{headers:noStore});
        }
        if(typeof input.completed==="boolean"&&!Object.keys(input).some((key)=>["title","tripDate","startsAt","location","description","url","placeEntryId"].includes(key))){
          const result=await client.query("UPDATE trip_itinerary_items SET completed=$4,updated_at=NOW() WHERE id=$1 AND couple_id=$2 AND trip_id=$3 RETURNING id,completed",[id,auth.coupleId,tripId,input.completed]);
          await client.query("COMMIT");return NextResponse.json({item:result.rows[0]},{headers:noStore});
        }
        const saved=current.rows[0];
        const title=Object.hasOwn(input,"title")?typeof input.title==="string"?input.title.trim():"":saved.title;
        const date=Object.hasOwn(input,"tripDate")?input.tripDate:saved.tripDate;
        const time=Object.hasOwn(input,"startsAt")?(input.startsAt===""||input.startsAt==null?null:input.startsAt):saved.startsAt;
        const location=Object.hasOwn(input,"location")?typeof input.location==="string"?input.location.trim():"":saved.location;
        const description=Object.hasOwn(input,"description")?typeof input.description==="string"?input.description.trim():"":saved.description;
        const url=Object.hasOwn(input,"url")?safeUrl(input.url):saved.url;
        const placeId=Object.hasOwn(input,"placeEntryId")?(input.placeEntryId==null||input.placeEntryId===""?null:input.placeEntryId):saved.placeEntryId;
        const completed=typeof input.completed==="boolean"?input.completed:saved.completed;
        if(!title||title.length>180||typeof date!=="string"||!isValidDateOnly(date)||date<trip.starts_on||date>trip.ends_on||Object.hasOwn(input,"startsAt")&&time!==null&&(typeof time!=="string"||!timePattern.test(time))||location.length>240||description.length>3000||url===undefined||placeId!==null&&!isUuid(placeId)){
          await client.query("ROLLBACK");return NextResponse.json({error:"Проверьте название, дату и место пункта маршрута."},{status:400,headers:noStore});
        }
        if(placeId){const place=await client.query("SELECT 1 FROM couple_entries WHERE id=$1 AND couple_id=$2 AND kind='collection' AND collection_category='place'",[placeId,auth.coupleId]);if(!place.rowCount){await client.query("ROLLBACK");return NextResponse.json({error:"Выбранное место не найдено в пространстве пары."},{status:404,headers:noStore});}}
        let eventId=saved.calendarEventId as string|null;
        if(eventId){await client.query(`UPDATE calendar_events SET title=$3,description=$4,starts_at=($5::date+COALESCE($6::time,TIME '00:00')) AT TIME ZONE 'UTC',
          ends_at=CASE WHEN $6::time IS NULL THEN ($5::date+1)::timestamp AT TIME ZONE 'UTC' ELSE (($5::date+$6::time)+interval '1 hour') AT TIME ZONE 'UTC' END,
          all_day=$6::time IS NULL,location=NULLIF($7,''),url=$8,updated_at=NOW() WHERE id=$1 AND couple_id=$2 AND category='trip-itinerary'`,[eventId,auth.coupleId,title,description,date,time,location,url]);}
        else{const event=await client.query(`INSERT INTO calendar_events(owner_user_id,couple_id,title,description,category,starts_at,ends_at,all_day,location,url,time_zone,visibility,created_by)
          VALUES(NULL,$1,$2,$3,'trip-itinerary',($4::date+COALESCE($5::time,TIME '00:00')) AT TIME ZONE 'UTC',CASE WHEN $5::time IS NULL THEN ($4::date+1)::timestamp AT TIME ZONE 'UTC' ELSE (($4::date+$5::time)+interval '1 hour') AT TIME ZONE 'UTC' END,$5::time IS NULL,NULLIF($6,''),$7,'UTC','partner',$8) RETURNING id`,[auth.coupleId,title,description,date,time,location,url,auth.user.id]);eventId=String(event.rows[0].id);}
        const result=await client.query(`UPDATE trip_itinerary_items SET trip_date=$4::date,title=$5,starts_at=$6::time,location=$7,description=$8,url=$9,place_entry_id=$10,completed=$11,calendar_event_id=$12,updated_at=NOW()
          WHERE id=$1 AND couple_id=$2 AND trip_id=$3 RETURNING id,trip_date::text AS "tripDate",title,starts_at AS "startsAt",location,description,url,place_entry_id AS "placeEntryId",completed,calendar_event_id AS "calendarEventId"`,[id,auth.coupleId,tripId,date,title,time,location,description,url,placeId,completed,eventId]);
        await client.query("COMMIT");return NextResponse.json({item:result.rows[0]},{headers:noStore});
      }catch(error){try{await client.query("ROLLBACK");}catch{destroy=true;}throw error;}finally{client.release(destroy);}
    }
    const current=await db.query(`SELECT booking_type AS "bookingType",title,starts_at::text AS "startsAt",ends_at::text AS "endsAt",address,reference,amount::text,currency,url,comment,departure,arrival,status FROM trip_bookings WHERE id=$1 AND couple_id=$2 AND trip_id=$3`,[id,auth.coupleId,tripId]);
    if(!current.rowCount)return NextResponse.json({error:"Бронирование не найдено."},{status:404,headers:noStore});
    const saved=current.rows[0];const title=Object.hasOwn(input,"title")?typeof input.title==="string"?input.title.trim():"":saved.title;
    const bookingType=Object.hasOwn(input,"bookingType")?String(input.bookingType):saved.bookingType;
    const start=Object.hasOwn(input,"startsAt")?(input.startsAt==null||input.startsAt===""?null:input.startsAt):saved.startsAt;
    const end=Object.hasOwn(input,"endsAt")?(input.endsAt==null||input.endsAt===""?null:input.endsAt):saved.endsAt;
    const address=Object.hasOwn(input,"address")?typeof input.address==="string"?input.address.trim():"":saved.address;
    const reference=Object.hasOwn(input,"reference")?typeof input.reference==="string"?input.reference.trim():"":saved.reference;
    const amount=Object.hasOwn(input,"amount")?(input.amount==null||input.amount===""?null:input.amount):saved.amount;
    const currency=Object.hasOwn(input,"currency")?normalizeCurrency(input.currency):normalizeCurrency(saved.currency);
    const url=Object.hasOwn(input,"url")?safeUrl(input.url):saved.url;
    const note=Object.hasOwn(input,"comment")?typeof input.comment==="string"?input.comment.trim():"":saved.comment;
    const departure=Object.hasOwn(input,"departure")?typeof input.departure==="string"?input.departure.trim():"":saved.departure;
    const arrival=Object.hasOwn(input,"arrival")?typeof input.arrival==="string"?input.arrival.trim():"":saved.arrival;
    const status=Object.hasOwn(input,"status")?String(input.status):saved.status;
    if(!title||title.length>180||!bookingTypes.has(bookingType)||!bookingStatuses.has(status)||departure.length>240||arrival.length>240||start!==null&&(typeof start!=="string"||!Number.isFinite(Date.parse(start)))||end!==null&&(typeof end!=="string"||!Number.isFinite(Date.parse(end))||start!==null&&Date.parse(end)<Date.parse(start))||address.length>500||reference.length>120||amount!==null&&(typeof amount!=="string"||!amountPattern.test(amount))||!currency||url===undefined||note.length>3000)return NextResponse.json({error:"Проверьте данные бронирования."},{status:400,headers:noStore});
    const result = await db.query(`UPDATE trip_bookings SET booking_type=$4,title=$5,starts_at=$6::timestamptz,ends_at=$7::timestamptz,address=$8,reference=$9,amount=$10::numeric,currency=$11,url=$12,comment=$13,departure=$14,arrival=$15,status=$16,updated_at=NOW()
      WHERE id=$1 AND couple_id=$2 AND trip_id=$3 RETURNING id,booking_type AS "bookingType",title,starts_at AS "startsAt",ends_at AS "endsAt",address,reference,amount::text,currency,url,comment,departure,arrival,status`, [id,auth.coupleId,tripId,bookingType,title,start,end,address,reference,amount,currency,url,note,departure,arrival,status]);
    if (!result.rowCount) return NextResponse.json({ error: "Бронирование не найдено." }, { status: 404, headers: noStore });
    return NextResponse.json({ item: result.rows[0] }, { headers: noStore });
  } catch {
    console.error("Trip item could not be updated.");
    return NextResponse.json({ error: "Не удалось обновить запись путешествия." }, { status: 500, headers: noStore });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const auth = await getContext();
    if ("response" in auth) return auth.response;
    const url = new URL(request.url);
    const type = url.searchParams.get("type") ?? "";
    const tripId = url.searchParams.get("tripId") ?? "";
    const id = url.searchParams.get("id") ?? "";
    if (!kinds.has(type) || !isUuid(tripId) || !isUuid(id)) return NextResponse.json({ error: "Запись не найдена." }, { status: 404, headers: noStore });
    if (type === "task") {
      const result = await db.query("UPDATE couple_entries SET trip_id=NULL,updated_at=NOW() WHERE id=$1 AND couple_id=$2 AND trip_id=$3 AND kind='collection' AND collection_category='task' RETURNING id", [id,auth.coupleId,tripId]);
      if (!result.rowCount) return NextResponse.json({ error: "Задача не найдена." }, { status: 404, headers: noStore });
      return NextResponse.json({ success: true }, { headers: noStore });
    }
    const client = await db.connect(); let destroy = false;
    try {
      await client.query("BEGIN");
      const table = type === "itinerary" ? "trip_itinerary_items" : type === "booking" ? "trip_bookings" : "trip_packing_items";
      const result = type === "itinerary"
        ? await client.query(`DELETE FROM ${table} WHERE id=$1 AND couple_id=$2 AND trip_id=$3 RETURNING id,calendar_event_id AS "calendarEventId"`, [id,auth.coupleId,tripId])
        : await client.query(`DELETE FROM ${table} WHERE id=$1 AND couple_id=$2 AND trip_id=$3 RETURNING id`, [id,auth.coupleId,tripId]);
      if (!result.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Запись не найдена." }, { status: 404, headers: noStore }); }
      if (type === "itinerary" && result.rows[0].calendarEventId) await client.query("DELETE FROM calendar_events WHERE id=$1 AND couple_id=$2 AND category='trip-itinerary'", [result.rows[0].calendarEventId,auth.coupleId]);
      await client.query("COMMIT");
      return NextResponse.json({ success: true }, { headers: noStore });
    } catch (error) { try { await client.query("ROLLBACK"); } catch { destroy=true; } throw error; }
    finally { client.release(destroy); }
  } catch {
    console.error("Trip item could not be deleted.");
    return NextResponse.json({ error: "Не удалось удалить запись." }, { status: 500, headers: noStore });
  }
}
