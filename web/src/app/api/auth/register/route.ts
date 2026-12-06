import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashPassword, createToken, hashToken } from "@/lib/auth";
import { sendEmail } from "@/lib/mailer";

export async function POST(request: Request) {
  let client;

  try {
    const body = await request.json();

    const email =
      typeof body.email === "string"
        ? body.email.trim().toLowerCase()
        : "";

    const password =
      typeof body.password === "string" ? body.password : "";

    const displayName =
      typeof body.displayName === "string"
        ? body.displayName.trim()
        : "";

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { error: "Укажите корректный email" },
        { status: 400 }
      );
    }

    if (password.length < 10 || password.length > 72) {
      return NextResponse.json(
        { error: "Пароль должен содержать от 10 до 72 символов" },
        { status: 400 }
      );
    }

    if (displayName.length > 60) {
      return NextResponse.json(
        { error: "Имя слишком длинное" },
        { status: 400 }
      );
    }

    const passwordHash = await hashPassword(password);
    const token = createToken();
    const tokenHash = hashToken(token);

    client = await db.connect();
    await client.query("BEGIN");

    const userResult = await client.query(
      `INSERT INTO users (email, password_hash)
       VALUES ($1, $2)
       RETURNING id`,
      [email, passwordHash]
    );

    const userId = userResult.rows[0].id;

    await client.query(
      `INSERT INTO profiles (user_id, display_name)
       VALUES ($1, $2)`,
      [userId, displayName || null]
    );

    await client.query(
      `INSERT INTO email_verification_tokens
       (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '24 hours')`,
      [userId, tokenHash]
    );

    await client.query("COMMIT");

    const verificationUrl =
      `${process.env.APP_URL}/api/auth/verify-email?token=${token}`;

    try {
      await sendEmail({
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
      console.error("Verification email error:", emailError);

      return NextResponse.json(
        {
          success: true,
          message: "Аккаунт создан, но письмо не отправлено. Попробуйте запросить письмо повторно.",
        },
        { status: 201 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: "Аккаунт создан. Проверьте почту для подтверждения регистрации.",
      },
      { status: 201 }
    );
  } catch (error: unknown) {
    if (client) {
      await client.query("ROLLBACK").catch(() => {});
    }

    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      return NextResponse.json(
        { error: "Этот email уже зарегистрирован" },
        { status: 409 }
      );
    }

    console.error("Registration error:", error);

    return NextResponse.json(
      { error: "Не удалось создать аккаунт" },
      { status: 500 }
    );
  } finally {
    client?.release();
  }
}