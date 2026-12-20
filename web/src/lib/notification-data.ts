import { birthdaySources } from "@/lib/birthday-sources";
import { buildVehicleEvents, vehicleSelect } from "@/lib/vehicle-core.mjs";
import { buildAutomaticCalendarEvents, expandCalendarEvents, normalizeDateOnlyValue, addCalendarDays, relationshipMilestones } from "@/lib/calendar-core.mjs";
import { buildNotificationCandidates } from "@/lib/notification-core.mjs";
import { buildNotificationDeliveryCandidates } from "@/lib/notification-push-core.mjs";

type Row = Record<string, unknown>;
type Queryable = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Row[]; rowCount?: number | null }> };

async function queryAtStage(query: Queryable, diagnosticStage: string, sql: string, values?: unknown[]) {
  try { return await query.query(sql, values); }
  catch (cause) {
    const error = new Error("Notification source query failed", { cause });
    Object.defineProperty(error, "diagnosticStage", { value: diagnosticStage });
    throw error;
  }
}

function utcRange(now: Date, days: number) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return { start, end: new Date(start.getTime() + days * 86400000) };
}

/** Load source records only through the caller's transaction and its current RLS context. */
export async function loadNotificationSourceData(query: Queryable, userId: string, now: Date, days: number) {
  const { start, end } = utcRange(now, days);
  const [eventRows, birthdayRows, milestoneRows, childrenRows, vehicleRows, entryRows, partnerActivityRows] = await Promise.all([
    queryAtStage(query, "load_notification_events", `SELECT id, title, category, starts_at, ends_at, all_day, recurrence, reminders, time_zone, visibility
      FROM calendar_events
      WHERE starts_at < $2::timestamptz AND (COALESCE(ends_at, starts_at) >= $1::timestamptz
        OR (recurrence->>'frequency' <> 'none' AND (recurrence->>'until' IS NULL OR (recurrence->>'until')::date >= $1::date)))
      ORDER BY starts_at LIMIT 500`, [start, end]),
    queryAtStage(query, "load_notification_birthdays", `SELECT p.user_id, p.display_name, p.birthday, p.birthday_visibility FROM profiles p
      WHERE p.birthday IS NOT NULL AND (p.user_id=$1 OR (p.birthday_visibility='partner' AND p.user_id IN (
        SELECT cm.user_id FROM couple_members cm WHERE cm.couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1)
      )))`, [userId]),
    // Sensitive milestones are hidden by default in the profile. A saved explicit
    // calendar opt-in is the privacy setting that permits calendar/reminder use.
    queryAtStage(query, "load_notification_milestones", "SELECT id, kind, title, event_date, show_in_calendar, show_on_home, sensitive FROM relationship_dates WHERE show_in_calendar=TRUE"),
    queryAtStage(query, "load_notification_children", birthdaySources(true)),
    queryAtStage(query, "load_notification_vehicles", vehicleSelect),
    queryAtStage(query, "load_notification_entries", `SELECT id, title, collection_category, details, calendar_event_id, completed_at
      FROM couple_entries WHERE kind='collection' AND collection_category IN ('travel','task','goal')
      ORDER BY created_at DESC LIMIT 500`),
    queryAtStage(query, "load_notification_activity", `SELECT activity_type AS "activityType", source_id AS "sourceId", calendar_event_id AS "calendarEventId",
        entry_id AS "entryId", created_at AS "createdAt"
      FROM (
        SELECT 'event'::text AS activity_type, e.id AS source_id, e.id AS calendar_event_id,
          NULL::uuid AS entry_id, e.created_at
        FROM calendar_events e JOIN couple_members member ON member.couple_id=e.couple_id AND member.user_id=$1::uuid
        WHERE e.created_by IS NOT NULL AND e.created_by<>$1::uuid AND e.visibility='partner'
          AND e.couple_id IS NOT NULL AND e.created_at >= NOW() - INTERVAL '24 hours'
        UNION ALL
        SELECT 'task'::text, entry.id, NULL::uuid, entry.id, entry.created_at
        FROM couple_entries entry JOIN couple_members member ON member.couple_id=entry.couple_id AND member.user_id=$1::uuid
        WHERE entry.created_by IS NOT NULL AND entry.created_by<>$1::uuid AND entry.kind='collection'
          AND entry.collection_category='task' AND entry.created_at >= NOW() - INTERVAL '24 hours'
        UNION ALL
        SELECT 'trip'::text, trip.id, NULL::uuid, trip.source_entry_id, trip.created_at
        FROM couple_trips trip JOIN couple_members member ON member.couple_id=trip.couple_id AND member.user_id=$1::uuid
        WHERE trip.created_by IS NOT NULL AND trip.created_by<>$1::uuid AND trip.created_at >= NOW() - INTERVAL '24 hours'
        UNION ALL
        SELECT 'photo'::text, photo.id, NULL::uuid, NULL::uuid, photo.created_at
        FROM couple_photos photo JOIN couple_members member ON member.couple_id=photo.couple_id AND member.user_id=$1::uuid
        WHERE photo.created_by IS NOT NULL AND photo.created_by<>$1::uuid AND photo.visibility='shared'
          AND photo.created_at >= NOW() - INTERVAL '24 hours'
        UNION ALL
        SELECT 'finance'::text, expense.id, NULL::uuid, NULL::uuid, expense.created_at
        FROM couple_finance_expenses expense JOIN couple_members member ON member.couple_id=expense.couple_id AND member.user_id=$1::uuid
        WHERE expense.created_by IS NOT NULL AND expense.created_by<>$1::uuid AND expense.created_at >= NOW() - INTERVAL '24 hours'
      ) activity
      ORDER BY created_at DESC, source_id LIMIT 25`, [userId]),
  ]);
  const exceptions = eventRows.rows.length
    ? await queryAtStage(query, "load_notification_exceptions", "SELECT event_id, occurrence_start FROM calendar_event_exceptions WHERE event_id=ANY($1::uuid[])", [eventRows.rows.map((row) => row.id)])
    : { rows: [] as Row[] };
  const exceptionMap = new Map<string, string[]>();
  for (const row of exceptions.rows) {
    const key = String(row.event_id);
    exceptionMap.set(key, [...(exceptionMap.get(key) ?? []), new Date(String(row.occurrence_start)).toISOString()]);
  }
  const events = eventRows.rows.map((row) => ({
    id: row.id, title: row.title, category: row.category, startsAt: row.starts_at, endsAt: row.ends_at,
    allDay: row.all_day, recurrence: row.recurrence, reminders: row.reminders, timeZone: row.time_zone,
    exceptions: exceptionMap.get(String(row.id)) ?? [],
  }));
  // Include both edges of the local calendar. Candidates filter by each user's IANA zone.
  const localStart = new Date(start.getTime() - 86400000);
  const localEnd = new Date(end.getTime() + 86400000);
  const automatic = [
    ...buildAutomaticCalendarEvents(
      { birthdays: birthdayRows.rows, relationshipDates: milestoneRows.rows, children: childrenRows.rows },
      localStart, localEnd, "calendar"
    ),
    ...buildVehicleEvents(vehicleRows.rows, localStart, localEnd),
  ];
  return {
    events: expandCalendarEvents([...events, ...automatic], start, end),
    automaticEvents: automatic,
    // Hide legacy one-day-late inbox keys even after the corrected date leaves the upcoming window.
    obsoleteKeys: milestoneRows.rows.flatMap(row => {
      const start = normalizeDateOnlyValue(row.event_date);
      return row.kind === "relationship_start" && start ? relationshipMilestones.map(n =>
        `automatic:auto-date-${row.id}-days-${n}-${addCalendarDays(start,n)}`) : [];
    }),
    entries: entryRows.rows,
    partnerActivities: partnerActivityRows.rows,
  };
}

