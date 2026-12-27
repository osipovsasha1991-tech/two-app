import { buildVehicleEvents, vehicleSelect } from "@/lib/vehicle-core.mjs";
import { birthdaySources } from "@/lib/birthday-sources";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, jsonTooManyRequests } from "@/lib/security";
import { buildAutomaticCalendarEvents, expandCalendarEvents, normalizeDateOnlyValue, daysInclusive } from "@/lib/calendar-core.mjs";
import { dateLabel } from "@/lib/notification-core.mjs";
import { collectHomeSections, currentHomeEvent, homeEventLimit, relationshipDuration, selectHomeEvents } from "@/lib/home-summary-core.mjs";
import { dateInTimeZone, normalizeTimeZone } from "@/lib/notification-time-core.mjs";
import { safeDatabaseDiagnostic } from "@/lib/db-diagnostics-core.mjs";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", "Vary": "Cookie" };

async function queryAtStage(stage: string, sql: string, values?: unknown[]) {
  try { return await db.query(sql, values); }
  catch (cause) {
    const error = new Error("Home summary query failed", { cause });
    Object.defineProperty(error, "diagnosticStage", { value: stage });
    throw error;
  }
}

function dateOnly(value: unknown): string | null {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/u.test(value)) return value.slice(0, 10);
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10);
  return null;
}

function dateAtTimeZone(value: unknown, timeZone: string): string | null {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value)) return value;
  if (value instanceof Date || typeof value === "string") return dateInTimeZone(value, timeZone) ?? dateOnly(value);
  return null;
}

