import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    let hasAvatar = false;
    try {
      const avatar = await db.query("SELECT avatar_key FROM profiles WHERE user_id = $1", [user.id]);
      hasAvatar = Boolean(avatar.rows[0]?.avatar_key);
    } catch {
      // Keep profile-name and session flows compatible until the additive avatar migration is applied.
    }
    return NextResponse.json({
      profile: { id: user.id, displayName: user.display_name ?? "", avatarUrl: hasAvatar ? "/api/profile/avatar" : null },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Profile could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить профиль." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
    if (!(await consumeRateLimit(`profile-update:user:${user.id}`, 20, 3600))) return jsonTooManyRequests();

    const body: unknown = await readBoundedJson(request, 16 * 1024);
    const displayName = body && typeof body === "object" && !Array.isArray(body) && "displayName" in body && typeof body.displayName === "string"
      ? body.displayName.trim()
      : "";
    if (!displayName || displayName.length > 60) {
      return NextResponse.json({ error: "Имя должно содержать от 1 до 60 символов." }, { status: 400 });
    }

    const result = await db.query(
      `INSERT INTO profiles (user_id, display_name)
       VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name, updated_at = NOW()
       RETURNING user_id, display_name`,
      [user.id, displayName]
    );
    return NextResponse.json({ profile: { id: result.rows[0].user_id, displayName: result.rows[0].display_name } }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Profile update failed.");
    return NextResponse.json({ error: "Не удалось сохранить имя." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
