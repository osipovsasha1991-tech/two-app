import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { objectStorage } from "@/lib/object-storage";
import { isImageType, isUuid } from "@/lib/image-upload";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { enqueueObjectDeletions, processObjectDeletionQueue } from "@/lib/storage-cleanup";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", "Vary": "Cookie" };

async function getMembership(userId: string) {
  const result = await db.query("SELECT couple_id FROM couple_members WHERE user_id = $1 LIMIT 1", [userId]);
  return result.rows[0]?.couple_id as string | undefined;
}

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
    const coupleId = await getMembership(user.id);
    if (!coupleId) return NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore });
    if (!(await consumeRateLimit(`couple-photos:read:user:${user.id}`, 120, 3600))) return jsonTooManyRequests();
    const result = await db.query(
      `SELECT p.id, p.entry_id AS "entryId", p.content_type AS "contentType", p.byte_size AS "byteSize",
              p.caption, p.taken_at AS "takenAt", p.created_at AS "createdAt"
       FROM couple_photos p WHERE p.couple_id = $1 ORDER BY p.created_at DESC LIMIT 100`, [coupleId]);
    const photos = await Promise.all(result.rows.map(async (photo) => ({
      ...photo,
      url: `/api/couples/photos/${photo.id}`,
    })));
    return NextResponse.json({ photos }, { headers: noStore });
  } catch {
    console.error("Couple photos could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить фотографии." }, { status: 500, headers: noStore });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
    const coupleId = await getMembership(user.id);
    if (!coupleId) return NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore });
    if (!(await consumeRateLimit(`couple-photos:write:user:${user.id}`, 20, 3600))) return jsonTooManyRequests();
    if (!objectStorage.isConfigured()) return NextResponse.json({ error: "Хранилище фотографий ещё не настроено владельцем приложения." }, { status: 503, headers: noStore });
    const body = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Проверьте параметры фотографии." }, { status: 400, headers: noStore });
    const input = body as Record<string, unknown>;
    if (input.action === "upload") {
      if (!isImageType(input.contentType)) return NextResponse.json({ error: "Поддерживаются только JPEG, PNG и WebP." }, { status: 400, headers: noStore });
      const entryId = input.entryId === undefined || input.entryId === null || input.entryId === "" ? null : input.entryId;
      if (entryId !== null) {
        if (!isUuid(entryId)) return NextResponse.json({ error: "Выбранное событие не найдено." }, { status: 400, headers: noStore });
        const entry = await db.query("SELECT 1 FROM couple_entries WHERE id = $1 AND couple_id = $2", [entryId, coupleId]);
        if (!entry.rowCount) return NextResponse.json({ error: "Выбранное событие не найдено." }, { status: 404, headers: noStore });
      }
      const id = randomUUID();
      const key = `pending/couples/${coupleId}/${id}`;
      const post = await objectStorage.createImageUpload(key, input.contentType);
      if (!post) return NextResponse.json({ error: "Хранилище фотографий недоступно." }, { status: 503, headers: noStore });
      return NextResponse.json({ id, url: post.url, fields: post.fields, maxBytes: 10 * 1024 * 1024 }, { headers: noStore });
    }
    if (input.action === "complete") {
      if (!isUuid(input.id)) return NextResponse.json({ error: "Загрузка не найдена." }, { status: 400, headers: noStore });
      const caption = typeof input.caption === "string" ? input.caption.trim() : "";
      if (caption.length > 500) return NextResponse.json({ error: "Подпись не должна превышать 500 символов." }, { status: 400, headers: noStore });
      const entryId = input.entryId === undefined || input.entryId === null || input.entryId === "" ? null : input.entryId;
      if (entryId !== null) {
        if (!isUuid(entryId)) return NextResponse.json({ error: "Выбранное событие не найдено." }, { status: 400, headers: noStore });
        const entry = await db.query("SELECT 1 FROM couple_entries WHERE id = $1 AND couple_id = $2", [entryId, coupleId]);
        if (!entry.rowCount) return NextResponse.json({ error: "Выбранное событие не найдено." }, { status: 404, headers: noStore });
      }
      let takenAt: Date | null = null;
      if (input.takenAt !== undefined && input.takenAt !== null && input.takenAt !== "") {
        if (typeof input.takenAt !== "string" || !Number.isFinite(Date.parse(input.takenAt))) return NextResponse.json({ error: "Проверьте дату фотографии." }, { status: 400, headers: noStore });
        takenAt = new Date(input.takenAt);
      }
      const pendingKey = `pending/couples/${coupleId}/${input.id}`;
      const objectKey = `couples/${coupleId}/${input.id}`;
      const client = await db.connect();
      let destroy = false;
      let promotionAttempted = false;
      let commitAttempted = false;
      try {
        await client.query("BEGIN");
        // A departure/removal locks the parent couple before membership rows. Match
        // that order and recheck membership while holding the couple lock.
        await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [user.id]);
        const lockedMembership = await client.query("SELECT couple_id FROM couple_members WHERE user_id = $1", [user.id]);
        if (lockedMembership.rows[0]?.couple_id !== coupleId) {
          await client.query("ROLLBACK");
          await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
          return NextResponse.json({ error: "Вы уже не состоите в этом пространстве." }, { status: 409, headers: noStore });
        }
        await client.query("SELECT id FROM couples WHERE id = $1 FOR UPDATE", [coupleId]);
        const stillMember = await client.query("SELECT 1 FROM couple_members WHERE user_id = $1 AND couple_id = $2 FOR UPDATE", [user.id, coupleId]);
        if (!stillMember.rowCount) {
          await client.query("ROLLBACK");
          await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
          return NextResponse.json({ error: "Вы уже не состоите в этом пространстве." }, { status: 409, headers: noStore });
        }
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`couple-photo:${input.id}`]);
        const existing = await client.query("SELECT couple_id FROM couple_photos WHERE id = $1 FOR UPDATE", [input.id]);
        if (existing.rowCount) {
          await client.query("ROLLBACK");
          await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
          return NextResponse.json({ error: "Фотография уже была сохранена." }, { status: 409, headers: noStore });
        }
        if (entryId !== null) {
          const entry = await client.query("SELECT 1 FROM couple_entries WHERE id = $1 AND couple_id = $2 FOR KEY SHARE", [entryId, coupleId]);
          if (!entry.rowCount) {
            await client.query("ROLLBACK");
            await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
            return NextResponse.json({ error: "Выбранное событие не найдено." }, { status: 404, headers: noStore });
          }
        }
        promotionAttempted = true;
        const image = await objectStorage.validateAndPromoteImage(pendingKey, objectKey);
        if (!image) {
          await client.query("ROLLBACK");
          await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
          return NextResponse.json({ error: "Файл не прошёл проверку типа или размера." }, { status: 400, headers: noStore });
        }
        await client.query(
          `INSERT INTO couple_photos (id, couple_id, entry_id, object_key, content_type, byte_size, caption, taken_at, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [input.id, coupleId, entryId, objectKey, image.contentType, image.size, caption, takenAt, user.id]);
        commitAttempted = true;
        await client.query("COMMIT");
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
        if (promotionAttempted && !commitAttempted) await objectStorage.deleteStoredImage(objectKey).catch(() => undefined);
        await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
        throw error;
      } finally {
        client.release(destroy);
      }
      await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
      return NextResponse.json({ success: true, id: input.id }, { status: 201, headers: noStore });
    }
    return NextResponse.json({ error: "Неизвестное действие." }, { status: 400, headers: noStore });
  } catch {
    console.error("Couple photo operation failed.");
    return NextResponse.json({ error: "Не удалось обработать фотографию." }, { status: 500, headers: noStore });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
    const coupleId = await getMembership(user.id);
    if (!coupleId) return NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore });
    if (!(await consumeRateLimit(`couple-photos:write:user:${user.id}`, 20, 3600))) return jsonTooManyRequests();
    const id = new URL(request.url).searchParams.get("id");
    if (!isUuid(id)) return NextResponse.json({ error: "Фотография не найдена." }, { status: 404, headers: noStore });
    const client = await db.connect();
    let destroy = false;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [user.id]);
      await client.query("SELECT id FROM couples WHERE id = $1 FOR UPDATE", [coupleId]);
      const member = await client.query("SELECT 1 FROM couple_members WHERE user_id = $1 AND couple_id = $2 FOR UPDATE", [user.id, coupleId]);
      if (!member.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Фотография не найдена." }, { status: 404, headers: noStore });
      }
      const photo = await client.query("SELECT object_key FROM couple_photos WHERE id = $1 AND couple_id = $2 FOR UPDATE", [id, coupleId]);
      if (!photo.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Фотография не найдена." }, { status: 404, headers: noStore });
      }
      await enqueueObjectDeletions(client, [photo.rows[0].object_key]);
      await client.query("DELETE FROM couple_photos WHERE id = $1 AND couple_id = $2", [id, coupleId]);
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
      throw error;
    } finally { client.release(destroy); }
    await processObjectDeletionQueue(10).catch(() => undefined);
    return NextResponse.json({ success: true }, { headers: noStore });
  } catch {
    console.error("Couple photo could not be deleted.");
    return NextResponse.json({ error: "Не удалось удалить фотографию." }, { status: 500, headers: noStore });
  }
}
