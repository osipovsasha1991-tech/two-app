import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    const result = await db.query("SELECT wishlist_item_id, created_at FROM wishlist_surprises ORDER BY created_at DESC", []);
    return NextResponse.json({ plannedItemIds: result.rows.map((row) => row.wishlist_item_id) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Wishlist surprises could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить список сюрпризов." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    if (!(await consumeRateLimit(`wishlist-surprise:user:${user.id}`, 30, 3600))) return jsonTooManyRequests();
    const body: unknown = await readBoundedJson(request, 2 * 1024);
    const itemId = body && typeof body === "object" && !Array.isArray(body) && "itemId" in body && typeof body.itemId === "string" ? body.itemId : "";
    if (!UUID.test(itemId)) return NextResponse.json({ error: "Желание не найдено." }, { status: 404 });
    const result = await db.query(`INSERT INTO wishlist_surprises (wishlist_item_id, planner_user_id)
      VALUES ($1, $2) ON CONFLICT (wishlist_item_id, planner_user_id) DO NOTHING RETURNING id`, [itemId, user.id]);
    return NextResponse.json({ planned: true, alreadyPlanned: result.rowCount === 0 }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Wishlist surprise could not be planned.");
    return NextResponse.json({ error: "Не удалось сохранить сюрприз. Убедитесь, что желание доступно вам как партнёру." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    const itemId = new URL(request.url).searchParams.get("itemId") || "";
    if (!UUID.test(itemId)) return NextResponse.json({ error: "Сюрприз не найден." }, { status: 404 });
    await db.query("DELETE FROM wishlist_surprises WHERE wishlist_item_id = $1 AND planner_user_id = $2", [itemId, user.id]);
    return NextResponse.json({ planned: false }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Wishlist surprise could not be removed.");
    return NextResponse.json({ error: "Не удалось убрать сюрприз." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
