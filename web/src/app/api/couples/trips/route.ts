import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { db, inOfflineTransaction } from "@/lib/offline-db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { isValidDateOnly } from "@/lib/calendar-core.mjs";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", Vary: "Cookie" };

async function context() {
  const user = await getCurrentUser();
  if (!user) return { response: NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore }) };
  const membership = await db.query("SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1", [user.id]);
  if (!membership.rows[0]) return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore }) };
  if (!(await consumeRateLimit(`trips:${user.id}`, 120, 3600))) return { response: jsonTooManyRequests() };
  return { user, coupleId: String(membership.rows[0].couple_id) };
}

function parseTrip(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const country = typeof input.country === "string" ? input.country.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const startsOn = input.startsOn;
  const endsOn = input.endsOn;
  const cities = Array.isArray(input.cities) ? input.cities : typeof input.city === "string" ? [input.city] : [];
  const cleanCities = cities.filter((city): city is string => typeof city === "string").map((city) => city.trim()).filter(Boolean);
  if (cleanCities.length !== cities.length) return null;
  if (!title || title.length > 160 || country.length > 100 || description.length > 5000 || cleanCities.length > 20 || cleanCities.some((city) => city.length > 100)
    || typeof startsOn !== "string" || !isValidDateOnly(startsOn) || typeof endsOn !== "string" || !isValidDateOnly(endsOn) || endsOn < startsOn) return null;
  if (input.status !== undefined && !["planned", "completed", "archived"].includes(String(input.status))) return null;
  const status = input.status === "completed" || input.status === "archived" ? input.status : "planned";
  return { title, country, cities: cleanCities, startsOn, endsOn, description, status };
}

async function syncTripCalendar(client: PoolClient, userId: string, coupleId: string, trip: { id: string; title: string; description: string; starts_on: string; ends_on: string; cities?: string[] }) {
  const location = Array.isArray(trip.cities) ? trip.cities.join(", ").slice(0, 240) : "";
  const event = await client.query(`INSERT INTO calendar_events
      (owner_user_id, couple_id, title, description, category, starts_at, ends_at, all_day, location, time_zone, visibility, created_by, trip_id)
    VALUES (NULL,$1,$2,$3,'trip',$4::date::timestamp AT TIME ZONE 'UTC',($5::date + 1)::timestamp AT TIME ZONE 'UTC',TRUE,NULLIF($6,''),'UTC','partner',$7,$8)
    ON CONFLICT (couple_id, trip_id) WHERE trip_id IS NOT NULL DO UPDATE SET
      title=EXCLUDED.title, description=EXCLUDED.description, starts_at=EXCLUDED.starts_at, ends_at=EXCLUDED.ends_at,
      location=EXCLUDED.location, updated_at=NOW()
    RETURNING id`, [coupleId, trip.title, trip.description, trip.starts_on, trip.ends_on, location, userId, trip.id]);
  const eventId = event.rows[0].id as string;
  await client.query(`UPDATE couple_albums SET trip_id=$3, starts_on=$4::date, ends_on=$5::date, updated_at=NOW()
    WHERE couple_id=$1 AND calendar_event_id=$2 AND trip_id IS NULL`, [coupleId, eventId, trip.id, trip.starts_on, trip.ends_on]);
  await client.query(`INSERT INTO couple_albums (couple_id,title,description,starts_on,ends_on,calendar_event_id,trip_id,created_by)
    VALUES ($1,$2,'Воспоминания о путешествии',$3::date,$4::date,$5,$6,$7)
    ON CONFLICT (couple_id,trip_id) WHERE trip_id IS NOT NULL DO UPDATE SET
      starts_on=EXCLUDED.starts_on, ends_on=EXCLUDED.ends_on, updated_at=NOW()`, [coupleId, trip.title, trip.starts_on, trip.ends_on, eventId, trip.id, userId]);
  return eventId;
}

