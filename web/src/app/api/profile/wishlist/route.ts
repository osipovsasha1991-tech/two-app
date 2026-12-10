import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { enqueueObjectDeletions, processObjectDeletionQueue } from "@/lib/storage-cleanup";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const COLUMNS = "id, owner_user_id, title, url, description, image_key, price, currency, priority, category, status, visibility, created_at, updated_at";

function safeWishlistUrl(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return undefined;
    return url.toString();
  } catch { return undefined; }
}

function publicItem(row: Record<string, unknown>, userId: string) {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    description: row.description,
    price: row.price,
    currency: row.currency,
    priority: row.priority,
    category: row.category,
    status: row.status,
    visibility: row.visibility,
    imageUrl: typeof row.image_key === "string" && row.image_key.startsWith(`wishlists/${row.owner_user_id}/`)
      ? `/api/profile/wishlist/image?itemId=${encodeURIComponent(String(row.id))}` : null,
    isMine: row.owner_user_id === userId,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    const result = await db.query(`SELECT ${COLUMNS} FROM wishlist_items ORDER BY priority, created_at DESC`, []);
    return NextResponse.json({ items: result.rows.map((row) => publicItem(row, user.id)) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Wishlist could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить список желаний." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    if (!(await consumeRateLimit(`wishlist:user:${user.id}`, 60, 3600))) return jsonTooManyRequests();
    const body: unknown = await readBoundedJson(request, 8 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте данные желания." }, { status: 400 });
    const input = body as Record<string, unknown>;
    const title = typeof input.title === "string" ? input.title.trim() : "";
    const description = typeof input.description === "string" ? input.description.trim() : "";
    const url = safeWishlistUrl(input.url);
    const price = input.price === "" || input.price === null || input.price === undefined ? null : Number(input.price);
    const currency = typeof input.currency === "string" ? input.currency.toUpperCase() : "RUB";
    const priority = Number(input.priority ?? 2);
    const category = typeof input.category === "string" ? input.category.trim() : "other";
    const visibility = input.visibility === "private" ? "private" : input.visibility === undefined || input.visibility === "partner" ? "partner" : null;
    if (!title || title.length > 180 || description.length > 3000 || url === undefined || (price !== null && (!Number.isFinite(price) || price < 0 || price > 9999999999)) || !/^[A-Z]{3}$/u.test(currency) || !Number.isInteger(priority) || priority < 1 || priority > 3 || !category || category.length > 60 || !visibility) {
      return NextResponse.json({ error: "Название, ссылка или дополнительные данные заполнены некорректно." }, { status: 400 });
    }
    const result = await db.query(`INSERT INTO wishlist_items (owner_user_id, title, url, description, price, currency, priority, category, visibility)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${COLUMNS}`,
    [user.id, title, url, description, price, currency, priority, category, visibility]);
    return NextResponse.json({ item: publicItem(result.rows[0], user.id) }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Wishlist item could not be created.");
    return NextResponse.json({ error: "Не удалось сохранить желание." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    if (!(await consumeRateLimit(`wishlist:user:${user.id}`, 60, 3600))) return jsonTooManyRequests();
    const body: unknown = await readBoundedJson(request, 8 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте данные желания." }, { status: 400 });
    const input = body as Record<string, unknown>;
    const id = typeof input.id === "string" ? input.id : "";
    const title = typeof input.title === "string" ? input.title.trim() : "";
    const description = typeof input.description === "string" ? input.description.trim() : "";
    const url = safeWishlistUrl(input.url);
    const price = input.price === "" || input.price === null || input.price === undefined ? null : Number(input.price);
    const currency = typeof input.currency === "string" ? input.currency.toUpperCase() : "RUB";
    const priority = Number(input.priority ?? 2);
    const category = typeof input.category === "string" ? input.category.trim() : "other";
    const status = ["want", "received", "archived"].includes(String(input.status)) ? input.status : null;
    const visibility = input.visibility === "private" || input.visibility === "partner" ? input.visibility : null;
    if (!UUID.test(id) || !title || title.length > 180 || description.length > 3000 || url === undefined || (price !== null && (!Number.isFinite(price) || price < 0 || price > 9999999999)) || !/^[A-Z]{3}$/u.test(currency) || !Number.isInteger(priority) || priority < 1 || priority > 3 || !category || category.length > 60 || !status || !visibility) {
      return NextResponse.json({ error: "Проверьте данные желания." }, { status: 400 });
    }
    const result = await db.query(`UPDATE wishlist_items SET title=$3, url=$4, description=$5, price=$6, currency=$7, priority=$8, category=$9, status=$10, visibility=$11, updated_at=NOW()
      WHERE id=$1 AND owner_user_id=$2 RETURNING ${COLUMNS}`,
    [id, user.id, title, url, description, price, currency, priority, category, status, visibility]);
    if (!result.rowCount) return NextResponse.json({ error: "Желание не найдено." }, { status: 404 });
    return NextResponse.json({ item: publicItem(result.rows[0], user.id) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Wishlist item could not be updated.");
    return NextResponse.json({ error: "Не удалось изменить желание." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    if (!(await consumeRateLimit(`wishlist:user:${user.id}`, 60, 3600))) return jsonTooManyRequests();
    const id = new URL(request.url).searchParams.get("id") || "";
    if (!UUID.test(id)) return NextResponse.json({ error: "Желание не найдено." }, { status: 404 });
    const client = await db.connect();
    let destroy = false;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user.id]);
      const item = await client.query("SELECT image_key FROM wishlist_items WHERE id=$1 AND owner_user_id=$2 FOR UPDATE", [id, user.id]);
      if (!item.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Желание не найдено." }, { status: 404 });
      }
      const key = item.rows[0].image_key as string | null;
      if (key) await enqueueObjectDeletions(client, [key]);
      await client.query("DELETE FROM wishlist_items WHERE id=$1 AND owner_user_id=$2", [id, user.id]);
      await client.query("COMMIT");
    } catch {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
      throw new Error("Wishlist deletion failed");
    } finally { client.release(destroy); }
    await processObjectDeletionQueue(10).catch(() => undefined);
    return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Wishlist item could not be deleted.");
    return NextResponse.json({ error: "Не удалось удалить желание." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
