import { NextResponse } from "next/server";
import { db } from "@/lib/offline-db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { isValidDateOnly } from "@/lib/calendar-core.mjs";
import { isUuid } from "@/lib/image-upload";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", Vary: "Cookie" };

async function getMembership(userId: string): Promise<string | null> {
  const result = await db.query("SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1", [userId]);
  return result.rows[0]?.couple_id ?? null;
}

async function requestContext() {
  const user = await getCurrentUser();
  if (!user) return { response: NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore }) };
  const coupleId = await getMembership(user.id);
  if (!coupleId) return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore }) };
  if (!(await consumeRateLimit("couple-albums:" + user.id, 120, 3600))) return { response: jsonTooManyRequests() };
  return { user, coupleId };
}

function parseAlbum(input: Record<string, unknown>) {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const startsOn = input.startsOn === null || input.startsOn === "" ? null : typeof input.startsOn === "string" ? input.startsOn : undefined;
  const endsOn = input.endsOn === null || input.endsOn === "" ? null : typeof input.endsOn === "string" ? input.endsOn : undefined;
  if (!title || title.length > 120 || description.length > 3000 || startsOn === undefined || endsOn === undefined
    || startsOn && !isValidDateOnly(startsOn) || endsOn && !isValidDateOnly(endsOn)
    || startsOn && endsOn && endsOn < startsOn) return null;
  return { title, description, startsOn, endsOn };
}