export async function GET() {
  try {
    const auth = await context();
    if ("response" in auth) return auth.response;
    const client = await db.connect();
    let destroy = false;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM couples WHERE id=$1 FOR UPDATE", [auth.coupleId]);
      // Upgrade legacy travel cards in the authenticated couple scope without dropping their data.
      const legacy = await client.query(`SELECT e.id,e.title,e.body,e.details,e.created_by,e.calendar_event_id,e.created_at
        FROM couple_entries e WHERE e.couple_id=$1 AND e.kind='collection' AND e.collection_category='travel'
        ORDER BY e.created_at,e.id FOR UPDATE`, [auth.coupleId]);
      for (const row of legacy.rows) {
        const details = row.details && typeof row.details === "object" ? row.details as Record<string, unknown> : {};
        const start = typeof details.startsOn === "string" && isValidDateOnly(details.startsOn) ? details.startsOn : new Date(row.created_at).toISOString().slice(0, 10);
        const end = typeof details.endsOn === "string" && isValidDateOnly(details.endsOn) && details.endsOn >= start ? details.endsOn : start;
        const cities = Array.isArray(details.cities) ? details.cities : typeof details.city === "string" ? [details.city] : [];
        const created = await client.query(`INSERT INTO couple_trips (couple_id,source_entry_id,title,country,cities,starts_on,ends_on,description,created_by)
          VALUES ($1,$2,$3,$4,$5::text[],$6::date,$7::date,$8,$9)
          ON CONFLICT (couple_id,source_entry_id) WHERE source_entry_id IS NOT NULL DO NOTHING RETURNING id`,
        [auth.coupleId,row.id,String(row.title).slice(0,160),typeof details.country === "string" ? details.country.slice(0,100) : "",cities.filter((item): item is string => typeof item === "string").slice(0,20),start,end,String(row.body ?? "").slice(0,5000),row.created_by]);
        const tripId = created.rows[0]?.id ?? (await client.query("SELECT id FROM couple_trips WHERE couple_id=$1 AND source_entry_id=$2", [auth.coupleId,row.id])).rows[0]?.id;
        if (tripId && row.calendar_event_id) await client.query("UPDATE calendar_events SET trip_id=$3 WHERE couple_id=$1 AND id=$2 AND trip_id IS NULL", [auth.coupleId,row.calendar_event_id,tripId]);
      }
      const trips = await client.query(`SELECT t.id,t.title,t.country,t.cities,t.starts_on::text AS "startsOn",t.ends_on::text AS "endsOn",t.description,t.status,
          t.cover_photo_id AS "coverPhotoId",t.source_entry_id AS "sourceEntryId",t.created_at AS "createdAt",t.updated_at AS "updatedAt",
          e.id AS "calendarEventId",a.id AS "albumId",a.cover_photo_id AS "albumCoverPhotoId",
          (SELECT count(*)::int FROM trip_itinerary_items i WHERE i.couple_id=t.couple_id AND i.trip_id=t.id) AS "itineraryCount",
          (SELECT count(*)::int FROM trip_bookings b WHERE b.couple_id=t.couple_id AND b.trip_id=t.id) AS "bookingCount",
          (SELECT count(*)::int FROM trip_packing_items p WHERE p.couple_id=t.couple_id AND p.trip_id=t.id) AS "packingCount",
          (SELECT count(*)::int FROM couple_entries task WHERE task.couple_id=t.couple_id AND task.trip_id=t.id AND task.completed_at IS NOT NULL) AS "completedTaskCount",
          (SELECT count(*)::int FROM couple_entries task WHERE task.couple_id=t.couple_id AND task.trip_id=t.id) AS "taskCount"
        FROM couple_trips t
        LEFT JOIN calendar_events e ON e.couple_id=t.couple_id AND e.trip_id=t.id
        LEFT JOIN couple_albums a ON a.couple_id=t.couple_id AND a.trip_id=t.id
        WHERE t.couple_id=$1 ORDER BY CASE t.status WHEN 'planned' THEN 0 WHEN 'completed' THEN 1 ELSE 2 END,t.starts_on,t.created_at DESC`, [auth.coupleId]);
      for (const trip of trips.rows) {
        // Background snapshots must not rewrite healthy links or invalidate an
        // existing calendar edit on another device.
        if (inOfflineTransaction() && trip.calendarEventId && trip.albumId) continue;
        await syncTripCalendar(client, auth.user.id, auth.coupleId, { id: trip.id, title: trip.title, description: trip.description, starts_on: trip.startsOn, ends_on: trip.endsOn, cities: trip.cities });
      }
      const lists = [
        await client.query(`SELECT id,trip_id AS "tripId",trip_date::text AS "tripDate",title,starts_at AS "startsAt",location,description,url,sort_order AS "sortOrder",completed,place_entry_id AS "placeEntryId",calendar_event_id AS "calendarEventId" FROM trip_itinerary_items WHERE couple_id=$1 ORDER BY trip_date,sort_order,starts_at NULLS FIRST`, [auth.coupleId]),
        await client.query(`SELECT id,trip_id AS "tripId",booking_type AS "bookingType",title,starts_at AS "startsAt",ends_at AS "endsAt",address,reference,amount::text,currency,url,comment,departure,arrival,status FROM trip_bookings WHERE couple_id=$1 ORDER BY starts_at NULLS LAST,created_at`, [auth.coupleId]),
        await client.query(`SELECT id,trip_id AS "tripId",category,title,quantity::text,assignee_id AS "assigneeId",ready,sort_order AS "sortOrder" FROM trip_packing_items WHERE couple_id=$1 ORDER BY trip_id,ready,sort_order,created_at`, [auth.coupleId]),
        await client.query(`SELECT id,title,body AS description,details->>'dueDate' AS "dueDate",details->>'priority' AS priority,details->>'assignee' AS assignee,COALESCE(details->>'reminderDaysBefore','0') AS "reminderDaysBefore",completed_at AS "completedAt",trip_id AS "tripId" FROM couple_entries WHERE couple_id=$1 AND kind='collection' AND collection_category='task' ORDER BY starts_at NULLS LAST,created_at`, [auth.coupleId]),
      ];
      await client.query("COMMIT");
      return NextResponse.json({ trips: trips.rows, itinerary: lists[0].rows, bookings: lists[1].rows, packing: lists[2].rows, tasks: lists[3].rows }, { headers: noStore });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
      throw error;
    } finally { client.release(destroy); }
  } catch {
    console.error("Trips could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить путешествия." }, { status: 500, headers: noStore });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const auth = await context();
    if ("response" in auth) return auth.response;
    const trip = parseTrip(await readBoundedJson(request, 16 * 1024));
    if (!trip) return NextResponse.json({ error: "Проверьте название и даты путешествия." }, { status: 400, headers: noStore });
    const client = await db.connect();
    let destroy = false;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM couples WHERE id=$1 FOR UPDATE", [auth.coupleId]);
      const result = await client.query(`INSERT INTO couple_trips (couple_id,title,country,cities,starts_on,ends_on,description,status,created_by)
        VALUES ($1,$2,$3,$4::text[],$5::date,$6::date,$7,$8,$9)
        RETURNING id,title,country,cities,starts_on::text AS "startsOn",ends_on::text AS "endsOn",description,status,created_at AS "createdAt"`,
      [auth.coupleId,trip.title,trip.country,trip.cities,trip.startsOn,trip.endsOn,trip.description,trip.status,auth.user.id]);
      const saved = result.rows[0];
      await syncTripCalendar(client, auth.user.id, auth.coupleId, { id: saved.id, title: saved.title, description: saved.description, starts_on: saved.startsOn, ends_on: saved.endsOn, cities: saved.cities });
      await client.query("COMMIT");
      return NextResponse.json({ trip: saved }, { status: 201, headers: noStore });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
      throw error;
    } finally { client.release(destroy); }
  } catch {
    console.error("Trip could not be created.");
    return NextResponse.json({ error: "Не удалось создать путешествие." }, { status: 500, headers: noStore });
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const auth = await context();
    if ("response" in auth) return auth.response;
    const body = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте данные путешествия." }, { status: 400, headers: noStore });
    const input = body as Record<string, unknown>;
    if (typeof input.id !== "string") return NextResponse.json({ error: "Путешествие не найдено." }, { status: 404, headers: noStore });
    const client = await db.connect();
    let destroy = false;
    try {
      await client.query("BEGIN");
      const existing = await client.query("SELECT id,title,country,cities,starts_on AS \"startsOn\",ends_on AS \"endsOn\",description,status FROM couple_trips WHERE couple_id=$1 AND id=$2 FOR UPDATE", [auth.coupleId,input.id]);
      if (!existing.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Путешествие не найдено." }, { status: 404, headers: noStore }); }
      const merged = input.action === "archive" ? { ...existing.rows[0], status: "archived" }
        : input.action === "restore" ? { ...existing.rows[0], status: "planned" }
          : { ...existing.rows[0], ...input };
      const trip = parseTrip(merged);
      if (!trip) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Проверьте название и даты путешествия." }, { status: 400, headers: noStore }); }
      const saved = await client.query(`UPDATE couple_trips SET title=$3,country=$4,cities=$5::text[],starts_on=$6::date,ends_on=$7::date,description=$8,status=$9,updated_at=NOW()
        WHERE couple_id=$1 AND id=$2 RETURNING id,title,country,cities,starts_on::text AS "startsOn",ends_on::text AS "endsOn",description,status`,
      [auth.coupleId,input.id,trip.title,trip.country,trip.cities,trip.startsOn,trip.endsOn,trip.description,trip.status]);
      await syncTripCalendar(client, auth.user.id, auth.coupleId, { id: saved.rows[0].id,title: saved.rows[0].title,description: saved.rows[0].description,starts_on: saved.rows[0].startsOn,ends_on: saved.rows[0].endsOn,cities: saved.rows[0].cities });
      await client.query("COMMIT");
      return NextResponse.json({ trip: saved.rows[0] }, { headers: noStore });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
      throw error;
    } finally { client.release(destroy); }
  } catch {
    console.error("Trip could not be updated.");
    return NextResponse.json({ error: "Не удалось сохранить путешествие." }, { status: 500, headers: noStore });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const auth = await context();
    if ("response" in auth) return auth.response;
    const tripId = new URL(request.url).searchParams.get("id") || "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(tripId)) {
      return NextResponse.json({ error: "Путешествие не найдено." }, { status: 404, headers: noStore });
    }
    const client = await db.connect();
    let destroy = false;
    try {
      await client.query("BEGIN");
      const trip = await client.query(`SELECT source_entry_id FROM couple_trips WHERE id=$1 AND couple_id=$2 FOR UPDATE`, [tripId,auth.coupleId]);
      if (!trip.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Путешествие не найдено." }, { status: 404, headers: noStore }); }
      const itineraryEvents = await client.query(`SELECT calendar_event_id FROM trip_itinerary_items
        WHERE couple_id=$1 AND trip_id=$2 AND calendar_event_id IS NOT NULL`, [auth.coupleId,tripId]);
      const eventIds = itineraryEvents.rows.map((row) => String(row.calendar_event_id));
      if (eventIds.length) await client.query(`DELETE FROM calendar_events WHERE couple_id=$1 AND category='trip-itinerary' AND id=ANY($2::uuid[])`, [auth.coupleId,eventIds]);
      await client.query("DELETE FROM calendar_events WHERE couple_id=$1 AND trip_id=$2 AND category='trip'", [auth.coupleId,tripId]);
      const sourceEntryId = trip.rows[0].source_entry_id;
      if (sourceEntryId) await client.query(`DELETE FROM couple_entries WHERE id=$1 AND couple_id=$2 AND kind='collection' AND collection_category='travel'`, [sourceEntryId,auth.coupleId]);
      await client.query("DELETE FROM couple_trips WHERE id=$1 AND couple_id=$2", [tripId,auth.coupleId]);
      await client.query("COMMIT");
      return NextResponse.json({ success: true }, { headers: noStore });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
      throw error;
    } finally { client.release(destroy); }
  } catch {
    console.error("Trip could not be deleted.");
    return NextResponse.json({ error: "Не удалось удалить путешествие." }, { status: 500, headers: noStore });
  }
}
