import {digest,uploadIdentity,uploadReceipt,recordUpload,versions} from "@/lib/offline-server";
import { randomUUID } from "node:crypto";
import { unsafeText } from "@/lib/safety.mjs";
import { NextResponse } from "next/server";
import { db, inOfflineTransaction } from "@/lib/offline-db";
import { getCurrentUser } from "@/lib/session";
import { objectStorage } from "@/lib/object-storage";
import { isImageType, isUuid } from "@/lib/image-upload";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { enqueueObjectDeletions, processObjectDeletionQueue } from "@/lib/storage-cleanup";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { expandCalendarEvents } from "@/lib/calendar-core.mjs";
import { diagnoseImageFailure, imageFailureMessage } from "@/lib/image-diagnostics.mjs";
import { deleteOrEnqueuePhotoObjects, resolveUploadVisibility } from "@/lib/photo-cleanup-core.mjs";
import { safeDatabaseDiagnostic } from "@/lib/db-diagnostics-core.mjs";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", "Vary": "Cookie" };
const PHOTO_PAGE_SIZE = 48;
const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;

async function cleanupFailedUploadObjects(keys: string[], requestId: string) {
  try {
    const result = await deleteOrEnqueuePhotoObjects(keys, (key) => objectStorage.deleteStoredImage(key), async (failedKeys) => {
      const cleanupClient = await db.connect();
      let destroy = false;
      try {
        await cleanupClient.query("BEGIN");
        await enqueueObjectDeletions(cleanupClient, failedKeys);
        await cleanupClient.query("COMMIT");
      } catch (error) {
        try { await cleanupClient.query("ROLLBACK"); } catch { destroy = true; }
        throw error;
      } finally { cleanupClient.release(destroy); }
    });
    if (result.queued) console.warn("Photo upload cleanup queued for retry.", { requestId, queuedCount: result.queued });
  } catch (error) {
    const diagnostic = safeDatabaseDiagnostic(error, "enqueue_failed_photo_cleanup", requestId);
    console.error("Photo upload cleanup could not be completed.", diagnostic);
  }
}

async function getMembership(userId: string) {
  const result = await db.query("SELECT couple_id FROM couple_members WHERE user_id = $1 LIMIT 1", [userId]);
  return result.rows[0]?.couple_id as string | undefined;
}

