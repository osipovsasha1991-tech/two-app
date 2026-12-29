import type { PoolClient } from "pg";
import { calendarTransaction } from "@/lib/calendar-transaction";
import { digest, openFeed } from "@/lib/calendar-feed";
import { calendarFile, exportKind, exportTimes, selectedGroups } from "@/lib/apple-calendar.mjs";
import { buildVehicleEvents, vehicleSelect } from "@/lib/vehicle-core.mjs";
import { birthdaySources } from "@/lib/birthday-sources";
import { isSharedCategory } from "@/lib/calendar-reminder";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/offline-db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { buildAutomaticCalendarEvents, expandCalendarEvents, getCalendarFieldsAtInstant, isValidDateOnly, normalizeCalendarEvent } from "@/lib/calendar-core.mjs";
import { safeDatabaseDiagnostic } from "@/lib/db-diagnostics-core.mjs";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function isSeriesOccurrence(event: Record<string, unknown>, occurrenceStart: string): boolean {
  const start = new Date(occurrenceStart);
  if (!Number.isFinite(start.getTime()) || start.toISOString() !== occurrenceStart) return false;
  const candidates = expandCalendarEvents([{ ...event, exceptions: [], overrides: [] }], start, new Date(start.getTime() + 1));
  return candidates.some((candidate) => candidate.occurrenceStart === occurrenceStart);
}

async function getMembership(userId: string): Promise<string | null> {
  const result = await db.query("SELECT couple_id FROM couple_members WHERE user_id = $1 LIMIT 1", [userId]);
  return result.rows[0]?.couple_id ?? null;
}

