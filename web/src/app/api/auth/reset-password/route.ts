import { betaRequest } from "@/lib/staging-beta-core.mjs";
import { linkDigest } from "@/lib/staging-beta";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashPassword, hashToken } from "@/lib/auth";
import { rollbackAndReleaseClient } from "@/lib/api-safety-core.mjs";
import { consumeRateLimit, isSameOriginRequest, isValidPassword, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

export async function POST(request: Request) {
  const beta = betaRequest(process.env, request.headers);
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  let client;
  let clientReleased = false;

  try {
    const body = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Проверьте ссылку и новый пароль." }, { status: 400 });

    const token =
      typeof body.token === "string" ? body.token : "";

    const password =
      typeof body.password === "string" ? body.password : "";

    if (!token || token.length > 200 || (beta && !/^[a-f0-9]{64}$/u.test(token))) {
      return NextResponse.json(
        { error: "Недействительная ссылка восстановления" },
        { status: 400 }
      );
    }
    if (!(await consumeRateLimit("password-reset:global", 1000, 3600)) || !(await consumeRateLimit(`password-reset:${hashToken(token)}`, 5, 3600))) return jsonTooManyRequests();

    if (!isValidPassword(password)) {
      return NextResponse.json(
        { error: "Пароль должен содержать от 6 до 72 символов и не более 72 байт UTF-8" },
        { status: 400 }
      );
    }

    const passwordHash = await hashPassword(password);
    const tokenHash = linkDigest(beta, "reset", token);

    client = await db.connect();
    await client.query("BEGIN");

    const result = await client.query(
      `SELECT user_id
       FROM password_reset_tokens
       WHERE token_hash = $1
         AND expires_at > NOW()
         AND used_at IS NULL
       FOR UPDATE`,
      [tokenHash]
    );

    if (result.rows.length === 0) {
      await client.query("ROLLBACK");

      return NextResponse.json(
        { error: "Ссылка недействительна или срок её действия истёк" },
        { status: 400 }
      );
    }

    const userId = result.rows[0].user_id;

    await client.query(
      `UPDATE users
       SET password_hash = $1,
           updated_at = NOW()
       WHERE id = $2`,
      [passwordHash, userId]
    );

    await client.query(
      `UPDATE password_reset_tokens
       SET used_at = NOW()
       WHERE token_hash = $1`,
      [tokenHash]
    );

    // Завершаем все активные сессии после смены пароля.
    await client.query(
      "DELETE FROM sessions WHERE user_id = $1",
      [userId]
    );
    await client.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [userId]);

    await client.query("COMMIT");

    return NextResponse.json({
      success: true,
      message: "Пароль успешно изменён. Войдите с новым паролем.",
    });
  } catch {
    if (client) {
      await rollbackAndReleaseClient(client);
      clientReleased = true;
    }
    console.error("Password reset request failed.");

    return NextResponse.json(
      { error: "Не удалось изменить пароль" },
      { status: 500 }
    );
  } finally {
    if (client && !clientReleased) client.release();
  }
}
