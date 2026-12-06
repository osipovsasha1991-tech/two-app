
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
      `SELECT id
       FROM users
       WHERE LOWER(email) = $1
       LIMIT 1`,
      [email]
    );

    const user = userResult.rows[0];

    // Не раскрываем, существует ли аккаунт с таким адресом.
    if (!user) {
      return NextResponse.json({
        success: true,
        message: "Если аккаунт существует, письмо будет отправлено.",
      });
    }

    const token = createToken();
    const tokenHash = hashToken(token);

    await db.query(
      `DELETE FROM password_reset_tokens
       WHERE user_id = $1`,
      [user.id]
    );

    await db.query(
      `INSERT INTO password_reset_tokens
       (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
      [user.id, tokenHash]
    );

    const resetUrl =
      `${process.env.APP_URL}/auth/reset-password?token=${token}`;

    await sendEmail({
      to: email,
      subject: "Восстановление пароля TWO",
      html: `
        <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#26382f">
          <h1>Восстановление пароля</h1>
          <p>Мы получили запрос на изменение пароля вашего аккаунта TWO.</p>
          <p>
            <a href="${resetUrl}"
               style="display:inline-block;padding:14px 24px;background:#244b3b;color:white;text-decoration:none;border-radius:8px">
              Создать новый пароль
            </a>
          </p>
          <p>Ссылка действует 30 минут и может быть использована только один раз.</p>
          <p>Если вы не запрашивали восстановление, проигнорируйте это письмо.</p>
        </div>
      `,
    });

    return NextResponse.json({
      success: true,
      message: "Если аккаунт существует, письмо будет отправлено.",
    });
  } catch (error) {
    console.error("Forgot password error:", error);

    return NextResponse.json(
      { error: "Не удалось обработать запрос. Попробуйте позже." },
      { status: 500 }
    );
  }
}
