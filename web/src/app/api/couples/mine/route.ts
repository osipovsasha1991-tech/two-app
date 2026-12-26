
import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export async function GET() {
  try {
    const user = await getCurrentUser();

    if (!user) {
      return NextResponse.json(
        { error: "Сначала войдите в аккаунт." },
        { status: 401 }
      );
    }

    const coupleResult = await db.query(
      `SELECT
         c.id,
         c.name,
         c.created_at,
         CASE WHEN c.cover_photo_id IS NOT NULL THEN '/api/couples/photos/' || c.cover_photo_id::text ELSE NULL END AS "coverPhotoUrl",
         cm.role
       FROM couple_members cm
       JOIN couples c ON c.id = cm.couple_id
       WHERE cm.user_id = $1
       LIMIT 1`,
      [user.id]
    );

    if (coupleResult.rows.length === 0) {
      return NextResponse.json(
        {
          couple: null,
          members: [],
        },
        {
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    const couple = coupleResult.rows[0];

    const membersResult = await db.query(
      `SELECT
         cm.user_id,
         cm.role,
         cm.joined_at,
         p.display_name,
         p.avatar_url
       FROM couple_members cm
       LEFT JOIN profiles p ON p.user_id = cm.user_id
       WHERE cm.couple_id = $1
       ORDER BY
         CASE WHEN cm.role = 'owner' THEN 0 ELSE 1 END,
         cm.joined_at ASC`,
      [couple.id]
    );

    let avatarKeys = new Map<string, string>();
    try {
      const avatarResult = await db.query("SELECT user_id, avatar_key FROM profiles WHERE user_id = ANY($1::uuid[]) AND avatar_key IS NOT NULL", [membersResult.rows.map((member) => member.user_id)]);
      avatarKeys = new Map(avatarResult.rows.map((row) => [row.user_id as string, row.avatar_key as string]));
    } catch {
      // The avatar_key column is additive; names and couple membership remain available before its migration.
    }
    const members = membersResult.rows.map((member) => {
      const avatar = avatarKeys.get(member.user_id);
      return {
        ...member,
        avatarVersion: avatar ? createHash("sha256").update(avatar).digest("hex").slice(0,24) : null,
        avatar_url: avatarKeys.has(member.user_id) ? `/api/profile/avatar?userId=${encodeURIComponent(member.user_id)}` : member.avatar_url,
      };
    });

    return NextResponse.json(
      {
        couple,
        members,
      },
      {
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch {
    console.error("Couple space could not be loaded.");

    return NextResponse.json(
      { error: "Не удалось загрузить общее пространство." },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
  if (!(await consumeRateLimit(`couple-name:user:${user.id}`, 10, 3600))) return jsonTooManyRequests();

  const body: unknown = await readBoundedJson(request, 16 * 1024);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Укажите название пространства." }, { status: 400 });
  }
  const input = body as Record<string, unknown>;
  const setCover = input.action === "set_cover";
  const photoId = typeof input.photoId === "string" ? input.photoId : "";
  if (setCover && !UUID.test(photoId)) return NextResponse.json({ error: "Выберите фотографию пары." }, { status: 400 });
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!setCover && (!name || name.length > 60)) return NextResponse.json({ error: "Название должно содержать от 1 до 60 символов." }, { status: 400 });

  let client;
  let destroy = false;
  let transactionOpen = false;
  try {
    client = await db.connect();
    await client.query("BEGIN");
    transactionOpen = true;
    // Serialize name changes with departure/ownership transfer for this user.
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [user.id]);
    const membership = await client.query("SELECT couple_id FROM couple_members WHERE user_id = $1 LIMIT 1", [user.id]);
    if (!membership.rows[0]) {
      await client.query("ROLLBACK"); transactionOpen = false;
      return NextResponse.json({ error: "Общее пространство не найдено." }, { status: 404 });
    }
    const coupleId = membership.rows[0].couple_id;
    if (!setCover) await client.query("SELECT set_config('app.rename_space', '1', true)");
    await client.query("SELECT id FROM couples WHERE id = $1 FOR UPDATE", [coupleId]);
    const currentMembership = await client.query("SELECT role FROM couple_members WHERE user_id = $1 AND couple_id = $2", [user.id, coupleId]);
    const role = currentMembership.rows[0]?.role;
    if (role !== "owner" && (setCover || role !== "member")) {
      await client.query("ROLLBACK"); transactionOpen = false;
      return NextResponse.json({ error: setCover ? "Общую фотографию может изменить владелец пространства." : "Нет доступа к пространству." }, { status: 403 });
    }
    if (setCover) {
      const photo = await client.query("SELECT id FROM couple_photos WHERE id=$1 AND couple_id=$2 FOR KEY SHARE", [photoId, coupleId]);
      if (!photo.rowCount) {
        await client.query("ROLLBACK"); transactionOpen = false;
        return NextResponse.json({ error: "Фотография не найдена в этом пространстве." }, { status: 404 });
      }
      const result = await client.query(`UPDATE couples SET cover_photo_id=$2, updated_at=NOW() WHERE id=$1
        RETURNING id, name, created_at, '/api/couples/photos/' || cover_photo_id::text AS "coverPhotoUrl"`, [coupleId, photoId]);
      await client.query("COMMIT"); transactionOpen = false;
      return NextResponse.json({ couple: { ...result.rows[0], role: "owner" } }, { headers: { "Cache-Control": "no-store, private", Vary: "Cookie" } });
    }
    const result = await client.query(
      `UPDATE couples SET name = $2, updated_at = NOW() WHERE id = $1
        RETURNING id, name, created_at, CASE WHEN cover_photo_id IS NOT NULL THEN '/api/couples/photos/' || cover_photo_id::text ELSE NULL END AS "coverPhotoUrl"`,
      [coupleId, name]
    );
    if (result.rowCount !== 1) throw new Error("Space rename failed");
    await client.query("COMMIT"); transactionOpen = false;
    return NextResponse.json({ couple: { ...result.rows[0], role } }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    if (client && transactionOpen) {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
    }
    console.error("Couple space settings could not be updated.");
    return NextResponse.json({ error: "Не удалось сохранить название." }, { status: 500 });
  } finally { client?.release(destroy); }
}
