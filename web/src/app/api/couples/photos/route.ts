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
const PHOTO_PAGE_SIZE = 48;

async function getMembership(userId: string) {
  const result = await db.query("SELECT couple_id FROM couple_members WHERE user_id = $1 LIMIT 1", [userId]);
  return result.rows[0]?.couple_id as string | undefined;
}

export async function GET(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
    const coupleId = await getMembership(user.id);
    if (!coupleId) return NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore });
    if (!(await consumeRateLimit(`couple-photos:read:user:${user.id}`, 120, 3600))) return jsonTooManyRequests();
    const rawCursor = new URL(request.url).searchParams.get("cursor");
    let beforeAt: Date | null = null;
    let beforeId: string | null = null;
    if (rawCursor) {
      const separator = rawCursor.lastIndexOf("|");
      const timestamp = separator > 0 ? rawCursor.slice(0, separator) : "";
      const id = separator > 0 ? rawCursor.slice(separator + 1) : "";
      const parsed = new Date(timestamp);
      if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== timestamp || !isUuid(id)) {
        return NextResponse.json({ error: "Не удалось продолжить загрузку фотографий." }, { status: 400, headers: noStore });
      }
      beforeAt = parsed;
      beforeId = id;
    }
    const result = await db.query(
      `SELECT p.id, p.entry_id AS "entryId", p.album_id AS "albumId", p.sort_order AS "sortOrder",
               p.calendar_event_id AS "calendarEventId", p.is_favorite AS "isFavorite",
              p.content_type AS "contentType", p.byte_size AS "byteSize", p.caption, p.taken_at AS "takenAt", p.created_at AS "createdAt"
       FROM couple_photos p WHERE p.couple_id = $1
         AND ($2::timestamptz IS NULL OR (p.created_at, p.id) < ($2::timestamptz, $3::uuid))
       ORDER BY p.created_at DESC, p.id DESC LIMIT $4::integer`, [coupleId, beforeAt, beforeId, PHOTO_PAGE_SIZE + 1]);
    const hasMore = result.rows.length > PHOTO_PAGE_SIZE;
    const pageRows = hasMore ? result.rows.slice(0, PHOTO_PAGE_SIZE) : result.rows;
    const photos = await Promise.all(pageRows.map(async (photo) => ({
      ...photo,
      url: `/api/couples/photos/${photo.id}`,
    })));
    const last = pageRows.at(-1);
    const nextCursor = hasMore && last ? `${new Date(last.createdAt).toISOString()}|${last.id}` : null;
    return NextResponse.json({ photos, nextCursor }, { headers: noStore });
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
      const albumId = input.albumId === undefined || input.albumId === null || input.albumId === "" ? null : input.albumId;
      if (albumId !== null) {
        if (!isUuid(albumId)) return NextResponse.json({ error: "Выбранный альбом не найден." }, { status: 400, headers: noStore });
        const album = await db.query("SELECT 1 FROM couple_albums WHERE id=$1 AND couple_id=$2", [albumId, coupleId]);
        if (!album.rowCount) return NextResponse.json({ error: "Выбранный альбом не найден." }, { status: 404, headers: noStore });
      }
      const calendarEventId = input.calendarEventId === undefined || input.calendarEventId === null || input.calendarEventId === "" ? null : input.calendarEventId;
      if (calendarEventId !== null) {
        if (!isUuid(calendarEventId)) return NextResponse.json({ error: "Выбранное событие не найдено." }, { status: 400, headers: noStore });
        const event = await db.query("SELECT 1 FROM calendar_events WHERE id = $1 AND couple_id = $2", [calendarEventId, coupleId]);
        if (!event.rowCount) return NextResponse.json({ error: "Выбранное событие не найдено." }, { status: 404, headers: noStore });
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
      const albumId = input.albumId === undefined || input.albumId === null || input.albumId === "" ? null : input.albumId;
      if (albumId !== null && !isUuid(albumId)) return NextResponse.json({ error: "Выбранный альбом не найден." }, { status: 400, headers: noStore });
      const calendarEventId = input.calendarEventId === undefined || input.calendarEventId === null || input.calendarEventId === "" ? null : input.calendarEventId;
      if (calendarEventId !== null && !isUuid(calendarEventId)) return NextResponse.json({ error: "Выбранное событие не найдено." }, { status: 400, headers: noStore });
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
        if (albumId !== null) {
          const album = await client.query("SELECT 1 FROM couple_albums WHERE id=$1 AND couple_id=$2 FOR KEY SHARE", [albumId, coupleId]);
          if (!album.rowCount) {
            await client.query("ROLLBACK");
            await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
            return NextResponse.json({ error: "Выбранный альбом не найден." }, { status: 404, headers: noStore });
          }
        }
        if (calendarEventId !== null) {
          const calendarEvent = await client.query("SELECT 1 FROM calendar_events WHERE id = $1 AND couple_id = $2 FOR KEY SHARE", [calendarEventId, coupleId]);
          if (!calendarEvent.rowCount) {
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
          `INSERT INTO couple_photos (id, couple_id, entry_id, album_id, calendar_event_id, object_key, content_type, byte_size, caption, taken_at, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [input.id, coupleId, entryId, albumId, calendarEventId, objectKey, image.contentType, image.size, caption, takenAt, user.id]);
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

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
    const coupleId = await getMembership(user.id);
    if (!coupleId) return NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore });
    if (!(await consumeRateLimit(`couple-photos:write:user:${user.id}`, 20, 3600))) return jsonTooManyRequests();
    const body = await readBoundedJson(request, 8 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте параметры фотографии." }, { status: 400, headers: noStore });
    const input = body as Record<string, unknown>;
    if (!isUuid(input.id)) return NextResponse.json({ error: "Проверьте параметры фотографии." }, { status: 400, headers: noStore });
    if (input.action === "move") {
      if (input.direction !== "up" && input.direction !== "down") return NextResponse.json({ error: "Проверьте порядок фотографии." }, { status: 400, headers: noStore });
      const client = await db.connect();
      let destroy = false;
      try {
        await client.query("BEGIN");
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user.id]);
        const lockedMembership = await client.query("SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1", [user.id]);
        if (lockedMembership.rows[0]?.couple_id !== coupleId) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Вы уже не состоите в этом пространстве." }, { status: 409, headers: noStore });
        }
        await client.query("SELECT id FROM couples WHERE id=$1 FOR UPDATE", [coupleId]);
        const stillMember = await client.query("SELECT 1 FROM couple_members WHERE user_id=$1 AND couple_id=$2 FOR UPDATE", [user.id, coupleId]);
        if (!stillMember.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore });
        }
        const target = await client.query("SELECT album_id FROM couple_photos WHERE id=$1 AND couple_id=$2 FOR UPDATE", [input.id, coupleId]);
        const albumId = target.rows[0]?.album_id as string | null | undefined;
        if (!target.rowCount || !albumId) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Фотография должна находиться в альбоме для изменения порядка." }, { status: 409, headers: noStore });
        }
        const ordered = await client.query("SELECT id FROM couple_photos WHERE couple_id=$1 AND album_id=$2 ORDER BY sort_order, created_at, id FOR UPDATE", [coupleId, albumId]);
        const ids = ordered.rows.map((row) => String(row.id));
        const index = ids.indexOf(input.id as string);
        const adjacent = input.direction === "up" ? index - 1 : index + 1;
        if (index >= 0 && adjacent >= 0 && adjacent < ids.length) {
          [ids[index], ids[adjacent]] = [ids[adjacent], ids[index]];
          await client.query(`UPDATE couple_photos AS photo SET sort_order=ranked.position::integer - 1
            FROM unnest($3::uuid[]) WITH ORDINALITY AS ranked(id, position)
            WHERE photo.id=ranked.id AND photo.couple_id=$1 AND photo.album_id=$2`, [coupleId, albumId, ids]);
        }
        await client.query("COMMIT");
        return NextResponse.json({ success: true }, { headers: noStore });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; throw error; }
        throw error;
      } finally { client.release(destroy); }
    }
    const assignments: string[] = [];
    const values: unknown[] = [input.id, coupleId];
    const add = (column: string, value: unknown, cast = "") => {
      values.push(value);
      assignments.push(`${column}=$${values.length}${cast}`);
    };
    if (Object.hasOwn(input, "isFavorite")) {
      if (typeof input.isFavorite !== "boolean") return NextResponse.json({ error: "Проверьте параметры фотографии." }, { status: 400, headers: noStore });
      add("is_favorite", input.isFavorite);
    }
    if (Object.hasOwn(input, "caption")) {
      if (typeof input.caption !== "string" || input.caption.trim().length > 500) return NextResponse.json({ error: "Подпись не должна превышать 500 символов." }, { status: 400, headers: noStore });
      add("caption", input.caption.trim());
    }
    if (Object.hasOwn(input, "takenAt")) {
      if (input.takenAt !== null && (typeof input.takenAt !== "string" || !Number.isFinite(Date.parse(input.takenAt)))) return NextResponse.json({ error: "Проверьте дату фотографии." }, { status: 400, headers: noStore });
      add("taken_at", input.takenAt === null ? null : new Date(input.takenAt as string), "::timestamptz");
    }
    if (Object.hasOwn(input, "albumId")) {
      const albumId = input.albumId === "" ? null : input.albumId;
      if (albumId !== null && !isUuid(albumId)) return NextResponse.json({ error: "Выбранный альбом не найден." }, { status: 400, headers: noStore });
      if (albumId !== null) {
        const album = await db.query("SELECT 1 FROM couple_albums WHERE id=$1 AND couple_id=$2", [albumId, coupleId]);
        if (!album.rowCount) return NextResponse.json({ error: "Выбранный альбом не найден." }, { status: 404, headers: noStore });
      }
      add("album_id", albumId, "::uuid");
    }
    if (Object.hasOwn(input, "sortOrder")) {
      if (!Number.isInteger(input.sortOrder) || (input.sortOrder as number) < -100000 || (input.sortOrder as number) > 100000) return NextResponse.json({ error: "Проверьте порядок фотографии." }, { status: 400, headers: noStore });
      add("sort_order", input.sortOrder);
    }
    if (!assignments.length) return NextResponse.json({ error: "Нет изменений для сохранения." }, { status: 400, headers: noStore });
    const result = await db.query(`UPDATE couple_photos SET ${assignments.join(", ")} WHERE id=$1 AND couple_id=$2
      RETURNING id, album_id AS \"albumId\", sort_order AS \"sortOrder\", is_favorite AS \"isFavorite\", caption, taken_at AS \"takenAt\"`, values);
    if (!result.rowCount) return NextResponse.json({ error: "Фотография не найдена." }, { status: 404, headers: noStore });
    return NextResponse.json({ photo: result.rows[0] }, { headers: noStore });
  } catch {
    console.error("Couple photo could not be updated.");
    return NextResponse.json({ error: "Не удалось изменить фотографию." }, { status: 500, headers: noStore });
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