async function validateOccurrence(client: { query(sql: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> }, coupleId: string, eventId: string, rawOccurrence: unknown) {
  if (rawOccurrence === undefined || rawOccurrence === null || rawOccurrence === "") return null;
  if (typeof rawOccurrence !== "string") return undefined;
  const parsed = new Date(rawOccurrence);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== rawOccurrence) return undefined;
  const result = await client.query(`SELECT id,starts_at AS "startsAt",ends_at AS "endsAt",all_day AS "allDay",time_zone AS "timeZone",recurrence
    FROM calendar_events WHERE id=$1 AND couple_id=$2`, [eventId, coupleId]);
  const row = result.rows[0];
  if (!row) return undefined;
  const exception = await client.query(`SELECT override FROM calendar_event_exceptions
    WHERE event_id=$1 AND occurrence_start=$2::timestamptz`, [eventId, rawOccurrence]);
  if (exception.rows.length && exception.rows[0].override === null) return undefined;
  const event = { ...row, exceptions: [], overrides: [] };
  const instances = expandCalendarEvents([event], new Date(parsed.getTime() - 1), new Date(parsed.getTime() + 1));
  return instances.some((instance) => instance.occurrenceStart === rawOccurrence || instance.seriesOccurrenceStart === rawOccurrence)
    ? rawOccurrence : undefined;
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
    let beforeAlbumOrder: number | null = null;
    if (rawCursor) {
      const parts = rawCursor.split("|");
      const isAlbumCursor = parts[0] === "a" && parts.length === 4;
      const isTimelineCursor = parts[0] === "t" && parts.length === 3;
      const isLegacyCursor = parts.length === 2;
      const order = isAlbumCursor ? Number(parts[1]) : null;
      const timestamp = isAlbumCursor ? parts[2] : isTimelineCursor ? parts[1] : isLegacyCursor ? parts[0] : "";
      const id = isAlbumCursor ? parts[3] : isTimelineCursor ? parts[2] : isLegacyCursor ? parts[1] : "";
      const parsed = new Date(timestamp);
      if ((!isAlbumCursor && !isTimelineCursor && !isLegacyCursor) || (isAlbumCursor && !Number.isInteger(order)) || !Number.isFinite(parsed.getTime()) || parsed.toISOString() !== timestamp || !isUuid(id)) {
        return NextResponse.json({ error: "Не удалось продолжить загрузку фотографий." }, { status: 400, headers: noStore });
      }
      beforeAt = parsed;
      beforeId = id;
      beforeAlbumOrder = order;
    }
    const url = new URL(request.url);
    const photoId = url.searchParams.get("photoId");
    if (photoId !== null && !isUuid(photoId)) return NextResponse.json({error:"Проверьте фотографию."},{status:400,headers:noStore});
    const albumId = url.searchParams.get("albumId");
    const scope = url.searchParams.get("scope");
    const tripId = url.searchParams.get("tripId");
    const tripOnly = url.searchParams.get("tripOnly") === "1";
    const month = url.searchParams.get("month");
    const query = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
    const favoriteOnly = url.searchParams.get("favorite") === "1";
    if (rawCursor && Boolean(albumId) !== (beforeAlbumOrder !== null)) return NextResponse.json({ error: "Не удалось продолжить загрузку фотографий." }, { status: 400, headers: noStore });
    if ((albumId && !isUuid(albumId)) || (tripId && !isUuid(tripId)) || (scope && !["shared", "private"].includes(scope)) ||
      (month && !/^\d{4}-(0[1-9]|1[0-2])$/u.test(month))) {
      return NextResponse.json({ error: "Проверьте параметры фильтра фотографий." }, { status: 400, headers: noStore });
    }
    const monthStart = month ? `${month}-01` : null;
    const result = await db.query(
      `SELECT p.id, p.entry_id AS "entryId", p.album_id AS "albumId", p.sort_order AS "sortOrder",
              p.calendar_event_id AS "calendarEventId", p.is_favorite AS "isFavorite", p.visibility,
              (p.owner_user_id=$11::uuid) AS "isMine", p.content_type AS "contentType", p.byte_size AS "byteSize", p.caption, p.taken_at AS "takenAt", p.created_at AS "createdAt",
              p.thumbnail_key AS "thumbnailKey", selected_link.sort_order AS "albumSortOrder",
              COALESCE(array_agg(DISTINCT ap.album_id) FILTER (WHERE ap.album_id IS NOT NULL), '{}') AS "albumIds",
              COALESCE(jsonb_agg(DISTINCT jsonb_build_object('eventId', cl.calendar_event_id, 'occurrenceStart', cl.occurrence_start))
                FILTER (WHERE cl.calendar_event_id IS NOT NULL), '[]'::jsonb) AS "calendarLinks",
              COALESCE(array_agg(DISTINCT a.trip_id) FILTER (WHERE a.trip_id IS NOT NULL), '{}') AS "tripIds"
       FROM couple_photos p
       LEFT JOIN couple_album_photos ap ON ap.couple_id=p.couple_id AND ap.photo_id=p.id
       LEFT JOIN couple_albums a ON a.couple_id=ap.couple_id AND a.id=ap.album_id
       LEFT JOIN couple_photo_calendar_links cl ON cl.couple_id=p.couple_id AND cl.photo_id=p.id
       LEFT JOIN couple_album_photos selected_link ON $2::uuid IS NOT NULL AND selected_link.couple_id=p.couple_id AND selected_link.album_id=$2 AND selected_link.photo_id=p.id
       WHERE p.couple_id=$1 AND ($14::uuid IS NULL OR p.id=$14::uuid)
         AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM couple_album_photos filter_link WHERE filter_link.couple_id=p.couple_id AND filter_link.photo_id=p.id AND filter_link.album_id=$2))
         AND ($3::text IS NULL OR p.visibility=$3)
         AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM couple_album_photos trip_link JOIN couple_albums trip_album ON trip_album.couple_id=trip_link.couple_id AND trip_album.id=trip_link.album_id WHERE trip_link.couple_id=p.couple_id AND trip_link.photo_id=p.id AND trip_album.trip_id=$4))
         AND (NOT $12::boolean OR EXISTS (SELECT 1 FROM couple_album_photos trip_link JOIN couple_albums trip_album ON trip_album.couple_id=trip_link.couple_id AND trip_album.id=trip_link.album_id WHERE trip_link.couple_id=p.couple_id AND trip_link.photo_id=p.id AND trip_album.trip_id IS NOT NULL))
         AND (NOT $5::boolean OR p.is_favorite)
         AND ($6::date IS NULL OR COALESCE(p.taken_at,p.created_at)::date >= $6::date AND COALESCE(p.taken_at,p.created_at)::date < ($6::date + INTERVAL '1 month'))
         AND ($7::text = '' OR p.caption ILIKE '%'||$7||'%' OR EXISTS (SELECT 1 FROM couple_album_photos search_link JOIN couple_albums search_album ON search_album.couple_id=search_link.couple_id AND search_album.id=search_link.album_id WHERE search_link.couple_id=p.couple_id AND search_link.photo_id=p.id AND (search_album.title ILIKE '%'||$7||'%' OR search_album.description ILIKE '%'||$7||'%')))
          AND ($8::timestamptz IS NULL OR
            ($2::uuid IS NULL AND (COALESCE(p.taken_at,p.created_at),p.id)<($8::timestamptz,$9::uuid)) OR
            ($2::uuid IS NOT NULL AND (selected_link.sort_order<$13::integer OR (selected_link.sort_order=$13::integer AND (COALESCE(p.taken_at,p.created_at),p.id)<($8::timestamptz,$9::uuid)))))
        GROUP BY p.id,selected_link.sort_order
        ORDER BY CASE WHEN $2::uuid IS NOT NULL THEN selected_link.sort_order END ASC NULLS LAST, COALESCE(p.taken_at,p.created_at) DESC,p.id DESC LIMIT $10::integer`,
      [coupleId, albumId, scope, tripId, favoriteOnly, monthStart, query, beforeAt, beforeId, PHOTO_PAGE_SIZE + 1, user.id, tripOnly, beforeAlbumOrder, photoId]);
    const hasMore = result.rows.length > PHOTO_PAGE_SIZE;
    const pageRows = hasMore ? result.rows.slice(0, PHOTO_PAGE_SIZE) : result.rows;
    const photos = await Promise.all(pageRows.map(async (photo) => ({
      ...photo,
      url: `/api/couples/photos/${photo.id}`,
      thumbnailUrl: photo.thumbnailKey ? `/api/couples/photos/${photo.id}?variant=thumbnail` : `/api/couples/photos/${photo.id}`,
    })));
    const last = pageRows.at(-1);
    const sortAt = last ? new Date(last.takenAt || last.createdAt).toISOString() : null;
    const nextCursor = hasMore && last && sortAt ? albumId
      ? `a|${Number(last.albumSortOrder ?? last.sortOrder)}|${sortAt}|${last.id}`
      : `t|${sortAt}|${last.id}` : null;
    return NextResponse.json({ photos, nextCursor }, { headers: noStore });
  } catch {
    console.error("Couple photos could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить фотографии." }, { status: 500, headers: noStore });
  }
}

