import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { objectStorage } from "@/lib/object-storage";
import { isImageType, isUuid } from "@/lib/image-upload";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { enqueueObjectDeletions, processObjectDeletionQueue } from "@/lib/storage-cleanup";
import { MAX_IMAGE_BYTES } from "@/lib/object-storage";
import { diagnoseImageFailure, imageFailureMessage } from "@/lib/image-diagnostics.mjs";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", Vary: "Cookie", "Referrer-Policy": "no-referrer" };

export async function GET(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return new NextResponse(null, { status: 401, headers: noStore });
    if (!(await consumeRateLimit(`wishlist-image-view:user:${user.id}`, 120, 3600))) return jsonTooManyRequests();
    const itemId = new URL(request.url).searchParams.get("itemId");
    if (!isUuid(itemId)) return new NextResponse(null, { status: 404, headers: noStore });
    const result = await db.query(`SELECT w.image_key, w.owner_user_id
      FROM wishlist_items w WHERE w.id=$1`, [itemId]);
    const row = result.rows[0];
    if (typeof row?.image_key !== "string" || !row.image_key.startsWith(`wishlists/${row.owner_user_id}/`)) return new NextResponse(null, { status: 404, headers: noStore });
    const url = await objectStorage.createPrivateImageUrl(row.image_key);
    if (!url) return new NextResponse(null, { status: 503, headers: noStore });
    return NextResponse.redirect(url, { status: 302, headers: noStore });
  } catch {
    console.error("Wishlist image could not be served.");
    return new NextResponse(null, { status: 500, headers: noStore });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
  if (!(await consumeRateLimit(`wishlist-image:user:${user.id}`, 20, 3600))) return jsonTooManyRequests();
  if (!objectStorage.isConfigured()) return NextResponse.json({ error: "Хранилище фотографий не настроено." }, { status: 503, headers: noStore });
  const requestId = randomUUID();
  let failureStage = "request_validation";
  try {
    failureStage = "request_validation";
    const body = await readBoundedJson(request, 4 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте параметры изображения." }, { status: 400, headers: noStore });
    const input = body as Record<string, unknown>;
    if (!isUuid(input.itemId)) return NextResponse.json({ error: "Желание не найдено." }, { status: 404, headers: noStore });
    if (input.action === "cancel") {
      if (!isUuid(input.id)) return NextResponse.json({ error: "Загрузка не найдена." }, { status: 400, headers: noStore });
      const item = await db.query("SELECT id FROM wishlist_items WHERE id=$1 AND owner_user_id=$2", [input.itemId, user.id]);
      if (!item.rowCount) return NextResponse.json({ error: "Желание не найдено." }, { status: 404, headers: noStore });
      failureStage = "remove_image";
      await objectStorage.deleteStoredImage(`pending/wishlists/${user.id}/${input.id}`);
      return NextResponse.json({ success: true }, { headers: noStore });
    }
    if (input.action === "upload") {
      failureStage = "create_upload";
      if (!isImageType(input.contentType)) return NextResponse.json({ error: "Поддерживаются JPEG, PNG, WebP, HEIC и HEIF." }, { status: 400, headers: noStore });
      const item = await db.query("SELECT id FROM wishlist_items WHERE id=$1 AND owner_user_id=$2", [input.itemId, user.id]);
      if (!item.rowCount) return NextResponse.json({ error: "Желание не найдено." }, { status: 404, headers: noStore });
      const id = randomUUID();
      const post = await objectStorage.createImageUpload(`pending/wishlists/${user.id}/${id}`, input.contentType, MAX_IMAGE_BYTES);
      if (!post) return NextResponse.json({ error: "Хранилище фотографий недоступно." }, { status: 503, headers: noStore });
      return NextResponse.json({ id, url: post.url, fields: post.fields, maxBytes: MAX_IMAGE_BYTES }, { headers: noStore });
    }
    if (input.action !== "complete" || !isUuid(input.id)) return NextResponse.json({ error: "Загрузка не найдена." }, { status: 400, headers: noStore });

    const pendingKey = `pending/wishlists/${user.id}/${input.id}`;
    const objectKey = `wishlists/${user.id}/${input.id}`;
    failureStage = "database_connect";
    const client = await db.connect();
    let destroy = false;
    let promotionAttempted = false;
    let commitAttempted = false;
    try {
      failureStage = "begin_transaction";
      await client.query("BEGIN");
      failureStage = "verify_upload_context";
      await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user.id]);
      const item = await client.query("SELECT image_key FROM wishlist_items WHERE id=$1 AND owner_user_id=$2 FOR UPDATE", [input.itemId, user.id]);
      if (!item.rowCount) {
        await client.query("ROLLBACK");
        await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
        return NextResponse.json({ error: "Желание не найдено." }, { status: 404, headers: noStore });
      }
      promotionAttempted = true;
      failureStage = "decode_image";
      const image = await objectStorage.validateAndPromoteImage(pendingKey, objectKey, MAX_IMAGE_BYTES);
      if (!image) {
        await client.query("ROLLBACK");
        await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
        return NextResponse.json({ error: "Файл не прошёл проверку типа или размера." }, { status: 400, headers: noStore });
      }
      const oldKey = item.rows[0].image_key as string | null;
      failureStage = "persist_metadata";
      if (oldKey && oldKey !== objectKey) await enqueueObjectDeletions(client, [oldKey]);
      await client.query("UPDATE wishlist_items SET image_key=$3, updated_at=NOW() WHERE id=$1 AND owner_user_id=$2", [input.itemId, user.id, objectKey]);
      commitAttempted = true;
      failureStage = "commit_metadata";
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
      if (promotionAttempted && !commitAttempted) await objectStorage.deleteStoredImage(objectKey).catch(() => undefined);
      await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
      throw error;
    } finally { client.release(destroy); }
    await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
    await processObjectDeletionQueue(10).catch(() => undefined);
    return NextResponse.json({ success: true, imageUrl: `/api/profile/wishlist/image?itemId=${encodeURIComponent(input.itemId)}` }, { headers: noStore });
  } catch (error) {
    const diagnostic = diagnoseImageFailure(error, failureStage, requestId);
    console.error("Wishlist image upload failed.", diagnostic);
    return NextResponse.json({ error: `${imageFailureMessage(diagnostic.category)} Код: ${requestId}`, requestId }, { status: 500, headers: noStore });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
  if (!(await consumeRateLimit(`wishlist-image:user:${user.id}`, 20, 3600))) return jsonTooManyRequests();
  const itemId = new URL(request.url).searchParams.get("itemId");
  if (!isUuid(itemId)) return NextResponse.json({ error: "Желание не найдено." }, { status: 404, headers: noStore });
  try {
    const client = await db.connect();
    let destroy = false;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user.id]);
      const item = await client.query("SELECT image_key FROM wishlist_items WHERE id=$1 AND owner_user_id=$2 FOR UPDATE", [itemId, user.id]);
      if (!item.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Желание не найдено." }, { status: 404, headers: noStore });
      }
      const key = item.rows[0].image_key as string | null;
      if (key) await enqueueObjectDeletions(client, [key]);
      await client.query("UPDATE wishlist_items SET image_key=NULL, updated_at=NOW() WHERE id=$1 AND owner_user_id=$2", [itemId, user.id]);
      await client.query("COMMIT");
    } catch {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
      throw new Error("Wishlist image removal failed");
    } finally { client.release(destroy); }
    await processObjectDeletionQueue(10).catch(() => undefined);
    return NextResponse.json({ success: true }, { headers: noStore });
  } catch {
    console.error("Wishlist image could not be removed.");
    return NextResponse.json({ error: "Не удалось удалить изображение желания." }, { status: 500, headers: noStore });
  }
}
