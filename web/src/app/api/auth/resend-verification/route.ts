import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { createToken, hashToken } from "@/lib/auth";
import { sendEmail } from "@/lib/mailer";

export async function POST(request: Request) {
  try {
    const body = await request.json();

    const email =
      typeof body.email === "string"
        ? body.email.trim().toLowerCase()
        : "";

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { error: "Укажите корректный email" },
        { status: 400 }
      );
    }

    const userResult = await db.query(
      `SELECT id, email_verified_at
       FROM users
       WHERE LOWER(email) = $1
       LIMIT 1`,
      [email]
    );

    const user = userResult.rows[0];

    // Не раскрываем, существует ли аккаунт с таким адресом.
    if (!user || user.email_verified_at) {
      return NextResponse.json({
        success: true,
        message: "Если аккаунт ожидает подтверждения, письмо будет отправлено.",
      });
    }

    const token = createToken();
    const tokenHash = hashToken(token);

    await db.query(
      `DELETE FROM email_verification_tokens
       WHERE user_id = $1`,
      [user.id]
    );

    await db.query(
      `INSERT INTO email_verification_tokens
       (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '24 hours')`,
      [user.id, tokenHash]
    );

    const verificationUrl =
      `${process.env.APP_URL}/api/auth/verify-email?token=${token}`;

    await sendEmail({
      to: email,
      subject: "Подтвердите регистрацию в TWO",
      html: `
        <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#26382f">
          <h1>Подтверждение email</h1>
          <p>Нажмите кнопку ниже, чтобы подтвердить адрес электронной почты.</p>
          <p>
            <a href="${verificationUrl}"
               style="display:inline-block;padding:14px 24px;background:#244b3b;color:white;text-decoration:none;border-radius:8px">
              Подтвердить email
            </a>
          </p>
          <p>Ссылка действует 24 часа.</p>
        </div>
      `,
    });

    return NextResponse.json({
      success: true,
      message: "Если аккаунт ожидает подтверждения, письмо будет отправлено.",
    });
  } catch (error) {
    console.error("Resend verification error:", error);

    return NextResponse.json(
      { error: "Не удалось отправить письмо. Попробуйте позже." },
      { status: 500 }
    );
  }
}