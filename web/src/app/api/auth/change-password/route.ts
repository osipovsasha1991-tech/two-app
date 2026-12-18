import { betaRequest, isReviewer } from "@/lib/staging-beta-core.mjs";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/auth";
import { rollbackAndReleaseClient } from "@/lib/api-safety-core.mjs";
import { getCurrentSessionTokenHash, getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, isValidPassword, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });

  const user = await getCurrentUser();
  if (user && betaRequest(process.env, request.headers) && isReviewer(process.env, user.email)) {
    return NextResponse.json({ error: "Для проверочного аккаунта изменение пароля отключено." }, { status: 403 });
  }
  if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });

  if (
    !(await consumeRateLimit("password-change:global", 1000, 3600)) ||
    !(await consumeRateLimit(`password-change:user:${user.id}`, 5, 3600))
  ) return jsonTooManyRequests();

  const body: unknown = await readBoundedJson(request, 16 * 1024);

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Проверьте введённые данные." }, { status: 400 });
  }
  const values = body as Record<string, unknown>;
  const currentPassword = typeof values.currentPassword === "string" ? values.currentPassword : "";
  const newPassword = typeof values.newPassword === "string" ? values.newPassword : "";
  if (!currentPassword || !isValidPassword(newPassword)) {
    return NextResponse.json({ error: "Введите текущий пароль и новый пароль от 6 до 72 символов и не более 72 байт UTF-8." }, { status: 400 });
  }
  if (currentPassword === newPassword) {
    return NextResponse.json({ error: "Новый пароль должен отличаться от текущего." }, { status: 400 });
  }

  let client;
  let clientReleased = false;
  try {
    client = await db.connect();
    await client.query("BEGIN");
    const account = await client.query(
      "SELECT password_hash FROM users WHERE id = $1 FOR UPDATE",
      [user.id]
    );
    if (!account.rows[0] || !(await verifyPassword(currentPassword, account.rows[0].password_hash))) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Текущий пароль указан неверно." }, { status: 403 });
    }

    const passwordHash = await hashPassword(newPassword);
    const currentSessionHash = await getCurrentSessionTokenHash();
    if (!currentSessionHash) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Сессия истекла. Войдите снова." }, { status: 401 });
    }

    await client.query("UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2", [passwordHash, user.id]);
    await client.query(
      "DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2",
      [user.id, currentSessionHash]
    );
    await client.query("COMMIT");
    return NextResponse.json({ success: true, message: "Пароль изменён. Остальные сессии завершены." }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    if (client) {
      await rollbackAndReleaseClient(client);
      clientReleased = true;
    }
    console.error("Password change request could not be completed.");
    return NextResponse.json({ error: "Не удалось изменить пароль." }, { status: 500 });
  } finally {
    if (client && !clientReleased) client.release();
  }
}
