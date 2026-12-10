import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { buildAutomaticCalendarEvents, expandCalendarEvents } from "@/lib/calendar-core.mjs";
import { buildNotificationCandidates, normalizeNotificationSettings } from "@/lib/notification-core.mjs";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", Vary: "Cookie" };
const defaults = { eventsEnabled: true, birthdaysEnabled: true, anniversariesEnabled: true, travelEnabled: true, tasksEnabled: true };

function safeSettings(row: Record<string, unknown> | undefined) {
  return row ? {
    eventsEnabled: row.events_enabled === true,
    birthdaysEnabled: row.birthdays_enabled === true,
    anniversariesEnabled: row.anniversaries_enabled === true,
    travelEnabled: row.travel_enabled === true,
    tasksEnabled: row.tasks_enabled === true,
  } : defaults;
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > 8192) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 8192) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } catch { return null; }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

async function createCandidates(userId: string, settings: ReturnType<typeof safeSettings>) {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const end = new Date(start.getTime() + 32 * 86400000);
  const [eventRows, birthdayRows, milestoneRows, childrenRows, entryRows] = await Promise.all([
    db.query(`SELECT id, title, category, starts_at, ends_at, all_day, recurrence, reminders, time_zone, visibility
      FROM calendar_events
      WHERE starts_at < $2::timestamptz AND (COALESCE(ends_at, starts_at) >= $1::timestamptz
        OR (recurrence->>'frequency' <> 'none' AND (recurrence->>'until' IS NULL OR (recurrence->>'until')::date >= $1::date)))
      ORDER BY starts_at LIMIT 500`, [start, end]),
    db.query(`SELECT p.user_id, p.display_name, p.birthday FROM profiles p
      WHERE p.birthday IS NOT NULL AND (p.user_id=$1 OR (p.birthday_visibility='partner' AND p.user_id IN (
        SELECT cm.user_id FROM couple_members cm WHERE cm.couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1)
      )))`, [userId]),
    db.query(`SELECT id, kind, title, event_date, show_in_calendar, show_on_home, sensitive FROM relationship_dates
      WHERE show_in_calendar=TRUE AND sensitive=FALSE`),
    db.query("SELECT id, display_name, birthday FROM couple_children WHERE show_in_calendar=TRUE AND birthday IS NOT NULL"),
    db.query(`SELECT id, title, collection_category, details, calendar_event_id, completed_at
      FROM couple_entries WHERE kind='collection' AND collection_category IN ('travel','task','goal')
      ORDER BY created_at DESC LIMIT 500`),
  ]);
  const exceptions = eventRows.rows.length
    ? await db.query("SELECT event_id, occurrence_start FROM calendar_event_exceptions WHERE event_id=ANY($1::uuid[])", [eventRows.rows.map((row) => row.id)])
    : { rows: [] as Array<{ event_id: string; occurrence_start: Date | string }> };
  const exceptionMap = new Map<string, string[]>();
  for (const row of exceptions.rows) {
    const key = String(row.event_id);
    exceptionMap.set(key, [...(exceptionMap.get(key) ?? []), new Date(row.occurrence_start).toISOString()]);
  }
  const events = eventRows.rows.map((row) => ({
    id: row.id, title: row.title, category: row.category, startsAt: row.starts_at, endsAt: row.ends_at,
    allDay: row.all_day, recurrence: row.recurrence, reminders: row.reminders, timeZone: row.time_zone,
    exceptions: exceptionMap.get(String(row.id)) ?? [],
  }));
  const automatic = buildAutomaticCalendarEvents({ birthdays: birthdayRows.rows, relationshipDates: milestoneRows.rows, children: childrenRows.rows }, start, end, "calendar");
  const occurrences = expandCalendarEvents([...events, ...automatic], start, end);
  return buildNotificationCandidates({
    events: occurrences,
    automaticEvents: automatic,
    entries: entryRows.rows,
    now,
    settings,
  });
}