export async function GET(request: Request) {
  const requestId = randomUUID();
  let failureStage = "authenticate";
  try {
    const url = new URL(request.url);
    const ticket=url.searchParams.get("feed");
    if (ticket!==null) {
      return await calendarTransaction(async client=>{
        const viewer=await openFeed(client,ticket);
        if (!viewer) return new NextResponse(null,{status:404,headers:{"Cache-Control":"no-store"}});
        const day=Math.floor(Date.now()/86400000);
        return load(client,viewer,new Date((day-30)*86400000).toISOString(),
          new Date((day+366)*86400000).toISOString(),viewer.groups);
      });
    }
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    return await load(db,user,url.searchParams.get("from"),url.searchParams.get("to"),null);

    async function load(db:Pick<PoolClient,"query">,user:{id:string},from:string|null,to:string|null,feed:string[]|null) {
    if (!from || !to || !Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(to)) || Date.parse(to) <= Date.parse(from) || Date.parse(to) - Date.parse(from) > 400 * 86400000) {
      return NextResponse.json({ error: "Выберите период календаря не длиннее 13 месяцев." }, { status: 400 });
    }
    failureStage = "load_events";
    const result = await db.query(`SELECT event.id, (extract(epoch from event.updated_at)*1000000)::bigint::text AS revision, event.trip_id, event.owner_user_id, event.couple_id, event.title, event.description, event.category, event.starts_at, event.ends_at, event.all_day, event.location, event.url, event.recurrence, event.reminders, event.time_zone, event.visibility, event.created_by, event.created_at, event.updated_at,
        source_entry.id AS linked_entry_id, source_entry.title AS linked_entry_title,
        event_photos.photo_links AS linked_photo_links
      FROM calendar_events event
      LEFT JOIN LATERAL (
        SELECT entry.id, entry.title FROM couple_entries entry
        WHERE entry.calendar_event_id=event.id AND entry.couple_id=event.couple_id
        ORDER BY entry.created_at, entry.id LIMIT 1
      ) source_entry ON TRUE
      LEFT JOIN LATERAL (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('photoId',photo.id,'occurrenceStart',link.occurrence_start)
          ORDER BY photo.created_at DESC,photo.id DESC),'[]'::jsonb) AS photo_links
        FROM couple_photo_calendar_links link
        JOIN couple_photos photo ON photo.couple_id=link.couple_id AND photo.id=link.photo_id
        WHERE event.couple_id IS NOT NULL AND link.calendar_event_id=event.id AND link.couple_id=event.couple_id
      ) event_photos ON TRUE
      WHERE (
        (event.starts_at < $2::timestamptz AND (
          COALESCE(event.ends_at, event.starts_at) >= $1::timestamptz
          OR (event.recurrence->>'frequency' <> 'none' AND (event.recurrence->>'until' IS NULL OR (event.recurrence->>'until')::date >= $1::date))
        ))
        OR EXISTS (
          SELECT 1 FROM calendar_event_exceptions override_row
          WHERE override_row.event_id=event.id AND override_row.override IS NOT NULL
            AND (override_row.override->>'startsAt')::timestamptz < $2::timestamptz
            AND COALESCE((override_row.override->>'endsAt')::timestamptz, (override_row.override->>'startsAt')::timestamptz) >= $1::timestamptz
        )
      )
      ORDER BY event.starts_at LIMIT 501`, [from, to]);
    failureStage = "load_event_exceptions";
    const exceptions = result.rows.length
      ? await db.query("SELECT event_id, occurrence_start, override FROM calendar_event_exceptions WHERE event_id = ANY($1::uuid[])", [result.rows.map((row) => row.id)])
      : { rows: [] as Array<{ event_id: string; occurrence_start: Date | string; override: unknown }> };
    const exceptionsByEvent = new Map<string, string[]>();
    const overridesByEvent = new Map<string, Array<{ occurrenceStart: string; override: Record<string, unknown> }>>();
    for (const row of exceptions.rows) {
      const key = String(row.event_id);
      const occurrenceStart = new Date(row.occurrence_start).toISOString();
      if (row.override && typeof row.override === "object" && !Array.isArray(row.override)) {
        overridesByEvent.set(key, [...(overridesByEvent.get(key) ?? []), { occurrenceStart, override: row.override as Record<string, unknown> }]);
      } else {
        exceptionsByEvent.set(key, [...(exceptionsByEvent.get(key) ?? []), occurrenceStart]);
      }
    }
    failureStage = "load_birthdays";
    const birthdays = await db.query(`SELECT p.user_id, p.display_name, p.birthday, p.birthday_visibility FROM profiles p
        WHERE p.birthday IS NOT NULL AND (p.user_id=$1 OR (p.birthday_visibility = 'partner' AND p.user_id IN (
          SELECT cm.user_id FROM couple_members cm WHERE cm.couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1)
        )))`, [user.id]);
    failureStage = "load_relationship_dates";
    const relationshipDates = await db.query("SELECT id, kind, title, event_date, show_in_calendar, sensitive FROM relationship_dates WHERE show_in_calendar=TRUE", []);
    failureStage = "load_children";
    const children = await db.query(birthdaySources(false), []);
    const pair = await db.query(`SELECT membership_id,user_id,couple_id FROM couple_members WHERE couple_id=
      (SELECT couple_id FROM couple_members WHERE user_id=$1) ORDER BY membership_id`,[user.id]);
    const shared = new Set([
      ...children.rows.filter(r=>r.visibility==="partner").map(r=>"auto-birthday-"+r.id),
      ...birthdays.rows.filter(r=>r.birthday_visibility==="partner").map(r=>"auto-birthday-"+r.user_id),
      ...relationshipDates.rows.filter(r=>!r.sensitive).map(r=>"auto-date-"+r.id),
    ]);
    failureStage = "load_vehicles";
    const vehicles = await db.query(vehicleSelect);
    failureStage = "build_automatic_events";
    const automaticEvents = buildAutomaticCalendarEvents({
      birthdays: birthdays.rows,
      relationshipDates: relationshipDates.rows,
      children: children.rows,
    }, from, to);
    const vehicleEvents = buildVehicleEvents(vehicles.rows, from, to);
    const plans = new Map(result.rows.filter(row=>row.recurrence?.financePlan)
      .map(row=>[row.recurrence.financeId,row.recurrence.financePlan.kind]));
    const userEvents = result.rows.map((row) => ({
      revision:row.revision,
      financeKind:row.recurrence?.financeId ? row.recurrence.financeKind ?? plans.get(row.recurrence.financeId)
        ?? (row.title.startsWith("Зарплата")?"salary":"bills") : null,
      id: row.id, tripId: row.trip_id ?? null, title: row.title, description: row.description, category: row.category,
      startsAt: row.starts_at, endsAt: row.ends_at, allDay: row.all_day, location: row.location, url: row.url,
      timeZone: row.time_zone, recurrence: row.recurrence?.financeId ? { frequency: "monthly", interval: 1, until: row.recurrence.until } : row.recurrence, reminders: row.reminders, scope: row.couple_id ? "couple" : "personal",
      visibility: row.visibility, canEdit: !row.recurrence?.financeId && (row.owner_user_id === user.id || Boolean(row.couple_id)), exceptions: exceptionsByEvent.get(String(row.id)) ?? [], overrides: overridesByEvent.get(String(row.id)) ?? [], createdAt: row.created_at, updatedAt: row.updated_at,
      linkedEntryId: row.linked_entry_id ?? null, linkedEntryTitle: row.linked_entry_title ?? null,
      linkedPhotoLinks: Array.isArray(row.linked_photo_links) ? row.linked_photo_links : [],
    }));
    failureStage = "expand_user_calendar_events";
    const expandedUserEvents = expandCalendarEvents(userEvents, from, to);
    failureStage = "expand_automatic_calendar_events";
    const expandedAutomaticEvents = expandCalendarEvents([...automaticEvents, ...vehicleEvents], from, to);
    failureStage = "resolve_calendar_photo_links";
    const expanded = [...expandedUserEvents, ...expandedAutomaticEvents].map((event) => {
      const links = Array.isArray(event.linkedPhotoLinks) ? event.linkedPhotoLinks as Array<{ photoId?: string; occurrenceStart?: string | null }> : [];
      const seriesStart = event.seriesOccurrenceStart ?? event.occurrenceStart;
      const relevant = links.filter((link) => link.occurrenceStart === null || link.occurrenceStart === seriesStart);
      const source = /^auto-(?:date|birthday)-[0-9a-f-]{36}/u.exec(String(event.id))?.[0];
      const canRemind = pair.rowCount===2 && (event.automatic ? shared.has(source??"") :
        event.scope==="couple" && event.visibility==="partner" && isSharedCategory(event.category));
      const appleKind=isSharedCategory(event.category) ? exportKind(event,shared) : null;
      return { ...event, appleKind, canRemind, linkedPhotoId: relevant[0]?.photoId ?? null, linkedPhotoCount: new Set(relevant.map((link) => link.photoId).filter(Boolean)).size };
    });
    if (feed || url.searchParams.has("apple")) {
      const groups=feed ?? selectedGroups(url.searchParams.get("apple")?.split(","));
      if (!groups) return NextResponse.json({error:"Выберите виды событий."},{status:400});
      if (result.rows.length>500) return NextResponse.json({error:"Слишком много событий. Сократите период."},{status:422});
      const items=expanded.filter(e=>e.appleKind && groups.includes(e.appleKind)).map(e=>{
        const editable=Boolean(e.canEdit && !e.tripId && e.recurrence?.frequency==="none" && !e.linkedPhotoCount && !e.linkedEntryId);
        return {key:digest(e.occurrenceId),id:e.id,kind:e.appleKind,title:e.title,
          location:e.location||null,allDay:e.allDay,...exportTimes(e),timeZone:e.timeZone||"UTC",
          version:editable ? e.revision : null};
      });
      const headers={"Cache-Control":"no-store, private","Referrer-Policy":"no-referrer","X-Robots-Tag":"noindex"};
      if (!feed) return NextResponse.json({items,userId:user.id,pairId:pair.rows[0]?.couple_id??null,
        participants:pair.rows.map(r=>r.user_id).sort()},{headers});
      return new NextResponse(calendarFile(items),{headers:{...headers,"Content-Type":"text/calendar; charset=utf-8"}});
    }
    return NextResponse.json({ events: expanded.sort((left, right) => String(left.startsAt).localeCompare(String(right.startsAt))) }, { headers: { "Cache-Control": "no-store, private", Vary: "Cookie" } });
    }
  } catch (error) {
    console.error("Calendar events could not be loaded.", safeDatabaseDiagnostic(error, failureStage, requestId));
    return NextResponse.json({ error: "Не удалось загрузить календарь." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    if (!(await consumeRateLimit(`calendar:user:${user.id}`, 60, 3600))) return jsonTooManyRequests();
    const body: unknown = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте данные события." }, { status: 400 });
    const input = body as Record<string, unknown>;
    const normalized = normalizeCalendarEvent(input);
    if (normalized.error || !normalized.event) return NextResponse.json({ error: normalized.error || "Проверьте данные события." }, { status: 400 });
    if (input.scope !== "personal" && input.scope !== "couple") return NextResponse.json({ error: "Выберите тип события." }, { status: 400 });
    const coupleId = input.scope === "couple" ? await getMembership(user.id) : null;
    if (input.scope === "couple" && !coupleId) return NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403 });
    const event = normalized.event;
    const result = await db.query(`INSERT INTO calendar_events
      (owner_user_id, couple_id, title, description, category, starts_at, ends_at, all_day, location, url, recurrence, reminders, time_zone, visibility, created_by)
      VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8, $9, $10, $11::jsonb, $12::jsonb, $13, $14, $15)
      RETURNING id, title, starts_at, ends_at, all_day, category`,
    [input.scope === "personal" ? user.id : null, coupleId, event.title, event.description, event.category, event.startsAt, event.endsAt, event.allDay, event.location, event.url, JSON.stringify(event.recurrence), JSON.stringify(event.reminders), event.timeZone, input.scope === "personal" ? (input.visibility === "partner" ? "partner" : "private") : "partner", user.id]);
    return NextResponse.json({ event: result.rows[0] }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Calendar event could not be created.");
    return NextResponse.json({ error: "Не удалось сохранить событие." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    if (!(await consumeRateLimit(`calendar:user:${user.id}`, 60, 3600))) return jsonTooManyRequests();
    const body: unknown = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте данные события." }, { status: 400 });
    const input = body as Record<string, unknown>;
    const id = typeof input.id === "string" ? input.id : "";
    const normalized = normalizeCalendarEvent(input);
    if (!UUID.test(id) || normalized.error || !normalized.event) return NextResponse.json({ error: normalized.error || "Событие не найдено." }, { status: 400 });
    const event = normalized.event;
    if (input.editScope === "one") {
      const splitAt = typeof input.splitAt === "string" ? input.splitAt : "";
      const splitTimestamp = new Date(splitAt);
      if (!splitAt || !Number.isFinite(splitTimestamp.getTime()) || splitTimestamp.toISOString() !== splitAt) {
        return NextResponse.json({ error: "Выберите корректное повторение серии." }, { status: 400 });
      }
      const client = await db.connect();
      let destroy = false;
      try {
        await client.query("BEGIN");
        const current = await client.query(`SELECT id, owner_user_id, couple_id, title, description, category, starts_at, ends_at, all_day, location, url, recurrence, reminders, time_zone, visibility
          FROM calendar_events WHERE id=$1 AND NOT (recurrence ? 'financeId') AND ((owner_user_id=$2 AND couple_id IS NULL)
            OR couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$2 LIMIT 1)) FOR UPDATE`, [id, user.id]);
        if (!current.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Событие не найдено." }, { status: 404 });
        }
        const existing = current.rows[0];
        const existingRecurrence = existing.recurrence && typeof existing.recurrence === "object" ? existing.recurrence : {};
        const zone = typeof existing.time_zone === "string" ? existing.time_zone : "UTC";
        const occurrenceDate = getCalendarFieldsAtInstant(splitAt, zone)?.date;
        const seriesEvent = {
          id: existing.id, startsAt: new Date(existing.starts_at).toISOString(), endsAt: existing.ends_at ? new Date(existing.ends_at).toISOString() : null,
          allDay: existing.all_day, timeZone: zone, recurrence: existingRecurrence, exceptions: [], overrides: [],
        };
        if (existingRecurrence.frequency === "none" || !occurrenceDate || !isSeriesOccurrence(seriesEvent, splitAt)
          || (existingRecurrence.until && existingRecurrence.until < occurrenceDate)) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Выбранное повторение больше недоступно." }, { status: 409 });
        }
        const prior = await client.query("SELECT override FROM calendar_event_exceptions WHERE event_id=$1 AND occurrence_start=$2::timestamptz FOR UPDATE", [id, splitAt]);
        if (prior.rowCount && !prior.rows[0].override) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Это повторение уже удалено." }, { status: 409 });
        }
        const occurrenceOverride = {
          title: event.title, description: event.description, category: event.category,
          startsAt: event.startsAt, endsAt: event.endsAt, allDay: event.allDay,
          location: event.location, url: event.url, reminders: event.reminders, timeZone: event.timeZone,
        };
        await client.query(`INSERT INTO calendar_event_exceptions (event_id, occurrence_start, created_by, override)
          VALUES ($1, $2::timestamptz, $3, $4::jsonb)
          ON CONFLICT (event_id, occurrence_start) DO UPDATE
          SET created_by=EXCLUDED.created_by, override=EXCLUDED.override, created_at=NOW()`,
        [id, splitAt, user.id, JSON.stringify(occurrenceOverride)]);
        await client.query("COMMIT");
        return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
        throw error;
      } finally {
        client.release(destroy);
      }
    }
    if (input.editScope === "future" && event.recurrence.frequency !== "none") {
      const splitAt = typeof input.splitAt === "string" ? input.splitAt : "";
      const splitDate = typeof input.splitDate === "string" ? input.splitDate : "";
      const splitTimestamp = new Date(splitAt);
      if (!splitAt || !Number.isFinite(splitTimestamp.getTime()) || splitTimestamp.toISOString() !== splitAt || !isValidDateOnly(splitDate)) {
        return NextResponse.json({ error: "Выберите корректное повторение серии." }, { status: 400 });
      }
      const client = await db.connect();
      let destroy = false;
      try {
        await client.query("BEGIN");
        const current = await client.query(`SELECT id, owner_user_id, couple_id, starts_at, recurrence
          FROM calendar_events WHERE id=$1 AND NOT (recurrence ? 'financeId') AND ((owner_user_id=$2 AND couple_id IS NULL)
            OR couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$2 LIMIT 1)) FOR UPDATE`, [id, user.id]);
        if (!current.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Событие не найдено." }, { status: 404 });
        }
        const existing = current.rows[0];
        const existingStartsAt = new Date(existing.starts_at).toISOString();
        const existingRecurrence = existing.recurrence && typeof existing.recurrence === "object" ? existing.recurrence : {};
        if (existingRecurrence.frequency === "none" || splitTimestamp < new Date(existing.starts_at)) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Повторение серии больше недоступно." }, { status: 409 });
        }
        if (existingStartsAt === splitAt) {
          const updated = await client.query(`UPDATE calendar_events SET title=$3, description=$4, category=$5, starts_at=$6::timestamptz, ends_at=$7::timestamptz,
            all_day=$8, location=$9, url=$10, recurrence=$11::jsonb, reminders=$12::jsonb, time_zone=$13::text,
            visibility=CASE WHEN couple_id IS NOT NULL THEN 'partner' ELSE $14 END, updated_at=NOW()
            WHERE id=$1 AND NOT (recurrence ? 'financeId') AND ((owner_user_id=$2 AND couple_id IS NULL) OR couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$2 LIMIT 1)) RETURNING id`,
          [id, user.id, event.title, event.description, event.category, event.startsAt, event.endsAt, event.allDay, event.location, event.url, JSON.stringify(event.recurrence), JSON.stringify(event.reminders), event.timeZone, input.visibility === "partner" ? "partner" : "private"]);
          if (!updated.rowCount) throw new Error("calendar_event_update_missing");
        } else {
          if (existingRecurrence.until && existingRecurrence.until < splitDate) {
            await client.query("ROLLBACK");
            return NextResponse.json({ error: "Выбранное повторение уже завершено." }, { status: 409 });
          }
          const [year, month, day] = splitDate.split("-").map(Number);
          const previousDate = new Date(Date.UTC(year, month - 1, day) - 86400000).toISOString().slice(0, 10);
          const oldRecurrence = { ...existingRecurrence, until: previousDate };
          await client.query("UPDATE calendar_events SET recurrence=$2::jsonb, updated_at=NOW() WHERE id=$1", [id, JSON.stringify(oldRecurrence)]);
          if (event.recurrence.until && event.recurrence.until < splitDate) throw new Error("calendar_recurrence_end_before_split");
          await client.query(`INSERT INTO calendar_events
            (owner_user_id, couple_id, title, description, category, starts_at, ends_at, all_day, location, url, recurrence, reminders, time_zone, visibility, created_by)
            SELECT owner_user_id, couple_id, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8, $9, $10, $11::jsonb, $12::jsonb, $13, $14, $15
            FROM calendar_events WHERE id=$1`,
          [id, user.id, event.title, event.description, event.category, event.startsAt, event.endsAt, event.allDay, event.location, event.url, JSON.stringify(event.recurrence), JSON.stringify(event.reminders), event.timeZone, input.visibility === "partner" ? "partner" : "private", user.id]);
        }
        await client.query("COMMIT");
        return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
        throw error;
      } finally {
        client.release(destroy);
      }
    }
    const result = await db.query(`UPDATE calendar_events SET title=$3, description=$4, category=$5, starts_at=$6::timestamptz, ends_at=$7::timestamptz,
      all_day=$8, location=$9, url=$10, recurrence=$11::jsonb, reminders=$12::jsonb, time_zone=$13::text,
      visibility=CASE WHEN couple_id IS NOT NULL THEN 'partner' ELSE $14 END, updated_at=NOW()
      WHERE id=$1 AND NOT (recurrence ? 'financeId') AND ((owner_user_id=$2 AND couple_id IS NULL) OR couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$2 LIMIT 1))
      RETURNING id`, [id, user.id, event.title, event.description, event.category, event.startsAt, event.endsAt, event.allDay, event.location, event.url, JSON.stringify(event.recurrence), JSON.stringify(event.reminders), event.timeZone, input.visibility === "partner" ? "partner" : "private"]);
    if (!result.rowCount) return NextResponse.json({ error: "Событие не найдено." }, { status: 404 });
    return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Calendar event could not be updated.");
    return NextResponse.json({ error: "Не удалось изменить событие." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    if (!(await consumeRateLimit(`calendar:user:${user.id}`, 60, 3600))) return jsonTooManyRequests();
    const url = new URL(request.url);
    const id = url.searchParams.get("id") || "";
    const occurrenceStart = url.searchParams.get("occurrenceStart");
    const occurrenceDate = url.searchParams.get("occurrenceDate");
    const deleteScope = url.searchParams.get("scope") || "series";
    if (!UUID.test(id)) return NextResponse.json({ error: "Событие не найдено." }, { status: 404 });
    if (deleteScope === "future") {
      const parsed = occurrenceStart ? new Date(occurrenceStart) : null;
      if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString() !== occurrenceStart || !occurrenceDate || !isValidDateOnly(occurrenceDate)) {
        return NextResponse.json({ error: "Выберите корректное повторение." }, { status: 400 });
      }
      const client = await db.connect();
      let destroy = false;
      try {
        await client.query("BEGIN");
        const current = await client.query(`SELECT id, starts_at, recurrence FROM calendar_events
          WHERE id=$1 AND NOT (recurrence ? 'financeId') AND ((owner_user_id=$2 AND couple_id IS NULL)
            OR couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$2 LIMIT 1)) FOR UPDATE`, [id, user.id]);
        if (!current.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Событие не найдено." }, { status: 404 });
        }
        const existing = current.rows[0];
        const recurrence = existing.recurrence && typeof existing.recurrence === "object" ? existing.recurrence : {};
        if (recurrence.frequency === "none" || parsed < new Date(existing.starts_at) || recurrence.until && recurrence.until < occurrenceDate) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Повторение больше недоступно." }, { status: 409 });
        }
        if (parsed.getTime() === new Date(existing.starts_at).getTime()) {
          await client.query("DELETE FROM calendar_events WHERE id=$1", [id]);
        } else {
          const [year, month, day] = occurrenceDate.split("-").map(Number);
          const previousDate = new Date(Date.UTC(year, month - 1, day) - 86400000).toISOString().slice(0, 10);
          await client.query("UPDATE calendar_events SET recurrence=jsonb_set(recurrence, '{until}', to_jsonb($2::text), true), updated_at=NOW() WHERE id=$1", [id, previousDate]);
        }
        await client.query("COMMIT");
        return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
        throw error;
      } finally {
        client.release(destroy);
      }
    }
    if (occurrenceStart !== null) {
      if (deleteScope !== "one") return NextResponse.json({ error: "Выберите действие с повторением." }, { status: 400 });
      const parsed = new Date(occurrenceStart);
      if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== occurrenceStart) return NextResponse.json({ error: "Выберите корректное повторение." }, { status: 400 });
      const exception = await db.query(`WITH target AS MATERIALIZED (
          SELECT e.id FROM calendar_events e
          WHERE e.id=$1 AND NOT (e.recurrence ? 'financeId') AND e.recurrence->>'frequency' <> 'none'
            AND ((e.owner_user_id=$3 AND e.couple_id IS NULL) OR e.couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$3 LIMIT 1))
        ), inserted AS (
          INSERT INTO calendar_event_exceptions (event_id, occurrence_start, created_by)
          SELECT target.id, $2::timestamptz, $3 FROM target
          ON CONFLICT (event_id, occurrence_start) DO UPDATE
          SET created_by=EXCLUDED.created_by, override=NULL, created_at=NOW()
          RETURNING event_id
        )
        SELECT id FROM target`, [id, occurrenceStart, user.id]);
      if (!exception.rowCount) return NextResponse.json({ error: "Повторение не найдено." }, { status: 404 });
      return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
    }
    const result = await db.query(`DELETE FROM calendar_events WHERE id=$1 AND NOT (recurrence ? 'financeId') AND ((owner_user_id=$2 AND couple_id IS NULL)
      OR couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$2 LIMIT 1))`, [id, user.id]);
    if (!result.rowCount) return NextResponse.json({ error: "Событие не найдено." }, { status: 404 });
    return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Calendar event could not be deleted.");
    return NextResponse.json({ error: "Не удалось удалить событие." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
