import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CATEGORY_KEY = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,63}$/u;

async function authenticatedUser() {
  return getCurrentUser();
}

export async function GET() {
  try {
    const user = await authenticatedUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    const result = await db.query(`SELECT id, user_id, category_key, category_label, answer, visibility, created_at, updated_at
      FROM user_preferences ORDER BY category_label, created_at`, []);
    return NextResponse.json({ preferences: result.rows.map((row) => ({
      id: row.id,
      categoryKey: row.category_key,
      categoryLabel: row.category_label,
      answer: row.answer,
      visibility: row.visibility,
      isMine: row.user_id === user.id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Profile preferences could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить анкету." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await authenticatedUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    if (!(await consumeRateLimit(`preferences:user:${user.id}`, 60, 3600))) return jsonTooManyRequests();
    const body: unknown = await readBoundedJson(request, 8 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте данные ответа." }, { status: 400 });
    const input = body as Record<string, unknown>;
    const categoryKey = typeof input.categoryKey === "string" ? input.categoryKey.trim().toLowerCase() : "";
    const categoryLabel = typeof input.categoryLabel === "string" ? input.categoryLabel.trim() : "";
    const answer = typeof input.answer === "string" ? input.answer.trim() : "";
    const visibility = input.visibility === "private" ? "private" : input.visibility === undefined || input.visibility === "partner" ? "partner" : null;
    if (!CATEGORY_KEY.test(categoryKey) || !categoryLabel || categoryLabel.length > 100 || !answer || answer.length > 1000 || !visibility) {
      return NextResponse.json({ error: "Ответ, категория или доступ заполнены некорректно." }, { status: 400 });
    }
    const result = await db.query(`INSERT INTO user_preferences (user_id, category_key, category_label, answer, visibility)
      VALUES ($1, $2, $3, $4, $5) RETURNING id, category_key, category_label, answer, visibility, created_at, updated_at`,
    [user.id, categoryKey, categoryLabel, answer, visibility]);
    return NextResponse.json({ preference: { ...result.rows[0], categoryKey: result.rows[0].category_key, categoryLabel: result.rows[0].category_label } }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Profile preference could not be created.");
    return NextResponse.json({ error: "Не удалось сохранить ответ." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await authenticatedUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    if (!(await consumeRateLimit(`preferences:user:${user.id}`, 60, 3600))) return jsonTooManyRequests();
    const body: unknown = await readBoundedJson(request, 8 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте данные ответа." }, { status: 400 });
    const input = body as Record<string, unknown>;
    const id = typeof input.id === "string" ? input.id : "";
    const answer = typeof input.answer === "string" ? input.answer.trim() : "";
    const visibility = input.visibility === "private" || input.visibility === "partner" ? input.visibility : null;
    if (!UUID.test(id) || !answer || answer.length > 1000 || !visibility) return NextResponse.json({ error: "Проверьте данные ответа." }, { status: 400 });
    const result = await db.query(`UPDATE user_preferences SET answer = $3, visibility = $4, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 RETURNING id`, [id, user.id, answer, visibility]);
    if (!result.rowCount) return NextResponse.json({ error: "Ответ не найден." }, { status: 404 });
    return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Profile preference could not be updated.");
    return NextResponse.json({ error: "Не удалось изменить ответ." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await authenticatedUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    const id = new URL(request.url).searchParams.get("id") || "";
    if (!UUID.test(id)) return NextResponse.json({ error: "Ответ не найден." }, { status: 404 });
    const result = await db.query("DELETE FROM user_preferences WHERE id = $1 AND user_id = $2", [id, user.id]);
    if (!result.rowCount) return NextResponse.json({ error: "Ответ не найден." }, { status: 404 });
    return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Profile preference could not be deleted.");
    return NextResponse.json({ error: "Не удалось удалить ответ." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
