import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, jsonTooManyRequests } from "@/lib/security";
import { buildAutomaticCalendarEvents, expandCalendarEvents } from "@/lib/calendar-core.mjs";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", "Vary": "Cookie" };

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
    if (!(await consumeRateLimit(`home-summary:user:${user.id}`, 120, 3600))) return jsonTooManyRequests();

    const membership = await db.query(`SELECT c.id, c.name, c.created_at, c.cover_photo_id, cm.role FROM couple_members cm
      JOIN couples c ON c.id=cm.couple_id WHERE cm.user_id=$1 LIMIT 1`, [user.id]);
    const couple = membership.rows[0] ?? null;
    const now = new Date();
    const rangeEnd = new Date(now.getTime() + 120 * 86400000);
    const personalEvents = await db.query(`SELECT id, trip_id, owner_user_id, couple_id, title, description, category, starts_at, ends_at, all_day,
        location, url, recurrence, reminders, time_zone, visibility
      FROM calendar_events
      WHERE starts_at < $2::timestamptz AND ((all_day AND COALESCE(ends_at, starts_at) >= date_trunc('day', $1::timestamptz))
        OR COALESCE(ends_at, starts_at) >= $1::timestamptz
        OR (recurrence->>'frequency' <> 'none' AND (recurrence->>'until' IS NULL OR (recurrence->>'until')::date >= $1::date)))
      ORDER BY starts_at LIMIT 500`, [now, rangeEnd]);
    const exceptions = personalEvents.rows.length
      ? await db.query("SELECT event_id, occurrence_start FROM calendar_event_exceptions WHERE event_id=ANY($1::uuid[])", [personalEvents.rows.map((row) => row.id)])
      : { rows: [] as Array<{ event_id: string; occurrence_start: Date | string }> };
    const exceptionsByEvent = new Map<string, string[]>();
    for (const row of exceptions.rows) {
      const key = String(row.event_id);
      exceptionsByEvent.set(key, [...(exceptionsByEvent.get(key) ?? []), new Date(row.occurrence_start).toISOString()]);
    }
    const events = personalEvents.rows.map((row) => ({
      id: row.id, tripId: row.trip_id ?? null, title: row.title, description: row.description, category: row.category,
      startsAt: row.starts_at, endsAt: row.ends_at, allDay: row.all_day, location: row.location, url: row.url,
      recurrence: row.recurrence, reminders: row.reminders, timeZone: row.time_zone, scope: row.couple_id ? "couple" : "personal",
      exceptions: exceptionsByEvent.get(String(row.id)) ?? [],
    }));

    const [birthdays, relationshipDates, children, partnerWishlist, partnerPreferences, photos, onThisDay, nextTasks] = await Promise.all([
      db.query(`SELECT p.user_id, p.display_name, p.birthday FROM profiles p
        WHERE p.birthday IS NOT NULL AND (p.user_id=$1 OR (p.birthday_visibility = 'partner' AND p.user_id IN (
          SELECT cm.user_id FROM couple_members cm WHERE cm.couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1)
        )))`, [user.id]),
      db.query("SELECT id, kind, title, event_date, show_in_calendar, show_on_home, sensitive FROM relationship_dates", []),
      db.query("SELECT id, display_name, birthday FROM couple_children WHERE show_in_calendar=TRUE", []),
      db.query(`SELECT id, title, category, priority, price, currency FROM wishlist_items
        WHERE owner_user_id <> $1 AND visibility='partner' AND status='want' ORDER BY priority, created_at DESC LIMIT 3`, [user.id]),
      db.query(`SELECT category_label, answer FROM user_preferences
        WHERE user_id <> $1 AND visibility='partner' ORDER BY created_at DESC LIMIT 8`, [user.id]),
      db.query("SELECT id, caption, taken_at, created_at FROM couple_photos ORDER BY created_at DESC LIMIT 3", []),
      db.query(`SELECT id, caption, taken_at FROM couple_photos
        WHERE taken_at IS NOT NULL AND EXTRACT(MONTH FROM taken_at)=EXTRACT(MONTH FROM CURRENT_DATE)
          AND EXTRACT(DAY FROM taken_at)=EXTRACT(DAY FROM CURRENT_DATE)
          AND EXTRACT(YEAR FROM taken_at)<EXTRACT(YEAR FROM CURRENT_DATE)
        ORDER BY taken_at DESC LIMIT 3`, []),
      db.query(`SELECT id, title, details->>'dueDate' AS "dueDate", details->>'priority' AS priority, details->>'assignee' AS assignee
        FROM couple_entries WHERE kind='collection' AND collection_category IN ('task','goal') AND completed_at IS NULL
          AND details->>'dueDate' IS NOT NULL AND COALESCE(details->>'status','open') <> 'done'
        ORDER BY (details->>'dueDate')::date, created_at LIMIT 3`, []),
    ]);
    const automatic = buildAutomaticCalendarEvents({ birthdays: birthdays.rows, relationshipDates: relationshipDates.rows, children: children.rows }, now, rangeEnd, "home");
    const recurringEvents = expandCalendarEvents([...events, ...automatic], now, rangeEnd)
      .sort((left, right) => left.occurrenceStart.localeCompare(right.occurrenceStart));
    const trip = recurringEvents.find((event) => ["trip", "travel", "holiday"].includes(event.category));
    const relationshipStart = relationshipDates.rows.find((row) => row.kind === "relationship_start" && row.show_on_home)?.event_date ?? null;
    const daysTogether = relationshipStart
      ? Math.max(1, Math.floor((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - Date.UTC(new Date(relationshipStart).getUTCFullYear(), new Date(relationshipStart).getUTCMonth(), new Date(relationshipStart).getUTCDate())) / 86400000) + 1)
      : couple ? Math.max(1, Math.floor((now.getTime() - new Date(couple.created_at).getTime()) / 86400000) + 1) : null;

    const suggestionIndex = partnerPreferences.rows.length
      ? Math.floor(Date.now() / (7 * 86400000)) % partnerPreferences.rows.length
      : -1;

    return NextResponse.json({
      couple: couple ? {
        id: couple.id, name: couple.name, role: couple.role,
        coverPhotoUrl: couple.cover_photo_id ? `/api/couples/photos/${couple.cover_photo_id}` : null,
      } : null,
      daysTogether,
      daysFromRelationshipStart: Boolean(relationshipStart),
      nextEvents: recurringEvents.slice(0, 3).map((event) => ({ id: event.id, title: event.title, startsAt: event.occurrenceStart, allDay: event.allDay, category: event.category })),
      nextTrip: trip?.tripId ? { id: trip.id, tripId: trip.tripId, title: trip.title, startsAt: trip.occurrenceStart, allDay: trip.allDay, category: trip.category, daysUntil: Math.max(0, Math.ceil((new Date(trip.occurrenceStart).getTime() - now.getTime()) / 86400000)) } : null,
      nextTasks: nextTasks.rows,
      partnerWishlist: partnerWishlist.rows,
      suggestions: suggestionIndex >= 0 ? [{ category: partnerPreferences.rows[suggestionIndex].category_label, answer: partnerPreferences.rows[suggestionIndex].answer }] : [],
      recentMemories: photos.rows.map((photo) => ({ ...photo, url: `/api/couples/photos/${photo.id}` })),
      onThisDay: onThisDay.rows.map((photo) => ({ ...photo, url: `/api/couples/photos/${photo.id}` })),
      financeOverview: await db.query(`SELECT currency,SUM(amount)::numeric(18,4)::text AS amount,COUNT(*)::int AS "expenseCount"
        FROM couple_finance_expenses WHERE couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1)
          AND paid_on >= date_trunc('month', CURRENT_DATE)::date GROUP BY currency ORDER BY currency`, [user.id]).then((result) => result.rows),
    }, { headers: noStore });
  } catch {
    console.error("Home summary could not be loaded.");
    return NextResponse.json({ error: "Не удалось обновить главную." }, { status: 500, headers: noStore });
  }
}