export async function GET(request: Request) {
  const requestId = randomUUID();
  let failureStage = "authenticate";
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
    if (!(await consumeRateLimit(`home-summary:user:${user.id}`, 120, 3600))) return jsonTooManyRequests();

    failureStage = "load_couple";
    const membership = await queryAtStage("load_couple", `SELECT c.id, c.name, c.created_at, c.cover_photo_id, cm.role FROM couple_members cm
      JOIN couples c ON c.id=cm.couple_id WHERE cm.user_id=$1 LIMIT 1`, [user.id]);
    const couple = membership.rows[0] ?? null;
    const timeZone = normalizeTimeZone(request.headers.get("x-two-time-zone"));
    const now = new Date();
    const todayDate = dateInTimeZone(now, timeZone) ?? now.toISOString().slice(0, 10);
    const createdDate = dateAtTimeZone(couple?.created_at, timeZone);
    const daysInTwo = createdDate ? daysInclusive(createdDate, todayDate) : null;
    const rangeEnd = new Date(now.getTime() + 120 * 86400000);
    const sections = await collectHomeSections({
      nextEvents: async () => {
        const calendarStart = new Date(todayDate + "T00:00:00Z");
        // Include today's all-day entries in either hemisphere and overnight occurrences.
        const lower = new Date(Math.min(calendarStart.getTime(), now.getTime() - 86400000));
        const [events, birthdays, relationshipDates, children, vehicles] = await Promise.all([
          queryAtStage("load_events", `SELECT id, couple_id, trip_id, title, description, category, starts_at, ends_at, all_day,
              location, url, recurrence, reminders, time_zone, visibility
            FROM calendar_events AS event
            WHERE (starts_at < $2::timestamptz AND (COALESCE(ends_at, starts_at) >= $1::timestamptz
              OR (recurrence->>'frequency' <> 'none' AND (recurrence->>'until' IS NULL OR (recurrence->>'until')::date >= $1::date))))
              OR EXISTS (SELECT 1 FROM calendar_event_exceptions ex WHERE ex.event_id = event.id
                AND ex.override IS NOT NULL AND (ex.override->>'startsAt')::timestamptz < $2::timestamptz
                AND COALESCE(ex.override->>'endsAt', ex.override->>'startsAt')::timestamptz >= $1::timestamptz)
            ORDER BY starts_at LIMIT 500`, [lower, rangeEnd]),
          queryAtStage("load_birthdays", `SELECT p.user_id, p.display_name, p.birthday, p.birthday_visibility FROM profiles p
            WHERE p.birthday IS NOT NULL AND (p.user_id=$1 OR (p.birthday_visibility = 'partner' AND p.user_id IN (
              SELECT cm.user_id FROM couple_members cm WHERE cm.couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1)
            )))`, [user.id]),
          queryAtStage("load_relationship_dates", "SELECT id, kind, title, event_date, show_in_calendar, show_on_home, sensitive FROM relationship_dates"),
          queryAtStage("load_children", birthdaySources(false)),
          queryAtStage("load_vehicles", vehicleSelect),
        ]);
        const exceptions = events.rows.length
          ? await queryAtStage("load_event_exceptions", "SELECT event_id, occurrence_start, override FROM calendar_event_exceptions WHERE event_id=ANY($1::uuid[])", [events.rows.map((row) => row.id)])
          : { rows: [] as Array<{ event_id: string; occurrence_start: Date | string; override: unknown }> };
        const exceptionsByEvent = new Map<string, string[]>();
        const overridesByEvent = new Map<string, Array<{ occurrenceStart: string; override: Record<string, unknown> }>>();
        for (const row of exceptions.rows) {
          const key = String(row.event_id);
          const occurrenceStart = new Date(row.occurrence_start).toISOString();
          if (row.override && typeof row.override === "object" && !Array.isArray(row.override)) {
            overridesByEvent.set(key, [...(overridesByEvent.get(key) ?? []), { occurrenceStart, override: row.override }]);
          } else {
            exceptionsByEvent.set(key, [...(exceptionsByEvent.get(key) ?? []), occurrenceStart]);
          }
        }
        const regular = events.rows.map((row) => ({
          id: row.id, tripId: row.trip_id ?? null, title: row.title, description: row.description, category: row.category,
          startsAt: row.starts_at, endsAt: row.ends_at, allDay: row.all_day, location: row.location, url: row.url,
          recurrence: row.recurrence, reminders: row.reminders, timeZone: row.time_zone, scope: row.couple_id ? "couple" : "personal",
          exceptions: exceptionsByEvent.get(String(row.id)) ?? [], overrides: overridesByEvent.get(String(row.id)) ?? [],
        }));
        const automatic = buildAutomaticCalendarEvents({ birthdays: birthdays.rows, relationshipDates: relationshipDates.rows, children: children.rows }, calendarStart, rangeEnd, "home");
        const vehicleEvents = buildVehicleEvents(vehicles.rows, calendarStart, rangeEnd);
        return [...expandCalendarEvents(regular, lower, rangeEnd), ...expandCalendarEvents([...automatic, ...vehicleEvents], calendarStart, rangeEnd)]
          .filter(event => currentHomeEvent({
            startsAt: event.occurrenceStart, endsAt: event.occurrenceEnd, allDay: event.allDay,
          }, now.getTime(), todayDate))
          .sort((left, right) => left.occurrenceStart.localeCompare(right.occurrenceStart))
          // Keep a spare candidate until the independently loaded relationship counter is available.
          .slice(0, homeEventLimit + 1)
          .map((event) => ({ id: event.id, title: event.title, startsAt: event.occurrenceStart, endsAt: event.occurrenceEnd ?? null,
            seriesOccurrenceStart: event.seriesOccurrenceStart, allDay: event.allDay, category: event.category,
            relativeDate: dateLabel(event.allDay ? event.occurrenceStart.slice(0,10) : dateInTimeZone(event.occurrenceStart,timeZone) ?? event.occurrenceStart.slice(0,10), todayDate) }));
      },
      relationship: async () => {
        const result = await queryAtStage("load_relationship_dates", `SELECT id, event_date FROM relationship_dates
          WHERE kind='relationship_start' AND show_on_home=TRUE ORDER BY event_date LIMIT 1`);
        const startDate = normalizeDateOnlyValue(result.rows[0]?.event_date);
        if (startDate) {
          return { sourceId: result.rows[0].id, daysTogether: daysInclusive(startDate, todayDate), daysInTwo, daysFromRelationshipStart: true, duration: relationshipDuration(startDate, todayDate), startDate };
        }
        return { daysTogether: daysInTwo, daysInTwo, daysFromRelationshipStart: false, duration: null, startDate: null };
      },
      nextTrip: async () => {
        const result = await queryAtStage("load_trips", `SELECT t.id AS "tripId", t.title, t.starts_on, t.ends_on, e.id AS "calendarEventId"
          FROM couple_trips t LEFT JOIN calendar_events e ON e.couple_id=t.couple_id AND e.trip_id=t.id
          WHERE t.status='planned' AND t.ends_on >= CURRENT_DATE
          ORDER BY t.starts_on, t.created_at LIMIT 1`);
        const trip = result.rows[0];
        if (!trip) return null;
        const startsOn = normalizeDateOnlyValue(trip.starts_on);
        if (!startsOn) return null;
        const daysUntil = Math.max(0, Math.ceil((new Date(`${startsOn}T00:00:00.000Z`).getTime() - new Date(`${todayDate}T00:00:00.000Z`).getTime()) / 86400000));
        return { id: trip.calendarEventId ?? trip.tripId, tripId: trip.tripId, calendarEventId: trip.calendarEventId ?? null,
          title: trip.title, startsAt: `${startsOn}T00:00:00.000Z`, allDay: true, category: "trip", daysUntil };
      },
      nextTasks: async () => (await queryAtStage("load_tasks", `SELECT id, title, details->>'dueDate' AS "dueDate", details->>'priority' AS priority, details->>'assignee' AS assignee
        FROM couple_entries WHERE kind='collection' AND collection_category IN ('task','goal') AND completed_at IS NULL
          AND details->>'dueDate' IS NOT NULL AND COALESCE(details->>'status','open') <> 'done'
        ORDER BY (details->>'dueDate')::date, created_at LIMIT 3`)).rows,
      partnerWishlist: async () => (await queryAtStage("load_wishlist", `SELECT id, title, category, priority, price, currency FROM wishlist_items
        WHERE owner_user_id <> $1 AND visibility='partner' AND status='want' ORDER BY priority, created_at DESC LIMIT 3`, [user.id])).rows,
      suggestions: async () => {
        const result = await queryAtStage("load_preferences", `SELECT category_label, answer FROM user_preferences
          WHERE user_id <> $1 AND visibility='partner' ORDER BY created_at DESC LIMIT 8`, [user.id]);
        const index = result.rows.length ? Math.floor(Date.now() / (7 * 86400000)) % result.rows.length : -1;
        return index >= 0 ? [{ category: result.rows[index].category_label, answer: result.rows[index].answer }] : [];
      },
      recentMemories: async () => (await queryAtStage("load_recent_memories", "SELECT id, caption, taken_at, created_at FROM couple_photos ORDER BY created_at DESC LIMIT 3")).rows
        .map((photo) => ({ ...photo, url: `/api/couples/photos/${photo.id}` })),
      onThisDay: async () => (await queryAtStage("load_on_this_day", `SELECT id, caption, taken_at FROM couple_photos
        WHERE taken_at IS NOT NULL AND EXTRACT(MONTH FROM taken_at)=EXTRACT(MONTH FROM CURRENT_DATE)
          AND EXTRACT(DAY FROM taken_at)=EXTRACT(DAY FROM CURRENT_DATE)
          AND EXTRACT(YEAR FROM taken_at)<EXTRACT(YEAR FROM CURRENT_DATE)
        ORDER BY taken_at DESC LIMIT 3`)).rows.map((photo) => ({ ...photo, url: `/api/couples/photos/${photo.id}` })),
      financeOverview: async () => (await queryAtStage("load_finance", `SELECT currency,SUM(amount)::numeric(18,4)::text AS amount,COUNT(*)::int AS "expenseCount"
        FROM couple_finance_expenses WHERE couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1)
          AND paid_on >= date_trunc('month', CURRENT_DATE)::date GROUP BY currency ORDER BY currency`, [user.id])).rows,
    }, (section, error) => {
      console.error("Home summary section failed.", safeDatabaseDiagnostic(error, `load_${section}`, requestId));
    });

    const data = sections.data as Record<string, unknown>;
    const relationship = data.relationship as { sourceId?: string; daysTogether: number | null; daysInTwo: number | null; daysFromRelationshipStart: boolean; duration: { years: number; months: number; days: number } | null; startDate: string | null } | undefined;
    return NextResponse.json({
      couple: couple ? {
        id: couple.id, name: couple.name, role: couple.role,
        coverPhotoUrl: couple.cover_photo_id ? `/api/couples/photos/${couple.cover_photo_id}` : null,
      } : null,
      ...(relationship ? { daysTogether: relationship.daysTogether, daysInTwo: relationship.daysInTwo, daysFromRelationshipStart: relationship.daysFromRelationshipStart, relationshipDuration: relationship.duration, relationshipStartDate: relationship.startDate } : {}),
      ...(Object.hasOwn(data, "nextEvents") ? { nextEvents: selectHomeEvents(data.nextEvents, couple ? relationship : undefined, todayDate) } : {}),
      ...(Object.hasOwn(data, "nextTrip") ? { nextTrip: data.nextTrip } : {}),
      ...(Object.hasOwn(data, "nextTasks") ? { nextTasks: data.nextTasks } : {}),
      ...(Object.hasOwn(data, "partnerWishlist") ? { partnerWishlist: data.partnerWishlist } : {}),
      ...(Object.hasOwn(data, "suggestions") ? { suggestions: data.suggestions } : {}),
      ...(Object.hasOwn(data, "recentMemories") ? { recentMemories: data.recentMemories } : {}),
      ...(Object.hasOwn(data, "onThisDay") ? { onThisDay: data.onThisDay } : {}),
      ...(Object.hasOwn(data, "financeOverview") ? { financeOverview: data.financeOverview } : {}),
      errors: sections.errors,
    }, { headers: noStore });
  } catch (error) {
    console.error("Home summary could not be loaded.", safeDatabaseDiagnostic(error, failureStage, requestId));
    return NextResponse.json({ error: "Не удалось обновить главную.", requestId }, { status: 500, headers: noStore });
  }
}