export async function POST(request: Request) {
  const requestId = randomUUID();
  let failureStage = "request_validation";
  let rlsContextStatus: { userMatches: boolean; coupleMatches: boolean } | null = null;
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore });
    const coupleId = await getMembership(user.id);
    if (!coupleId) return NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore });
    if (!objectStorage.isConfigured()) return NextResponse.json({ error: "Хранилище фотографий ещё не настроено владельцем приложения." }, { status: 503, headers: noStore });
    const body = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте параметры фотографии." }, { status: 400, headers: noStore });
    const input = body as Record<string, unknown>;

    // One photo requires two calls. Reserve independent capacity for finishing
    // or cancelling issued tickets, including retries after a lost response.
    const phase = input.action === "complete" || input.action === "cancel" ? input.action : "upload";
    if (!await consumeRateLimit(`couple-photos:${phase}:user:${user.id}`, phase === "upload" ? 150 : 300, 3600))
      return jsonTooManyRequests();
    const scoped=request.headers.has("X-Two-Operation")||request.headers.has("X-Two-Scope");
    const hash=digest(JSON.stringify(["photo",input.id,request.headers.get("X-Two-Membership")]));
    if (input.action === "upload") {
      failureStage = "create_upload";
      if (!isImageType(input.contentType)) return NextResponse.json({ error: "Поддерживаются JPEG, PNG, WebP, HEIC и HEIF." }, { status: 400, headers: noStore });
      const requestedVisibility = input.visibility === undefined ? undefined : input.visibility === "shared" || input.visibility === "private" ? input.visibility : "invalid";
      if (requestedVisibility === "invalid") return NextResponse.json({ error: "Выберите доступ к фотографии." }, { status: 400, headers: noStore });
      let visibility: "shared" | "private" | null = requestedVisibility ?? null;
      const albumId = input.albumId === undefined || input.albumId === null || input.albumId === "" ? null : input.albumId;
      const entryId = input.entryId === undefined || input.entryId === null || input.entryId === "" ? null : input.entryId;
      const calendarEventId = input.calendarEventId === undefined || input.calendarEventId === null || input.calendarEventId === "" ? null : input.calendarEventId;
      if ((albumId !== null && !isUuid(albumId)) || (entryId !== null && !isUuid(entryId)) || (calendarEventId !== null && !isUuid(calendarEventId))) {
        return NextResponse.json({ error: "Проверьте выбранный альбом или событие." }, { status: 400, headers: noStore });
      }
      if (input.id !== undefined && !isUuid(input.id)) return NextResponse.json({ error: "Идентификатор загрузки некорректен." }, { status: 400, headers: noStore });
      const id = typeof input.id === "string" ? input.id : randomUUID();
      const pendingKey = `pending/couples/${coupleId}/${id}`;
      failureStage = "database_connect";
      const client = await db.connect();
      let destroy = false;
      try {
        failureStage = "begin_transaction";
        await client.query("BEGIN");
        failureStage = "verify_upload_context";
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user.id]);
        await client.query("SELECT id FROM couples WHERE id=$1 FOR UPDATE", [coupleId]);
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))",[coupleId]);
        const actor=scoped?await uploadIdentity(client,request,user.id):null;
        if(scoped&&!actor) {
          await client.query("ROLLBACK");
          return NextResponse.json({error:"Состав пары изменился.",locked:true},{status:403,headers:noStore});
        }
        if(actor) {
          const receipt=await uploadReceipt(client,actor,hash);
          if(receipt) {
            await client.query("ROLLBACK");
            return NextResponse.json({...receipt,alreadyCompleted:true},{status:receipt.error?409:200,headers:noStore});
          }
        }
        const membership = await client.query("SELECT 1 FROM couple_members WHERE user_id=$1 AND couple_id=$2", [user.id, coupleId]);
        if (!membership.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Вы уже не состоите в этом пространстве." }, { status: 409, headers: noStore }); }
        let albumVisibility: "shared" | "private" | null = null;
        let albumOwnerId: string | null = null;
        if (albumId) {
          const album = await client.query("SELECT visibility,owner_user_id FROM couple_albums WHERE id=$1 AND couple_id=$2 FOR KEY SHARE", [albumId, coupleId]);
          if (!album.rowCount) {
            await client.query("ROLLBACK");
            return NextResponse.json({ error: "Альбом не подходит для выбранного уровня доступа." }, { status: 404, headers: noStore });
          }
          albumVisibility = album.rows[0].visibility;
          albumOwnerId = album.rows[0].owner_user_id;
        }
        const visibilityDecision = resolveUploadVisibility({ requestedVisibility, albumVisibility, albumOwnerId, userId: user.id, confirmShare: input.confirmShare === true });
        if (visibilityDecision.error === "confirmation_required") {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Подтвердите, что фотография будет видна партнёру." }, { status: 409, headers: noStore });
        }
        if (visibilityDecision.error || !visibilityDecision.visibility) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Альбом не подходит для выбранного уровня доступа." }, { status: 404, headers: noStore });
        }
        visibility = visibilityDecision.visibility;
        if (entryId) {
          const entry = await client.query("SELECT 1 FROM couple_entries WHERE id=$1 AND couple_id=$2", [entryId, coupleId]);
          if (!entry.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Запись не найдена." }, { status: 404, headers: noStore }); }
        }
        let occurrenceStart: string | null = null;
        if (calendarEventId) {
          const validatedOccurrence = await validateOccurrence(client, coupleId, calendarEventId, input.occurrenceStart);
          if (validatedOccurrence === undefined) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Выберите существующий экземпляр события." }, { status: 400, headers: noStore }); }
          occurrenceStart = validatedOccurrence;
        } else if (input.occurrenceStart !== undefined && input.occurrenceStart !== null) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Для даты фотографии выберите событие." }, { status: 400, headers: noStore });
        }
        const existingUpload = await client.query(`SELECT pending_key,declared_type,visibility,album_id,entry_id,calendar_event_id,occurrence_start,expires_at
          FROM couple_photo_uploads WHERE id=$1 AND user_id=$2 AND couple_id=$3 FOR UPDATE`, [id,user.id,coupleId]);
        if (existingUpload.rowCount) {
          const current = existingUpload.rows[0];
          if (new Date(current.expires_at).getTime() <= Date.now()) {
            await client.query("DELETE FROM couple_photo_uploads WHERE id=$1", [id]);
            await client.query("COMMIT");
            await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
            return NextResponse.json({ error: "Срок загрузки истёк. Выберите фотографии ещё раз." }, { status: 410, headers: noStore });
          }
          const sameContext = current.pending_key === pendingKey && current.declared_type === input.contentType && current.visibility === visibility &&
            current.album_id === albumId && current.entry_id === entryId && current.calendar_event_id === calendarEventId &&
            (current.occurrence_start === null ? occurrenceStart === null : new Date(current.occurrence_start).toISOString() === occurrenceStart);
          if (!sameContext) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Параметры незавершённой загрузки изменились." }, { status: 409, headers: noStore }); }
        } else {
          const completed = await client.query("SELECT 1 FROM couple_photos WHERE id=$1 AND couple_id=$2 AND created_by=$3", [id,coupleId,user.id]);
          if (completed.rowCount) {
            const version=actor?(await versions(client,"photos",[id]))[id]:undefined;
            await client.query("COMMIT");
            return NextResponse.json({ id, alreadyCompleted: true,version }, { headers: noStore });
          }
        }
        if (!existingUpload.rowCount) {
        failureStage = "persist_photo_row";
        await client.query(`INSERT INTO couple_photo_uploads (id,couple_id,user_id,pending_key,declared_type,visibility,album_id,entry_id,calendar_event_id,occurrence_start,expires_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz,NOW()+INTERVAL '15 minutes')`,
        [id,coupleId,user.id,pendingKey,input.contentType,visibility,albumId,entryId,calendarEventId,occurrenceStart]);
        failureStage = "enqueue_pending_photo_cleanup";
        await enqueueObjectDeletions(client, [pendingKey], 15 * 60);
        }
        failureStage = "create_upload";
        const post = await objectStorage.createImageUpload(pendingKey, input.contentType);
        if (!post) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Хранилище фотографий недоступно." }, { status: 503, headers: noStore }); }
        failureStage = "commit_metadata";
        await client.query("COMMIT");
        return NextResponse.json({ id, url: post.url, fields: post.fields, maxBytes: MAX_UPLOAD_BYTES, visibility }, { headers: noStore });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
        throw error;
      } finally { client.release(destroy); }
    }

    if (input.action === "cancel") {
      if (!isUuid(input.id)) return NextResponse.json({ error: "Загрузка не найдена." }, { status: 400, headers: noStore });
      const client = await db.connect();
      let destroy = false;
      let pendingKey: string | null = null;
      try {
        await client.query("BEGIN");
        const upload = await client.query("DELETE FROM couple_photo_uploads WHERE id=$1 AND user_id=$2 AND couple_id=$3 RETURNING pending_key", [input.id,user.id,coupleId]);
        pendingKey = upload.rows[0]?.pending_key ?? null;
        await client.query("COMMIT");
      } catch (error) { try { await client.query("ROLLBACK"); } catch { destroy = true; } throw error; }
      finally { client.release(destroy); }
      if (pendingKey) await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
      return NextResponse.json({ success: true }, { headers: noStore });
    }

    if (input.action === "complete") {
      failureStage = "read_pending_object";
      if (!isUuid(input.id)) return NextResponse.json({ error: "Загрузка не найдена." }, { status: 400, headers: noStore });
      const caption = typeof input.caption === "string" ? input.caption.trim() : "";
      if (unsafeText(caption)) return NextResponse.json({ error:"Уберите угрозы или оскорбления из подписи." }, { status: 400, headers:noStore });
      if (caption.length > 500) return NextResponse.json({ error: "Подпись не должна превышать 500 символов." }, { status: 400, headers: noStore });
      let takenAt: Date | null = null;
      if (input.takenAt !== undefined && input.takenAt !== null && input.takenAt !== "") {
        if (typeof input.takenAt !== "string" || !Number.isFinite(Date.parse(input.takenAt))) return NextResponse.json({ error: "Проверьте дату фотографии." }, { status: 400, headers: noStore });
        takenAt = new Date(input.takenAt);
      }
      const objectKey = `couples/${coupleId}/${input.id}`;
      failureStage = "database_connect";
      const client = await db.connect();
      let destroy = false;
      let promotionAttempted = false;
      let commitAttempted = false;
      let version:string|undefined;
      let pendingKey = "";
      let thumbnailKey: string | null = null;
      try {
        failureStage = "begin_transaction";
        await client.query("BEGIN");
        failureStage = "verify_rls_context";
        const contextCheck = await client.query(`SELECT
          COALESCE(NULLIF(current_setting('app.user_id', true), '') = $1::text, false) AS user_matches,
          COALESCE(NULLIF(current_setting('app.couple_id', true), '') = $2::text, false) AS couple_matches`,
        [user.id, coupleId]);
        rlsContextStatus = {
          userMatches: contextCheck.rows[0]?.user_matches === true,
          coupleMatches: contextCheck.rows[0]?.couple_matches === true,
        };
        failureStage = "read_pending_object";
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user.id]);
        await client.query("SELECT id FROM couples WHERE id=$1 FOR UPDATE", [coupleId]);
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))",[coupleId]);
        const actor=scoped?await uploadIdentity(client,request,user.id):null;
        if(scoped&&!actor) {
          await client.query("ROLLBACK");
          return NextResponse.json({error:"Состав пары изменился.",locked:true},{status:403,headers:noStore});
        }
        const member = await client.query("SELECT couple_id FROM couple_members WHERE user_id=$1", [user.id]);
        if (member.rows[0]?.couple_id !== coupleId) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Вы уже не состоите в этом пространстве." }, { status: 409, headers: noStore }); }
        const upload = await client.query(`SELECT pending_key,declared_type,visibility,album_id,entry_id,calendar_event_id,occurrence_start,expires_at
          FROM couple_photo_uploads WHERE id=$1 AND user_id=$2 AND couple_id=$3 FOR UPDATE`, [input.id,user.id,coupleId]);
        if (!upload.rowCount) {
          const completed = await client.query("SELECT 1 FROM couple_photos WHERE id=$1 AND couple_id=$2 AND created_by=$3",
            [input.id,coupleId,user.id]);
          await client.query("ROLLBACK");
          return completed.rowCount ? NextResponse.json({success:true,id:input.id},{headers:noStore})
            : NextResponse.json({ error: "Загрузка не найдена." }, { status: 404, headers: noStore });
        }
        const metadata = upload.rows[0];
        pendingKey = metadata.pending_key;
        if (new Date(metadata.expires_at).getTime() <= Date.now()) {
          await client.query("DELETE FROM couple_photo_uploads WHERE id=$1", [input.id]);
          await client.query("COMMIT");
          await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
          return NextResponse.json({ error: "Срок загрузки истёк. Выберите фотографии ещё раз." }, { status: 410, headers: noStore });
        }
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`couple-photo:${input.id}`]);
        if (metadata.album_id) {
          const album = await client.query("SELECT 1 FROM couple_albums WHERE id=$1 AND couple_id=$2 AND visibility=$3 FOR KEY SHARE", [metadata.album_id,coupleId,metadata.visibility]);
          if (!album.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Альбом больше недоступен." }, { status: 409, headers: noStore }); }
        }
        thumbnailKey = `couples/${coupleId}/thumbnails/${input.id}.webp`;
        promotionAttempted = true;
        failureStage = "decode_image";
        const image = await objectStorage.validateAndPromoteImage(pendingKey, objectKey);
        if (!image || !image.thumbnailKey) {
          await client.query("ROLLBACK");
          await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
          return NextResponse.json({ error: "Файл не прошёл проверку типа или размера." }, { status: 400, headers: noStore });
        }
        if (image.thumbnailKey !== thumbnailKey) throw new Error("Normalized thumbnail path did not match the requested photo.");
        failureStage = "persist_photo_row";
        const effectiveTakenAt = takenAt ?? (image.takenAt ? new Date(image.takenAt) : null);
        await client.query(`INSERT INTO couple_photos (id,couple_id,entry_id,calendar_event_id,object_key,thumbnail_key,content_type,byte_size,caption,taken_at,created_by,owner_user_id,visibility)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12)`,
        [input.id,coupleId,metadata.entry_id,metadata.calendar_event_id,objectKey,thumbnailKey,image.contentType,image.size,caption,effectiveTakenAt,user.id,metadata.visibility]);
        if (metadata.album_id) {
          failureStage = "persist_album_link";
          await client.query(`INSERT INTO couple_album_photos(couple_id,album_id,photo_id)
            VALUES ($1,$2,$3) ON CONFLICT (couple_id,album_id,photo_id) DO NOTHING`, [coupleId,metadata.album_id,input.id]);
        }
        if (metadata.calendar_event_id) {
          failureStage = "persist_calendar_link";
          await client.query(`INSERT INTO couple_photo_calendar_links(couple_id,photo_id,calendar_event_id,occurrence_start,created_by)
            VALUES ($1,$2,$3,$4::timestamptz,$5) ON CONFLICT DO NOTHING`, [coupleId,input.id,metadata.calendar_event_id,metadata.occurrence_start,user.id]);
        }
        failureStage = "delete_upload_row";
        await client.query("DELETE FROM couple_photo_uploads WHERE id=$1", [input.id]);
        if(actor) version=await recordUpload(client,actor,hash,"photos",input.id);
        commitAttempted = true;
        failureStage = "commit_metadata";
        await client.query("COMMIT");
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
        if (promotionAttempted && !commitAttempted) {
          await cleanupFailedUploadObjects([objectKey, ...(thumbnailKey ? [thumbnailKey] : [])], requestId);
        }
        if (pendingKey) await cleanupFailedUploadObjects([pendingKey], requestId);
        throw error;
      } finally { client.release(destroy); }
      await objectStorage.deleteStoredImage(pendingKey).catch(() => undefined);
      return NextResponse.json({ success: true, id: input.id, version }, { status: 201, headers: noStore });
    }
    return NextResponse.json({ error: "Неизвестное действие." }, { status: 400, headers: noStore });
  } catch (error) {
    const diagnostic = diagnoseImageFailure(error, failureStage, requestId, rlsContextStatus ?? undefined);
    console.error("Couple photo operation failed.", diagnostic);
    return NextResponse.json({ error: `${imageFailureMessage(diagnostic.category)} Код: ${requestId}`, requestId }, { status: 500, headers: noStore });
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
      if (input.albumId !== undefined && !isUuid(input.albumId)) return NextResponse.json({ error: "Выбранный альбом не найден." }, { status: 400, headers: noStore });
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
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))",[coupleId]);
        const stillMember = await client.query("SELECT 1 FROM couple_members WHERE user_id=$1 AND couple_id=$2", [user.id, coupleId]);
        if (!stillMember.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore });
        }
        const target = await client.query("SELECT album_id FROM couple_photos WHERE id=$1 AND couple_id=$2 FOR UPDATE", [input.id, coupleId]);
        const albumId = (typeof input.albumId === "string" && isUuid(input.albumId) ? input.albumId : target.rows[0]?.album_id) as string | null | undefined;
        if (!target.rowCount || !albumId) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Фотография должна находиться в альбоме для изменения порядка." }, { status: 409, headers: noStore });
        }
        const linked = await client.query("SELECT 1 FROM couple_album_photos WHERE couple_id=$1 AND album_id=$2 AND photo_id=$3 FOR UPDATE", [coupleId,albumId,input.id]);
        if (!linked.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Фотография не входит в этот альбом." }, { status: 409, headers: noStore }); }
        const ordered = await client.query("SELECT photo_id FROM couple_album_photos WHERE couple_id=$1 AND album_id=$2 ORDER BY sort_order, created_at, photo_id FOR UPDATE", [coupleId, albumId]);
        const ids = ordered.rows.map((row) => String(row.photo_id));
        const index = ids.indexOf(input.id as string);
        const adjacent = input.direction === "up" ? index - 1 : index + 1;
        if (index >= 0 && adjacent >= 0 && adjacent < ids.length) {
          [ids[index], ids[adjacent]] = [ids[adjacent], ids[index]];
          await client.query(`UPDATE couple_album_photos AS link SET sort_order=ranked.position::integer - 1
            FROM unnest($3::uuid[]) WITH ORDINALITY AS ranked(id, position)
            WHERE link.photo_id=ranked.id AND link.couple_id=$1 AND link.album_id=$2`, [coupleId, albumId, ids]);
        }
        await client.query("COMMIT");
        return NextResponse.json({ success: true }, { headers: noStore });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; throw error; }
        throw error;
      } finally { client.release(destroy); }
    }

    if (input.action === "album-link") {
      if (!isUuid(input.albumId) || (input.operation !== "add" && input.operation !== "remove")) return NextResponse.json({ error: "Проверьте альбом." }, { status: 400, headers: noStore });
      const client = await db.connect();
      let destroy = false;
      try {
        await client.query("BEGIN");
        await client.query("SELECT id FROM couples WHERE id=$1 FOR UPDATE", [coupleId]);
        const photo = await client.query("SELECT visibility,owner_user_id FROM couple_photos WHERE id=$1 AND couple_id=$2 FOR UPDATE", [input.id,coupleId]);
        const album = await client.query("SELECT visibility,owner_user_id FROM couple_albums WHERE id=$1 AND couple_id=$2 FOR KEY SHARE", [input.albumId,coupleId]);
        if (!photo.rowCount || !album.rowCount || photo.rows[0].visibility !== album.rows[0].visibility ||
          (photo.rows[0].visibility === "private" && (photo.rows[0].owner_user_id !== user.id || album.rows[0].owner_user_id !== user.id))) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Фотография и альбом имеют разные настройки доступа." }, { status: 404, headers: noStore });
        }
        if (input.operation === "add") {
          await client.query(`INSERT INTO couple_album_photos(couple_id,album_id,photo_id)
            VALUES ($1,$2,$3) ON CONFLICT (couple_id,album_id,photo_id) DO NOTHING`, [coupleId,input.albumId,input.id]);
        } else {
          await client.query("UPDATE couple_albums SET cover_photo_id=NULL,updated_at=NOW() WHERE couple_id=$1 AND id=$2 AND cover_photo_id=$3", [coupleId,input.albumId,input.id]);
          await client.query("DELETE FROM couple_album_photos WHERE couple_id=$1 AND album_id=$2 AND photo_id=$3", [coupleId,input.albumId,input.id]);
        }
        await client.query("COMMIT");
        return NextResponse.json({ success: true }, { headers: noStore });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
        throw error;
      } finally { client.release(destroy); }
    }

    if (input.action === "visibility") {
      const nextVisibility = input.visibility;
      if ((nextVisibility !== "shared" && nextVisibility !== "private") ||
        (nextVisibility === "shared" && input.confirmShare !== true) ||
        (nextVisibility === "private" && input.confirmPrivate !== true)) {
        return NextResponse.json({ error: "Подтвердите изменение доступа к фотографии." }, { status: 400, headers: noStore });
      }
      const targetAlbumId = input.albumId === undefined || input.albumId === null || input.albumId === "" ? null : input.albumId;
      if (targetAlbumId !== null && !isUuid(targetAlbumId)) return NextResponse.json({ error: "Выбранный альбом не найден." }, { status: 400, headers: noStore });
      const client = await db.connect();
      let destroy = false;
      try {
        await client.query("BEGIN");
        await client.query("SELECT id FROM couples WHERE id=$1 FOR UPDATE", [coupleId]);
        const photo = await client.query("SELECT visibility,owner_user_id FROM couple_photos WHERE id=$1 AND couple_id=$2 FOR UPDATE", [input.id,coupleId]);
        if (!photo.rowCount || photo.rows[0].owner_user_id !== user.id) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Изменить доступ может только автор фотографии." }, { status: 404, headers: noStore });
        }
        if (targetAlbumId !== null) {
          const targetAlbum = await client.query("SELECT visibility,owner_user_id FROM couple_albums WHERE id=$1 AND couple_id=$2 FOR KEY SHARE", [targetAlbumId,coupleId]);
          if (!targetAlbum.rowCount || targetAlbum.rows[0].visibility !== nextVisibility ||
            (nextVisibility === "private" && targetAlbum.rows[0].owner_user_id !== user.id)) {
            await client.query("ROLLBACK");
            return NextResponse.json({ error: "Альбом не подходит для выбранного уровня доступа." }, { status: 404, headers: noStore });
          }
        }
        if (photo.rows[0].visibility !== nextVisibility) {
          await client.query("UPDATE couple_albums SET cover_photo_id=NULL,updated_at=NOW() WHERE couple_id=$1 AND cover_photo_id=$2", [coupleId,input.id]);
          await client.query("UPDATE couples SET cover_photo_id=NULL,updated_at=NOW() WHERE id=$1 AND cover_photo_id=$2", [coupleId,input.id]);
          await client.query("UPDATE couple_trips SET cover_photo_id=NULL,updated_at=NOW() WHERE couple_id=$1 AND cover_photo_id=$2", [coupleId,input.id]);
          await client.query("DELETE FROM couple_album_photos WHERE couple_id=$1 AND photo_id=$2", [coupleId,input.id]);
          await client.query("UPDATE couple_photos SET visibility=$3,owner_user_id=$4,album_id=NULL WHERE id=$1 AND couple_id=$2", [input.id,coupleId,nextVisibility,user.id]);
        }
        if (targetAlbumId !== null) await client.query(`INSERT INTO couple_album_photos(couple_id,album_id,photo_id)
          VALUES ($1,$2,$3) ON CONFLICT (couple_id,album_id,photo_id) DO NOTHING`, [coupleId,targetAlbumId,input.id]);
        await client.query("COMMIT");
        return NextResponse.json({ success: true, visibility: nextVisibility }, { headers: noStore });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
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
      if (unsafeText(input.caption)) return NextResponse.json({ error:"Уберите угрозы или оскорбления из подписи." }, { status: 400, headers:noStore });
      add("caption", input.caption.trim());
    }
    if (Object.hasOwn(input, "takenAt")) {
      if (input.takenAt !== null && (typeof input.takenAt !== "string" || !Number.isFinite(Date.parse(input.takenAt)))) return NextResponse.json({ error: "Проверьте дату фотографии." }, { status: 400, headers: noStore });
      add("taken_at", input.takenAt === null ? null : new Date(input.takenAt as string), "::timestamptz");
    }
    if (Object.hasOwn(input, "albumId")) return NextResponse.json({ error: "Используйте действие добавления или удаления фотографии из альбома." }, { status: 400, headers: noStore });
    if (Object.hasOwn(input, "sortOrder")) {
      if (!Number.isInteger(input.sortOrder) || (input.sortOrder as number) < -100000 || (input.sortOrder as number) > 100000) return NextResponse.json({ error: "Проверьте порядок фотографии." }, { status: 400, headers: noStore });
      add("sort_order", input.sortOrder);
    }
    if (!assignments.length) return NextResponse.json({ error: "Нет изменений для сохранения." }, { status: 400, headers: noStore });
    const result = await db.query(`UPDATE couple_photos SET ${assignments.join(", ")} WHERE id=$1 AND couple_id=$2
      RETURNING id, album_id AS \"albumId\", sort_order AS \"sortOrder\", is_favorite AS \"isFavorite\", visibility, caption, taken_at AS \"takenAt\"`, values);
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
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))",[coupleId]);
      const member = await client.query("SELECT 1 FROM couple_members WHERE user_id = $1 AND couple_id = $2", [user.id, coupleId]);
      if (!member.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Фотография не найдена." }, { status: 404, headers: noStore });
      }
      const photo = await client.query("SELECT object_key,thumbnail_key FROM couple_photos WHERE id = $1 AND couple_id = $2 FOR UPDATE", [id, coupleId]);
      if (!photo.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Фотография не найдена." }, { status: 404, headers: noStore });
      }
      await enqueueObjectDeletions(client, [photo.rows[0].object_key, photo.rows[0].thumbnail_key].filter((key): key is string => typeof key === "string"));
      await client.query("DELETE FROM couple_photos WHERE id = $1 AND couple_id = $2", [id, coupleId]);
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
      throw error;
    } finally { client.release(destroy); }
    if (!inOfflineTransaction()) await processObjectDeletionQueue(10).catch(() => undefined);
    return NextResponse.json({ success: true }, { headers: noStore });
  } catch {
    console.error("Couple photo could not be deleted.");
    return NextResponse.json({ error: "Не удалось удалить фотографию." }, { status: 500, headers: noStore });
  }
}
