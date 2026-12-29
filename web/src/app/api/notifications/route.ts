import { resolvePartnerTag } from "@/lib/calendar-reminder";
import { randomUUID } from "node:crypto";
import { messengerPushEnabled } from "@/lib/messaging/push";
import { NextResponse } from "next/server";
import { buildNotificationCandidates, normalizeNotificationSettings } from "@/lib/notification-core.mjs";
import { loadNotificationSourceData, persistNotificationCandidates } from "@/lib/notification-data";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { safeDatabaseDiagnostic } from "@/lib/db-diagnostics-core.mjs";
import { resolveReminderTag } from "@/lib/notification-push-core.mjs";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", Vary: "Cookie" };
const defaults = { eventsEnabled: true, birthdaysEnabled: true, anniversariesEnabled: true, travelEnabled: true, tasksEnabled: true, timeZone: "UTC", quietHoursStart: null, quietHoursEnd: null };

function safeSettings(row: Record<string, unknown> | undefined) {
  return row ? {
    eventsEnabled: row.events_enabled === true,
    birthdaysEnabled: row.birthdays_enabled === true,
    anniversariesEnabled: row.anniversaries_enabled === true,
    travelEnabled: row.travel_enabled === true,
    tasksEnabled: row.tasks_enabled === true,
    timeZone: typeof row.time_zone === "string" ? row.time_zone : "UTC",
    quietHoursStart: typeof row.quiet_hours_start === "string" ? row.quiet_hours_start.slice(0, 5) : null,
    quietHoursEnd: typeof row.quiet_hours_end === "string" ? row.quiet_hours_end.slice(0, 5) : null,
  } : defaults;
}

function clientTimeZone(request: Request) {
  const value = request.headers.get("x-two-time-zone");
  if (!value || value.length > 80) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return "UTC";
  }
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

