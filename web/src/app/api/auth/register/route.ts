import { betaMailbox, betaRequest, betaSmtp, reserveBetaEmail, hasBetaSeat } from "@/lib/staging-beta-core.mjs";
import { linkDigest } from "@/lib/staging-beta";
import { sendBetaAccountEmail } from "@/lib/staging-beta-mail";

import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashPassword, createToken } from "@/lib/auth";
import { sendEmail } from "@/lib/mailer";
import { createRegistrationAcknowledgement, logRegistrationFailure, logVerificationEmailFailure, rollbackAndReleaseClient } from "@/lib/api-safety-core.mjs";
import { consumeRateLimit, consumeRequestRateLimit, getApplicationOrigin, isSameOriginRequest, isValidEmail, isValidPassword, jsonTooManyRequests, normalizeEmail, safeInternalPath } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { isStagingRecipientAllowed, parseStagingEmailAllowlist } from "@/lib/staging-config-core.mjs";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  let client;
  let clientReleased = false;
  let transactionOpen = false;
  let rollbackFailed = false;
  let registrationStage = "request_input";

  try {
    const body = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Проверьте введённые данные." }, { status: 400 });

    const beta = betaRequest(process.env, request.headers);
    const email = normalizeEmail(typeof body.email === "string" ? body.email : "");

    const password =
      typeof body.password === "string" ? body.password : "";

    const displayName =
      typeof body.displayName === "string"
        ? body.displayName.trim()
        : "";
    const next = safeInternalPath(new URL(request.url).searchParams.get("next"), "/setup");

    if (!isValidEmail(email)) {
      return NextResponse.json(
        { error: "Укажите корректный email" },
        { status: 400 }
      );
    }

    registrationStage = "rate_limit";
    if (!(await consumeRequestRateLimit(request, "register", { globalLimit: 1000, ipLimit: 30, identity: email, identityLimit: 5, windowSeconds: 3600 }))) return jsonTooManyRequests();
    if (!beta && process.env.TWO_DEPLOYMENT_ENV === "staging" &&
        !isStagingRecipientAllowed(email, parseStagingEmailAllowlist(process.env.STAGING_SMTP_ALLOWED_RECIPIENTS))) {
      return createRegistrationAcknowledgement();
    }

    if (!isValidPassword(password)) {
      return NextResponse.json(
        { error: "Пароль должен содержать от 6 до 72 символов и не более 72 байт UTF-8" },
        { status: 400 }
      );
    }

    if (displayName.length > 60) {
      return NextResponse.json(
        { error: "Имя слишком длинное" },
        { status: 400 }
      );
    }

    if (beta) {
      if (!betaMailbox(email)) return NextResponse.json({ error: "Укажите адрес действующей почты." }, { status: 400 });
      if (!betaSmtp(process.env)) return NextResponse.json({ error: "Регистрация пока недоступна." }, { status: 503 });
      if (!await reserveBetaEmail(consumeRateLimit, email)) return jsonTooManyRequests();
    }
    registrationStage = "password_hash";
    const passwordHash = await hashPassword(password);
    const token = createToken();
    const tokenHash = linkDigest(beta, "verify", token);

    registrationStage = "database_connect";
    client = await db.connect();
    registrationStage = "transaction_begin_context";
    // The seat count must see the latest commit after waiting on the advisory lock.
    if (beta) await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    else await client.query("BEGIN");
    transactionOpen = true;

    if (beta && !await hasBetaSeat(client, process.env)) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return NextResponse.json({ error: "Все места в тестировании заняты." }, { status: 409 });
    }
    registrationStage = "insert_user";
    const userResult = await client.query(
      `INSERT INTO users (email, password_hash)
       VALUES ($1, $2)
       RETURNING id`,
      [email, passwordHash]
    );

    const userId = userResult.rows[0].id;

    registrationStage = "set_signup_context";
    await client.query("SELECT set_config('app.signup_user_id', $1, true)", [userId]);

    registrationStage = "insert_profile";
    await client.query(
      `INSERT INTO profiles (user_id, display_name)
       VALUES ($1, $2)`,
      [userId, displayName || null]
    );

    registrationStage = "insert_verification_token";
    await client.query(
      `INSERT INTO email_verification_tokens
       (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '24 hours')`,
      [userId, tokenHash]
    );

    registrationStage = "transaction_commit";
    await client.query("COMMIT");
    transactionOpen = false;

    registrationStage = "verification_url";
    const verificationUrl = new URL("/auth/verify-email", getApplicationOrigin());
    verificationUrl.searchParams.set("token", token);
    verificationUrl.searchParams.set("next", next);

    try {
      if (beta) await sendBetaAccountEmail(email, "verify", token);
      else await sendEmail({
        to: email,
        subject: "Подтвердите регистрацию в TWO",
        html: `
          <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#26382f">
            <h1>Добро пожаловать в TWO</h1>
            <p>Подтвердите свой адрес электронной почты, чтобы активировать аккаунт.</p>
            <p>
              <a href="${verificationUrl}"
                 style="display:inline-block;padding:14px 24px;background:#244b3b;color:white;text-decoration:none;border-radius:8px">
                Подтвердить email
              </a>
            </p>
            <p>Ссылка действует 24 часа.</p>
            <p>Если вы не регистрировались в TWO, просто проигнорируйте это письмо.</p>
          </div>
        `,
      });
    } catch (emailError) {
      logVerificationEmailFailure(emailError);
      return createRegistrationAcknowledgement();
    }

    return createRegistrationAcknowledgement();
  } catch (error: unknown) {
    if (client && transactionOpen) {
      rollbackFailed = await rollbackAndReleaseClient(client);
      clientReleased = true;
    } else if (client) {
      client.release();
      clientReleased = true;
    }

    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      return createRegistrationAcknowledgement();
    }

    logRegistrationFailure(error, registrationStage, rollbackFailed);

    return NextResponse.json(
      { error: "Не удалось создать аккаунт" },
      { status: 500 }
    );
  } finally {
    if (client && !clientReleased) client.release();
  }
}
