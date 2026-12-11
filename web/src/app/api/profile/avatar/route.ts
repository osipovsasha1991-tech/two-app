import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { objectStorage } from "@/lib/object-storage";
import { isImageType, isUuid } from "@/lib/image-upload";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { enqueueObjectDeletions, processObjectDeletionQueue } from "@/lib/storage-cleanup";
import { MAX_IMAGE_BYTES } from "@/lib/object-storage";
import { diagnoseImageFailure, imageFailureMessage } from "@/lib/image-diagnostics.mjs";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", "Vary": "Cookie" };

export async function GET(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
    if (!(await consumeRateLimit(`profile-avatar-read:user:${user.id}`, 300, 3600))) return jsonTooManyRequests();
    const targetId = new URL(request.url).searchParams.get("userId") || user.id;
    if (!isUuid(targetId)) return new NextResponse(null, { status: 404, headers: noStore });
    const result = await db.query(
      `SELECT p.avatar_key FROM profiles p
       WHERE p.user_id = $1 AND ($1 = $2 OR EXISTS (
         SELECT 1 FROM couple_members mine JOIN couple_members theirs USING (couple_id)
         WHERE mine.user_id = $2 AND theirs.user_id = $1
       ))`, [targetId, user.id]);
    const key = result.rows[0]?.avatar_key as string | undefined;
    if (!key) return new NextResponse(null, { status: 404, headers: noStore });
    const url = await objectStorage.createPrivateImageUrl(key);
    if (!url) return NextResponse.json({ error: "Хранилище фотографий не настроено." }, { status: 503, headers: noStore });
    return NextResponse.redirect(url, { status: 302, headers: { ...noStore, "Referrer-Policy": "no-referrer" } });
  } catch {
    console.error("Profile avatar could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить фото профиля." }, { status: 500, headers: noStore });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
  if (!(await consumeRateLimit(`profile-avatar:user:${user.id}`, 10, 3600))) return jsonTooManyRequests();
  if (!objectStorage.isConfigured()) return NextResponse.json({ error: "Хранилище фотографий ещё не настроено владельцем приложения." }, { status: 503, headers: noStore });
  const requestId = randomUUID();
  let failureStage = "request_validation";
  try {
    failureStage = "request_validation";
    const body = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Проверьте параметры фотографии." }, { status: 400, headers: noStore });
    const input = body as Record<string, unknown>;
    if (input.action === "upload") {
      failureStage = "create_upload";
      if (!isImageType(input.contentType)) return NextResponse.json({ error: "Поддерживаются JPEG, PNG, WebP, HEIC и HEIF." }, { status: 400, headers: noStore });
      const id = randomUUID();
      const key = `pending/avatars/${user.id}/${id}`;
      const post = await objectStorage.createImageUpload(key, input.contentType, MAX_IMAGE_BYTES);
      if (!post) return NextResponse.json({ error: "Хранилище фотографий недоступно." }, { status: 503, headers: noStore });
      return NextResponse.json({ id, url: post.url, fields: post.fields, maxBytes: MAX_IMAGE_BYTES }, { headers: noStore });
    }
    if (input.action === "cancel") {
      if (!isUuid(input.id)) return NextResponse.json({ error: "Загрузка не найдена." }, { status: 400, headers: noStore });
      failureStage = "remove_image";
      await objectStorage.deleteStoredImage(`pending/avatars/${user.id}/${input.id}`);
      return NextResponse.json({ success: true }, { headers: noStore });
    }
    if (input.action === "complete") {
      if (!isUuid(input.id)) return NextResponse.json({ error: "Загрузка не найдена." }, { status: 400, headers: noStore });
      failureStage = "read_pending_object";
      const pendingKey = `pending/avatars/${user.id}/${input.id}`;
      const objectKey = `avatars/${user.id}/${input.id}`;
      failureStage = "database_connect";
      const client = await db.connect();
      let destroy = false;
      let promotionAttempted = false;
      let commitAttempted = false;
      try {
        failureStage = "begin_transaction";
        await client.query("BEGIN");
        failureStage = "verify_upload_context";
        await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [user.id]);
        const old = await client.query("SELECT avatar_key FROM profiles WHERE user_id = $1", [user.id]);
        promotionAttempted = true;
        failureStage = "decode_image";
        const image = await objectStorage.validateAndPromoteImage(pendingKey, objectKey, MAX_IMAGE_BYTES);
        if (!image) {
          await client.query("ROLLBACK");
          await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
          return NextResponse.json({ error: "Файл не прошёл проверку типа или размера." }, { status: 400, headers: noStore });
        }
        const oldKey = old.rows[0]?.avatar_key as string | undefined;
        failureStage = "persist_metadata";
        if (oldKey && oldKey !== objectKey) await enqueueObjectDeletions(client, [oldKey]);
        await client.query(
          `INSERT INTO profiles (user_id, avatar_key) VALUES ($1, $2)
           ON CONFLICT (user_id) DO UPDATE SET avatar_key = EXCLUDED.avatar_key, updated_at = NOW()`, [user.id, objectKey]);
        commitAttempted = true;
        failureStage = "commit_metadata";
        await client.query("COMMIT");
        await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
        await processObjectDeletionQueue(10).catch(() => undefined);
        return NextResponse.json({ success: true, avatarUrl: "/api/profile/avatar" }, { headers: noStore });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
        if (promotionAttempted && !commitAttempted) await objectStorage.deleteStoredImage(objectKey).catch(() => undefined);
        await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
        throw error;
      } finally {
        client.release(destroy);
      }
    }
    return NextResponse.json({ error: "Неизвестное действие." }, { status: 400, headers: noStore });
  } catch (error) {
    const diagnostic = diagnoseImageFailure(error, failureStage, requestId);
    console.error("Profile avatar operation failed.", diagnostic);
    return NextResponse.json({ error: `${imageFailureMessage(diagnostic.category)} Код: ${requestId}`, requestId }, { status: 500, headers: noStore });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
  if (!(await consumeRateLimit(`profile-avatar:user:${user.id}`, 10, 3600))) return jsonTooManyRequests();
  try {
    const client = await db.connect();
    let destroy = false;
    let oldKey: string | null = null;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [user.id]);
      const old = await client.query("SELECT avatar_key FROM profiles WHERE user_id = $1", [user.id]);
      oldKey = old.rows[0]?.avatar_key ?? null;
      if (oldKey) await enqueueObjectDeletions(client, [oldKey]);
      await client.query("UPDATE profiles SET avatar_key = NULL, updated_at = NOW() WHERE user_id = $1", [user.id]);
      await client.query("COMMIT");
    } catch {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
      throw new Error("Avatar removal failed");
    } finally { client.release(destroy); }
    await processObjectDeletionQueue(10).catch(() => undefined);
    return NextResponse.json({ success: true }, { headers: noStore });
  } catch {
    console.error("Profile avatar could not be removed.");
    return NextResponse.json({ error: "Не удалось удалить фото профиля." }, { status: 500, headers: noStore });
  }
}