export async function GET() {
  try {
    const context = await requestContext();
    if ("response" in context) return context.response;
    const result = await db.query(`SELECT a.id, a.title, a.description, a.starts_on AS "startsOn", a.ends_on AS "endsOn", a.calendar_event_id AS "calendarEventId",
        a.cover_photo_id AS "coverPhotoId", a.visibility, (a.owner_user_id=$2) AS "isMine", a.trip_id AS "tripId", t.title AS "tripTitle", a.created_at AS "createdAt",
        count(ap.photo_id)::int AS "photoCount",
        CASE WHEN a.cover_photo_id IS NOT NULL THEN '/api/couples/photos/'||a.cover_photo_id::text||'?variant=thumbnail' ELSE NULL END AS "coverUrl"
      FROM couple_albums a
      LEFT JOIN couple_trips t ON t.id=a.trip_id AND t.couple_id=a.couple_id
      LEFT JOIN couple_album_photos ap ON ap.album_id=a.id AND ap.couple_id=a.couple_id
      WHERE a.couple_id=$1
      GROUP BY a.id, t.title
      ORDER BY a.starts_on DESC NULLS LAST, a.created_at DESC
      LIMIT 200`, [context.coupleId, context.user.id]);
    return NextResponse.json({ albums: result.rows }, { headers: noStore });
  } catch {
    console.error("Couple albums could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить альбомы." }, { status: 500, headers: noStore });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const context = await requestContext();
    if ("response" in context) return context.response;
    const body = await readBoundedJson(request, 8 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте данные альбома." }, { status: 400, headers: noStore });
    const album = parseAlbum(body as Record<string, unknown>);
    if (!album) return NextResponse.json({ error: "Проверьте название, описание и период альбома." }, { status: 400, headers: noStore });
    const input = body as Record<string, unknown>;
    const visibility = input.visibility === undefined ? "shared" : input.visibility;
    if (visibility !== "shared" && visibility !== "private") return NextResponse.json({ error: "Выберите доступ к альбому." }, { status: 400, headers: noStore });
    const calendarEventId = input.calendarEventId === undefined || input.calendarEventId === null || input.calendarEventId === "" ? null : input.calendarEventId;
    if (calendarEventId !== null && !isUuid(calendarEventId)) return NextResponse.json({ error: "Событие путешествия не найдено." }, { status: 400, headers: noStore });
    if ((calendarEventId !== null || input.tripId) && visibility !== "shared") return NextResponse.json({ error: "Альбом путешествия должен быть общим." }, { status: 400, headers: noStore });
    if (calendarEventId !== null) {
      const client = await db.connect();
      let destroy = false;
      try {
        await client.query("BEGIN");
        const event = await client.query("SELECT starts_at, ends_at FROM calendar_events WHERE id=$1 AND couple_id=$2 FOR KEY SHARE", [calendarEventId, context.coupleId]);
        if (!event.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Событие путешествия не найдено." }, { status: 404, headers: noStore });
        }
        const result = await client.query(`INSERT INTO couple_albums (couple_id, title, description, starts_on, ends_on, calendar_event_id, visibility, owner_user_id, created_by)
          VALUES ($1, $2, $3, COALESCE($4::date, $5::date), COALESCE($6::date, $7::date), $8, 'shared', $9, $9)
          ON CONFLICT (couple_id, calendar_event_id) WHERE calendar_event_id IS NOT NULL DO NOTHING
          RETURNING id, title, description, starts_on AS "startsOn", ends_on AS "endsOn", calendar_event_id AS "calendarEventId", cover_photo_id AS "coverPhotoId", visibility, created_at AS "createdAt"`,
        [context.coupleId, album.title, album.description, album.startsOn, event.rows[0].starts_at, album.endsOn, event.rows[0].ends_at, calendarEventId, context.user.id]);
        const saved = result.rows[0] ?? (await client.query(`SELECT id, title, description, starts_on AS "startsOn", ends_on AS "endsOn", calendar_event_id AS "calendarEventId", cover_photo_id AS "coverPhotoId", created_at AS "createdAt"
          FROM couple_albums WHERE couple_id=$1 AND calendar_event_id=$2 FOR UPDATE`, [context.coupleId, calendarEventId])).rows[0];
        await client.query("COMMIT");
        return NextResponse.json({ album: saved, reused: !result.rowCount }, { status: result.rowCount ? 201 : 200, headers: noStore });
      } catch {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
        console.error("Trip album could not be created.");
        return NextResponse.json({ error: "Не удалось создать альбом путешествия." }, { status: 500, headers: noStore });
      } finally { client.release(destroy); }
    }
    const result = await db.query(`INSERT INTO couple_albums (couple_id, title, description, starts_on, ends_on, visibility, owner_user_id, created_by)
      VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $7)
      RETURNING id, title, description, starts_on AS "startsOn", ends_on AS "endsOn", cover_photo_id AS "coverPhotoId", visibility, created_at AS "createdAt"`,
    [context.coupleId, album.title, album.description, album.startsOn, album.endsOn, visibility, context.user.id]);
    return NextResponse.json({ album: result.rows[0] }, { status: 201, headers: noStore });
  } catch {
    console.error("Couple album could not be created.");
    return NextResponse.json({ error: "Не удалось создать альбом." }, { status: 500, headers: noStore });
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const context = await requestContext();
    if ("response" in context) return context.response;
    const body = await readBoundedJson(request, 8 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Проверьте данные альбома." }, { status: 400, headers: noStore });
    const input = body as Record<string, unknown>;
    if (!isUuid(input.id)) return NextResponse.json({ error: "Альбом не найден." }, { status: 404, headers: noStore });
    if (Object.hasOwn(input, "visibility")) return NextResponse.json({ error: "Уровень доступа нельзя менять в режиме редактирования." }, { status: 400, headers: noStore });
    const existing = await db.query(`SELECT title, description, starts_on AS "startsOn", ends_on AS "endsOn", cover_photo_id AS "coverPhotoId",visibility,owner_user_id
      FROM couple_albums WHERE id=$1 AND couple_id=$2`, [input.id, context.coupleId]);
    if (!existing.rowCount) return NextResponse.json({ error: "Альбом не найден." }, { status: 404, headers: noStore });
    const hasCover = Object.hasOwn(input, "coverPhotoId");
    const coverPhotoId = hasCover ? input.coverPhotoId : existing.rows[0].coverPhotoId;
    if (hasCover && input.coverPhotoId !== null) {
      if (!isUuid(input.coverPhotoId)) return NextResponse.json({ error: "Обложка не найдена." }, { status: 400, headers: noStore });
      const photo = await db.query(`SELECT 1 FROM couple_photos p JOIN couple_album_photos link ON link.couple_id=p.couple_id AND link.photo_id=p.id
        WHERE p.id=$1 AND p.couple_id=$2 AND link.album_id=$3 AND p.visibility=$4
          AND ($4='shared' OR p.owner_user_id=$5 AND $6=$5)`,
      [input.coverPhotoId, context.coupleId, input.id, existing.rows[0].visibility, context.user.id, existing.rows[0].owner_user_id]);
      if (!photo.rowCount) return NextResponse.json({ error: "Обложка должна быть фотографией этого альбома." }, { status: 400, headers: noStore });
    }
    const merged = {
      title: Object.hasOwn(input, "title") ? input.title : existing.rows[0].title,
      description: Object.hasOwn(input, "description") ? input.description : existing.rows[0].description,
      startsOn: Object.hasOwn(input, "startsOn") ? input.startsOn : existing.rows[0].startsOn,
      endsOn: Object.hasOwn(input, "endsOn") ? input.endsOn : existing.rows[0].endsOn,
    };
    const album = parseAlbum(merged);
    if (!album) return NextResponse.json({ error: "Проверьте название, описание и период альбома." }, { status: 400, headers: noStore });
    const result = await db.query(`WITH updated AS (
      UPDATE couple_albums SET title=$3, description=$4, starts_on=$5::date, ends_on=$6::date,
        cover_photo_id=CASE WHEN $7 THEN $8::uuid ELSE cover_photo_id END, updated_at=NOW()
      WHERE id=$1 AND couple_id=$2
      RETURNING id,couple_id,trip_id,title,description,starts_on,ends_on,cover_photo_id,created_at
    ), trip_cover AS (
      UPDATE couple_trips t SET cover_photo_id=u.cover_photo_id,updated_at=NOW()
      FROM updated u WHERE u.trip_id=t.id AND u.couple_id=t.couple_id
      RETURNING t.id
    )
    SELECT u.id,u.title,u.description,u.starts_on AS "startsOn",u.ends_on AS "endsOn",u.cover_photo_id AS "coverPhotoId",u.created_at AS "createdAt"
    FROM updated u LEFT JOIN (SELECT count(*) FROM trip_cover) linked ON TRUE`,
    [input.id, context.coupleId, album.title, album.description, album.startsOn, album.endsOn, hasCover, coverPhotoId ?? null]);
    if (!result.rowCount) return NextResponse.json({ error: "Альбом не найден." }, { status: 404, headers: noStore });
    return NextResponse.json({ album: result.rows[0] }, { headers: noStore });
  } catch {
    console.error("Couple album could not be updated.");
    return NextResponse.json({ error: "Не удалось изменить альбом." }, { status: 500, headers: noStore });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const context = await requestContext();
    if ("response" in context) return context.response;
    const id = new URL(request.url).searchParams.get("id");
    if (!isUuid(id)) return NextResponse.json({ error: "Альбом не найден." }, { status: 404, headers: noStore });
    const result = await db.query("DELETE FROM couple_albums WHERE id=$1 AND couple_id=$2 RETURNING id", [id, context.coupleId]);
    if (!result.rowCount) return NextResponse.json({ error: "Альбом не найден." }, { status: 404, headers: noStore });
    return NextResponse.json({ success: true }, { headers: noStore });
  } catch {
    console.error("Couple album could not be deleted.");
    return NextResponse.json({ error: "Не удалось удалить альбом." }, { status: 500, headers: noStore });
  }
}