export async function persistNotificationCandidates(query: Queryable, userId: string, candidates: ReturnType<typeof buildNotificationCandidates>) {
  if (!candidates.length) return;
  await query.query(`INSERT INTO user_notifications
      (owner_user_id, dedupe_key, kind, title, body, calendar_event_id, entry_id, target_date)
    SELECT $1::uuid, n.dedupe_key, n.kind, n.title, n.body, n.calendar_event_id, n.entry_id, n.target_date
    FROM jsonb_to_recordset($2::jsonb) AS n(
      dedupe_key text, kind text, title text, body text, calendar_event_id uuid, entry_id uuid, target_date date
    )
    ON CONFLICT (owner_user_id, dedupe_key) DO NOTHING`, [userId, JSON.stringify(candidates.map((item) => ({
    dedupe_key: item.dedupeKey, kind: item.kind, title: item.title, body: item.body,
    calendar_event_id: item.calendarEventId, entry_id: item.entryId, target_date: item.targetDate,
  })))]);
}

export async function persistNotificationDeliveryCandidates(query: Queryable, userId: string, deliveries: ReturnType<typeof buildNotificationDeliveryCandidates>) {
  if (!deliveries.length) return;
  // The key denotes the local reminder day. A timezone or quiet-hours edit
  // can move its instant without creating a second notification for that day.
  const vehicles = deliveries.filter((item) => item.deliveryKey.startsWith("automatic:auto-vehicle-"));
  if (vehicles.length) {
    await query.query(`UPDATE notification_delivery_outbox o
      SET scheduled_at=d.scheduled_at, next_attempt_at=d.scheduled_at, updated_at=now()
      FROM unnest($2::text[], $3::timestamptz[]) AS d(delivery_key, scheduled_at)
      WHERE o.user_id=$1 AND o.delivery_key=d.delivery_key AND o.scheduled_at<>d.scheduled_at
        AND o.attempts=0 AND o.dead_at IS NULL AND o.delivered_at IS NULL
        AND (o.lease_until IS NULL OR o.lease_until<now())`,
    [userId, vehicles.map((job) => job.deliveryKey), vehicles.map((job) => job.scheduledAt)]);
  }
  await query.query(`INSERT INTO notification_delivery_outbox (user_id, subscription_id, delivery_key, kind, scheduled_at)
    SELECT $1::uuid, s.id, d.delivery_key, d.kind, d.scheduled_at
    FROM jsonb_to_recordset($2::jsonb) AS d(delivery_key text, kind text, scheduled_at timestamptz)
    JOIN user_push_subscriptions s ON s.user_id=$1::uuid
    ON CONFLICT (user_id, subscription_id, delivery_key) DO NOTHING`, [userId, JSON.stringify(deliveries.map((item) => ({
    delivery_key: item.deliveryKey, kind: item.kind, scheduled_at: item.scheduledAt,
  })))]);
}
