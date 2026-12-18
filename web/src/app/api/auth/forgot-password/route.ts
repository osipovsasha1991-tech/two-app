import { betaMailbox, betaRequest, betaSmtp, reserveBetaEmail, admittedBetaUser } from "@/lib/staging-beta-core.mjs";
import { linkDigest } from "@/lib/staging-beta";
import { sendBetaAccountEmail } from "@/lib/staging-beta-mail";

import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { createToken } from "@/lib/auth";
import { sendEmail } from "@/lib/mailer";
import { rollbackAndReleaseClient } from "@/lib/api-safety-core.mjs";
import { consumeRateLimit, consumeRequestRateLimit, getApplicationOrigin, isSameOriginRequest, isValidEmail, jsonTooManyRequests, normalizeEmail } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

function neutralResponse() {
  return NextResponse.json(
    { success: true, message: "Если аккаунт существует, письмо будет отправлено." },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const body = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object") return neutralResponse();

    const beta = betaRequest(process.env, request.headers);
    const email = normalizeEmail(typeof body.email === "string" ? body.email : "");
    if (!(await consumeRequestRateLimit(request, "forgot", { globalLimit: 1000, ipLimit: 30, identity: email, identityLimit: 3, windowSeconds: 3600 }))) return jsonTooManyRequests();

    if (!isValidEmail(email)) {
      return NextResponse.json(
        { error: "Укажите корректный email" },
        { status: 400 }
      );
    }

    if (beta) {
      if (!betaMailbox(email)) return neutralResponse();
      if (!betaSmtp(process.env)) return NextResponse.json({ error: "Почта временно недоступна." }, { status: 503 });
      if (!await reserveBetaEmail(consumeRateLimit, email)) return jsonTooManyRequests();
    }
    const userResult = await db.query(
      `SELECT id, created_at, email_verified_at
       FROM users
       WHERE LOWER(email) = $1
       LIMIT 1`,
      [email]
    );

    const user = userResult.rows[0];
    if (beta && (!admittedBetaUser(process.env, email, user?.created_at) || !user?.email_verified_at)) return neutralResponse();

    // Не раскрываем, существует ли аккаунт с таким адресом.
    if (!user) {
      return neutralResponse();
    }

    const token = createToken();
    const tokenHash = linkDigest(beta, "reset", token);

    const client = await db.connect();
    let clientReleased = false;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [user.id]);
      await client.query(
      `DELETE FROM password_reset_tokens
       WHERE user_id = $1`,
      [user.id]
      );

      await client.query(
      `INSERT INTO password_reset_tokens
       (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
      [user.id, tokenHash]
      );
      await client.query("COMMIT");
    } catch (error) {
      await rollbackAndReleaseClient(client);
      clientReleased = true;
      throw error;
    } finally { if (!clientReleased) client.release(); }

    const resetUrl = new URL("/auth/reset-password", getApplicationOrigin());
    resetUrl.searchParams.set("token", token);

    if (beta) await sendBetaAccountEmail(email, "reset", token);
    else await sendEmail({
      to: email,
      subject: "Восстановление пароля TWO",
      html: `
        <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#26382f">
          <h1>Восстановление пароля</h1>
          <p>Мы получили запрос на изменение пароля вашего аккаунта TWO.</p>
          <p>
            <a href="${resetUrl.toString()}"
               style="display:inline-block;padding:14px 24px;background:#244b3b;color:white;text-decoration:none;border-radius:8px">
              Создать новый пароль
            </a>
          </p>
          <p>Ссылка действует 30 минут и может быть использована только один раз.</p>
          <p>Если вы не запрашивали восстановление, проигнорируйте это письмо.</p>
        </div>
      `,
    });

    return neutralResponse();
  } catch {
    // Keep DB/SMTP failures indistinguishable from an unknown address.
    console.error("Forgot password request could not be completed.");
    return neutralResponse();
  }
}
