import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { buildProfileUpsert, normalizeProfilePatch } from "@/lib/profile-data-core.mjs";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    const result = await db.query("SELECT display_name, avatar_key, birthday, birthday_visibility, gender, city FROM profiles WHERE user_id = $1", [user.id]);
    const profile = result.rows[0];
    return NextResponse.json({
      profile: {
        id: user.id,
        displayName: profile?.display_name ?? user.display_name ?? "",
        avatarUrl: profile?.avatar_key ? "/api/profile/avatar" : null,
        avatarVersion: profile?.avatar_key ? createHash("sha256").update(profile.avatar_key).digest("hex").slice(0,24) : null,
        birthday: profile?.birthday ? new Date(profile.birthday).toISOString().slice(0, 10) : "",
        birthdayVisibility: profile?.birthday_visibility ?? "partner",
        gender: profile?.gender ?? "",
        city: profile?.city ?? "",
      },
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
    const normalized = normalizeProfilePatch(body);
    if (normalized.error) return NextResponse.json({ error: normalized.error }, { status: 400 });
    const query = buildProfileUpsert(user.id, normalized.updates);
    const result = await db.query(query.sql, query.values);
    const profile = result.rows[0];
    return NextResponse.json({ profile: {
      id: profile.user_id,
      displayName: profile.display_name ?? "",
      birthday: profile.birthday ? new Date(profile.birthday).toISOString().slice(0, 10) : "",
      birthdayVisibility: profile.birthday_visibility,
      gender: profile.gender ?? "",
      city: profile.city ?? "",
    } }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Profile update failed.");
    return NextResponse.json({ error: "Не удалось сохранить имя." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
