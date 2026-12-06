import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashPassword, hashToken } from "@/lib/auth";

export async function POST(request: Request) {
  const client = await db.connect();

  try {
    const body = await request.json();

    const token =
      typeof body.token === "string" ? body.token : "";

    const password =
      typeof body.password === "string" ? body.password : "";

    if (!token || token.length > 200) {
      return NextResponse.json(
        { error: "Недействительная ссылка восстановления" },
        { status: 400 }
      );
    }

    if (password.length < 10 || password.length > 72) {
      return NextResponse.json(
        { error: "Пароль должен содержать от 10 до 72 символов" },
        { status: 400 }
      );
    }

    const passwordHash = await hashPassword(password);
    const tokenHash = hashToken(token);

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

    await client.query("COMMIT");

    return NextResponse.json({
      success: true,
      message: "Пароль успешно изменён. Войдите с новым паролем.",
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Password reset error:", error);

    return NextResponse.json(
      { error: "Не удалось изменить пароль" },
      { status: 500 }
    );
  } finally {
    client.release();
  }
}