async function persistCandidates(userId: string, settings: ReturnType<typeof safeSettings>) {
  const candidates = await createCandidates(userId, settings);
  if (!candidates.length) return;
  await db.query(`INSERT INTO user_notifications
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

export async function GET(request: Request) {
  const requestId = randomUUID();
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
    if (!(await consumeRateLimit(`notifications:user:${user.id}`, 60, 3600))) return jsonTooManyRequests();
    await db.query("INSERT INTO user_notification_settings (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [user.id]);
    const settingsResult = await db.query("SELECT events_enabled, birthdays_enabled, anniversaries_enabled, travel_enabled, tasks_enabled FROM user_notification_settings WHERE user_id=$1", [user.id]);
    const settings = safeSettings(settingsResult.rows[0]);
    await persistCandidates(user.id, settings);
    const url = new URL(request.url);
    const requestedLimit = Number(url.searchParams.get("limit"));
    const limit = Number.isSafeInteger(requestedLimit) && requestedLimit > 0 ? Math.min(100, requestedLimit) : 40;
    const [items, unread] = await Promise.all([
      db.query(`SELECT id, kind, title, body, calendar_event_id, entry_id, target_date, created_at, read_at
        FROM user_notifications n
        WHERE (n.calendar_event_id IS NULL OR EXISTS (SELECT 1 FROM calendar_events e WHERE e.id=n.calendar_event_id))
          AND (n.entry_id IS NULL OR EXISTS (SELECT 1 FROM couple_entries ce WHERE ce.id=n.entry_id))
        ORDER BY created_at DESC LIMIT $1`, [limit]),
      db.query(`SELECT count(*)::integer AS count FROM user_notifications n WHERE n.read_at IS NULL
        AND (n.calendar_event_id IS NULL OR EXISTS (SELECT 1 FROM calendar_events e WHERE e.id=n.calendar_event_id))
        AND (n.entry_id IS NULL OR EXISTS (SELECT 1 FROM couple_entries ce WHERE ce.id=n.entry_id))`),
    ]);
    return NextResponse.json({ notifications: items.rows, unreadCount: unread.rows[0]?.count ?? 0, settings }, { headers: noStore });
  } catch {
    console.error("Notification center request failed.", { requestId });
    return NextResponse.json({ error: "Не удалось загрузить уведомления.", requestId }, { status: 500, headers: noStore });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  const requestId = randomUUID();
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
    if (!(await consumeRateLimit(`notifications:user:${user.id}`, 60, 3600))) return jsonTooManyRequests();
    const body = await readJsonObject(request);
    if (!body || typeof body.action !== "string") return NextResponse.json({ error: "Проверьте данные запроса." }, { status: 400, headers: noStore });
    if (body.action === "settings") {
      const settings = normalizeNotificationSettings(body.settings);
      if (!settings) return NextResponse.json({ error: "Проверьте настройки уведомлений." }, { status: 400, headers: noStore });
      const saved = await db.query(`INSERT INTO user_notification_settings
          (user_id, events_enabled, birthdays_enabled, anniversaries_enabled, travel_enabled, tasks_enabled, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,NOW())
        ON CONFLICT (user_id) DO UPDATE SET events_enabled=EXCLUDED.events_enabled,
          birthdays_enabled=EXCLUDED.birthdays_enabled, anniversaries_enabled=EXCLUDED.anniversaries_enabled,
          travel_enabled=EXCLUDED.travel_enabled, tasks_enabled=EXCLUDED.tasks_enabled, updated_at=NOW()
        RETURNING events_enabled, birthdays_enabled, anniversaries_enabled, travel_enabled, tasks_enabled`,
      [user.id, settings.eventsEnabled, settings.birthdaysEnabled, settings.anniversariesEnabled, settings.travelEnabled, settings.tasksEnabled]);
      return NextResponse.json({ settings: safeSettings(saved.rows[0]) }, { headers: noStore });
    }
    if (body.action === "read-all") {
      await db.query("UPDATE user_notifications SET read_at=NOW() WHERE read_at IS NULL");
      return NextResponse.json({ ok: true }, { headers: noStore });
    }
    if (body.action === "read" && typeof body.id === "string" && /^[0-9a-f-]{36}$/iu.test(body.id)) {
      const result = await db.query("UPDATE user_notifications SET read_at=COALESCE(read_at,NOW()) WHERE id=$1::uuid RETURNING id", [body.id]);
      if (!result.rowCount) return NextResponse.json({ error: "Уведомление не найдено." }, { status: 404, headers: noStore });
      return NextResponse.json({ ok: true }, { headers: noStore });
    }
    return NextResponse.json({ error: "Неизвестное действие." }, { status: 400, headers: noStore });
  } catch {
    console.error("Notification update failed.", { requestId });
    return NextResponse.json({ error: "Не удалось сохранить уведомления.", requestId }, { status: 500, headers: noStore });
  }
}
