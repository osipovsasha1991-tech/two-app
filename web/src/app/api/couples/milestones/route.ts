import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { isValidDateOnly, normalizeDateOnlyValue } from "@/lib/calendar-core.mjs";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const KINDS = new Set(["relationship_start", "first_kiss", "first_sex", "wedding", "custom"]);

async function getCoupleId(userId: string): Promise<string | null> {
  const result = await db.query("SELECT couple_id FROM couple_members WHERE user_id = $1 LIMIT 1", [userId]);
  return result.rows[0]?.couple_id ?? null;
}

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    const [dates, children] = await Promise.all([
      db.query("SELECT id, kind, title, event_date, show_in_calendar, show_on_home, sensitive FROM relationship_dates ORDER BY event_date", []),
      db.query("SELECT id, display_name, birthday, show_in_calendar FROM couple_children ORDER BY birthday", []),
    ]);
    return NextResponse.json({ dates: dates.rows.map((row) => ({ ...row, eventDate: normalizeDateOnlyValue(row.event_date), showInCalendar: row.show_in_calendar, showOnHome: row.show_on_home })), children: children.rows.map((row) => ({ ...row, birthday: normalizeDateOnlyValue(row.birthday), showInCalendar: row.show_in_calendar })) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Relationship milestones could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить совместные даты." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    if (!(await consumeRateLimit(`milestones:user:${user.id}`, 60, 3600))) return jsonTooManyRequests();
    const body: unknown = await readBoundedJson(request, 8 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте данные даты." }, { status: 400 });
    const input = body as Record<string, unknown>;
    const coupleId = await getCoupleId(user.id);
    if (!coupleId) return NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403 });
    const date = typeof input.date === "string" ? input.date : "";
    if (!isValidDateOnly(date) || input.action !== "child" && (!KINDS.has(String(input.kind)) || typeof input.title !== "string" || !input.title.trim() || input.title.trim().length > 120)) {
      return NextResponse.json({ error: "Название или дата заполнены некорректно." }, { status: 400 });
    }
    if (input.action === "child") {
      const name = input.name === null || input.name === "" ? null : typeof input.name === "string" ? input.name.trim() : undefined;
      if (name === undefined || (name && name.length > 80)) return NextResponse.json({ error: "Имя ребёнка должно быть не длиннее 80 символов." }, { status: 400 });
      const result = await db.query(`INSERT INTO couple_children (couple_id, display_name, birthday, show_in_calendar, created_by)
        VALUES ($1, $2, $3::date, $4, $5) RETURNING id, display_name, birthday, show_in_calendar`,
      [coupleId, name, date, input.showInCalendar !== false, user.id]);
      return NextResponse.json({ child: result.rows[0] }, { status: 201, headers: { "Cache-Control": "no-store" } });
    }
    const kind = String(input.kind);
    const title = String(input.title).trim();
    const showInCalendar = input.showInCalendar !== false;
    const showOnHome = input.showOnHome !== false;
    const sensitive = input.sensitive === true;
    const sql = kind === "custom"
      ? `INSERT INTO relationship_dates (couple_id, kind, title, event_date, show_in_calendar, show_on_home, sensitive, created_by)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8) RETURNING id, kind, title, event_date, show_in_calendar, show_on_home, sensitive`
      : `INSERT INTO relationship_dates (couple_id, kind, title, event_date, show_in_calendar, show_on_home, sensitive, created_by)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8)
         ON CONFLICT (couple_id, kind) WHERE kind <> 'custom' DO UPDATE SET title=EXCLUDED.title, event_date=EXCLUDED.event_date,
           show_in_calendar=EXCLUDED.show_in_calendar, show_on_home=EXCLUDED.show_on_home, sensitive=EXCLUDED.sensitive, updated_at=NOW()
         RETURNING id, kind, title, event_date, show_in_calendar, show_on_home, sensitive`;
    const result = await db.query(sql, [coupleId, kind, title, date, showInCalendar, showOnHome, sensitive, user.id]);
    return NextResponse.json({ date: result.rows[0] }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Relationship milestone could not be created.");
    return NextResponse.json({ error: "Не удалось сохранить дату." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    const body: unknown = await readBoundedJson(request, 8 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте данные даты." }, { status: 400 });
    const input = body as Record<string, unknown>;
    const id = typeof input.id === "string" ? input.id : "";
    const date = typeof input.date === "string" ? input.date : "";
    if (!UUID.test(id) || !isValidDateOnly(date)) return NextResponse.json({ error: "Проверьте дату." }, { status: 400 });
    if (input.action === "child") {
      const name = input.name === null || input.name === "" ? null : typeof input.name === "string" ? input.name.trim() : undefined;
      if (name === undefined || (name && name.length > 80)) return NextResponse.json({ error: "Проверьте имя." }, { status: 400 });
      if ("showInCalendar" in input && typeof input.showInCalendar !== "boolean") return NextResponse.json({ error: "Проверьте видимость даты." }, { status: 400 });
      const result = await db.query("UPDATE couple_children SET display_name=$3, birthday=$4::date, show_in_calendar=COALESCE($5::boolean,show_in_calendar), updated_at=NOW() WHERE id=$1 AND couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$2 LIMIT 1) RETURNING id", [id, user.id, name, date, input.showInCalendar ?? null]);
      if (!result.rowCount) return NextResponse.json({ error: "Дата не найдена." }, { status: 404 });
      return NextResponse.json({ success: true });
    }
    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (!title || title.length > 120) return NextResponse.json({ error: "Проверьте название даты." }, { status: 400 });
    const result = await db.query("UPDATE relationship_dates SET title=$3, event_date=$4::date, show_in_calendar=$5, show_on_home=$6, sensitive=$7, updated_at=NOW() WHERE id=$1 AND couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$2 LIMIT 1) RETURNING id", [id, user.id, title, date, input.showInCalendar !== false, input.showOnHome !== false, input.sensitive === true]);
    if (!result.rowCount) return NextResponse.json({ error: "Дата не найдена." }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch {
    console.error("Relationship milestone could not be updated.");
    return NextResponse.json({ error: "Не удалось изменить дату." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    const url = new URL(request.url);
    const id = url.searchParams.get("id") || "";
    const type = url.searchParams.get("type");
    if (!UUID.test(id) || !["child", "date"].includes(String(type))) return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
    const table = type === "child" ? "couple_children" : "relationship_dates";
    const result = await db.query(`DELETE FROM ${table} WHERE id=$1 AND couple_id=(SELECT couple_id FROM couple_members WHERE user_id=$2 LIMIT 1)`, [id, user.id]);
    if (!result.rowCount) return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch {
    console.error("Relationship milestone could not be deleted.");
    return NextResponse.json({ error: "Не удалось удалить дату." }, { status: 500 });
  }
}