export async function GET(request: Request) {
  const requestId = randomUUID();
  let failureStage = "authenticate";
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
    if (!(await consumeRateLimit(`notifications:user:${user.id}`, 60, 3600))) return jsonTooManyRequests();
    const reminder = new URL(request.url).searchParams.get("reminder");
    if (reminder !== null) {
      if (!/^two-[a-f0-9]{24}$/.test(reminder)) return NextResponse.json({target:null}, {status:400,headers:noStore});
      const manual=await resolvePartnerTag(user.id,reminder);
      if (manual) return NextResponse.json({target:manual},{headers:noStore});
      failureStage = "load_notification_sources";
      const visible = await loadNotificationSourceData(db, user.id, new Date(Date.now() - 86400000), 368);
      return NextResponse.json({target:resolveReminderTag(reminder,visible)}, {headers:noStore});
    }
    failureStage = "create_notification_settings";
    const timeZone = clientTimeZone(request);
    await db.query(`INSERT INTO user_notification_settings (user_id, time_zone) VALUES ($1,$2::text)
      ON CONFLICT (user_id) DO UPDATE SET time_zone=CASE
        WHEN user_notification_settings.time_zone='UTC' THEN EXCLUDED.time_zone
        ELSE user_notification_settings.time_zone END`, [user.id, timeZone]);
    failureStage = "load_notification_settings";
    const settingsResult = await db.query("SELECT events_enabled, birthdays_enabled, anniversaries_enabled, travel_enabled, tasks_enabled, time_zone, quiet_hours_start, quiet_hours_end, partner_reminder_details FROM user_notification_settings WHERE user_id=$1", [user.id]);
    const settings = safeSettings(settingsResult.rows[0]);
    const messages=messengerPushEnabled()?(await db.query("SELECT messages_enabled AS enabled,message_sounds AS sounds FROM user_notification_settings WHERE user_id=$1",[user.id])).rows[0]:null;
    const now = new Date();
    failureStage = "load_notification_sources";
    const sources = await loadNotificationSourceData(db, user.id, now, 32);
    const candidates = buildNotificationCandidates({ ...sources, now, settings });
    failureStage = "persist_notifications";
    await persistNotificationCandidates(db, user.id, candidates);
    const url = new URL(request.url);
    const requestedLimit = Number(url.searchParams.get("limit"));
    const limit = Number.isSafeInteger(requestedLimit) && requestedLimit > 0 ? Math.min(100, requestedLimit) : 40;
    failureStage = "load_notifications";
    // Older versions generated a second, one-day-late key. Keep stored history
    // untouched and suppress that exact key in both the feed and its badge.
    const obsolete = sources.obsoleteKeys;
    // A reminder may already be in the inbox when either member pays early.
    // Hide just that schedule occurrence on both reads, preserving read state on undo.
    const visibleOccurrence = `(n.calendar_event_id IS NULL OR EXISTS (
      SELECT 1 FROM calendar_events e WHERE e.id=n.calendar_event_id
        AND (e.schedule_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM calendar_event_exceptions x
          WHERE x.event_id=e.id AND x.occurrence_start=(n.target_date::timestamp AT TIME ZONE 'UTC')
            AND x.override IS NULL
        ))
    ))`;
    // calendar_inbox_source checks membership and visibility for *both* reads,
    // including older clients, by looking up only the referenced birthday.
    const items = await db.query(`SELECT id, kind, title, body, calendar_event_id, entry_id, target_date::text AS target_date, created_at, read_at,
          CASE WHEN starts_with(n.dedupe_key, 'automatic:auto-vehicle-') THEN substr(n.dedupe_key, 11) END AS vehicle_event_id
        FROM user_notifications n
        WHERE ${visibleOccurrence}
          AND (n.entry_id IS NULL OR EXISTS (SELECT 1 FROM couple_entries ce WHERE ce.id=n.entry_id))
          AND n.dedupe_key <> ALL($2::text[])
        ORDER BY created_at DESC LIMIT $1`, [limit, obsolete]);
    failureStage = "load_unread_count";
    const unread = await db.query(`SELECT count(*)::integer AS count FROM user_notifications n WHERE n.read_at IS NULL
        AND ${visibleOccurrence}
        AND (n.entry_id IS NULL OR EXISTS (SELECT 1 FROM couple_entries ce WHERE ce.id=n.entry_id))
        AND n.dedupe_key <> ALL($1::text[])`, [obsolete]);
    // A rename keeps the same dedupe key and read state. Resolve its current title
    // only against the authenticated viewer's visible calendar.
    const titles = new Map<string, string>();
    for (const event of sources.automaticEvents) {
      if (event.category === "vehicle") titles.set(String(event.id), String(event.title));
    }
    const notifications = items.rows.map(item => item.vehicle_event_id
      ? { ...item, title: titles.get(item.vehicle_event_id) ?? item.title } : item);
    return NextResponse.json({ messages, notifications, unreadCount: unread.rows[0]?.count ?? 0, settings,
      partnerDetails:settingsResult.rows[0]?.partner_reminder_details===true }, { headers: noStore });
  } catch (error) {
    console.error("Notification center request failed.", safeDatabaseDiagnostic(error, failureStage, requestId));
    return NextResponse.json({ error: "Не удалось загрузить уведомления.", requestId }, { status: 500, headers: noStore });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  const requestId = randomUUID();
  let failureStage = "authenticate";
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
    if (!(await consumeRateLimit(`notifications:user:${user.id}`, 60, 3600))) return jsonTooManyRequests();
    const body = await readJsonObject(request);
    if (!body || typeof body.action !== "string") return NextResponse.json({ error: "Проверьте данные запроса." }, { status: 400, headers: noStore });
    if(body.action==="partner-details" && typeof body.enabled==="boolean"){
      await db.query(`INSERT INTO user_notification_settings(user_id,partner_reminder_details) VALUES($1,$2)
        ON CONFLICT(user_id) DO UPDATE SET partner_reminder_details=excluded.partner_reminder_details`,[user.id,body.enabled]);
      return NextResponse.json({ok:true},{headers:noStore});
    }
    if(body.action==="messages" && messengerPushEnabled()){
      if(typeof body.enabled!=="boolean"||typeof body.sounds!=="boolean")return NextResponse.json({error:"Проверьте настройки сообщений."},{status:400,headers:noStore});
      await db.query(`INSERT INTO user_notification_settings(user_id,messages_enabled,message_sounds) VALUES($1,$2,$3)
        ON CONFLICT(user_id) DO UPDATE SET messages_enabled=excluded.messages_enabled,message_sounds=excluded.message_sounds`,[user.id,body.enabled,body.sounds]);
      return NextResponse.json({ok:true},{headers:noStore});
    }
    if (body.action === "settings") {
      const settings = normalizeNotificationSettings(body.settings);
      if (!settings) return NextResponse.json({ error: "Проверьте настройки уведомлений." }, { status: 400, headers: noStore });
      failureStage = "save_notification_settings";
      const saved = await db.query(`INSERT INTO user_notification_settings
          (user_id, events_enabled, birthdays_enabled, anniversaries_enabled, travel_enabled, tasks_enabled, time_zone, quiet_hours_start, quiet_hours_end, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7::text,$8::time,$9::time,NOW())
        ON CONFLICT (user_id) DO UPDATE SET events_enabled=EXCLUDED.events_enabled,
          birthdays_enabled=EXCLUDED.birthdays_enabled, anniversaries_enabled=EXCLUDED.anniversaries_enabled,
          travel_enabled=EXCLUDED.travel_enabled, tasks_enabled=EXCLUDED.tasks_enabled,
          time_zone=EXCLUDED.time_zone, quiet_hours_start=EXCLUDED.quiet_hours_start,
          quiet_hours_end=EXCLUDED.quiet_hours_end, updated_at=NOW()
        RETURNING events_enabled, birthdays_enabled, anniversaries_enabled, travel_enabled, tasks_enabled, time_zone, quiet_hours_start, quiet_hours_end`,
      [user.id, settings.eventsEnabled, settings.birthdaysEnabled, settings.anniversariesEnabled, settings.travelEnabled, settings.tasksEnabled,
        settings.timeZone, settings.quietHoursStart, settings.quietHoursEnd]);
      return NextResponse.json({ settings: safeSettings(saved.rows[0]) }, { headers: noStore });
    }
    if (body.action === "read-all") {
      failureStage = "mark_notifications_read";
      await db.query("UPDATE user_notifications SET read_at=NOW() WHERE read_at IS NULL");
      return NextResponse.json({ ok: true }, { headers: noStore });
    }
    if (body.action === "read" && typeof body.id === "string" && /^[0-9a-f-]{36}$/iu.test(body.id)) {
      failureStage = "mark_notifications_read";
      const result = await db.query("UPDATE user_notifications SET read_at=COALESCE(read_at,NOW()) WHERE id=$1::uuid RETURNING id", [body.id]);
      if (!result.rowCount) return NextResponse.json({ error: "Уведомление не найдено." }, { status: 404, headers: noStore });
      return NextResponse.json({ ok: true }, { headers: noStore });
    }
    return NextResponse.json({ error: "Неизвестное действие." }, { status: 400, headers: noStore });
  } catch (error) {
    console.error("Notification update failed.", safeDatabaseDiagnostic(error, failureStage, requestId));
    return NextResponse.json({ error: "Не удалось сохранить уведомления.", requestId }, { status: 500, headers: noStore });
  }
}
