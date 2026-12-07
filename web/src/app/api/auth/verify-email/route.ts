
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashToken } from "@/lib/auth";

export async function GET(request: Request) {
  const appUrl = process.env.APP_URL;

  if (!appUrl) {
    console.error("APP_URL is not configured");

    return NextResponse.json(
      { error: "Настройки приложения не заданы" },
      { status: 500 }
    );
  }

  const url = new URL(request.url);
  const token = url.searchParams.get("token");

  if (!token || token.length > 200) {
    return NextResponse.redirect(
      new URL("/auth?verification=invalid", appUrl)
    );
  }

  const tokenHash = hashToken(token);
  const client = await db.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      `SELECT user_id
       FROM email_verification_tokens
       WHERE token_hash = $1 AND expires_at > NOW()
       FOR UPDATE`,
      [tokenHash]
    );

    if (result.rows.length === 0) {
      await client.query("ROLLBACK");

      return NextResponse.redirect(
        new URL("/auth?verification=expired", appUrl)
      );
    }

    const userId = result.rows[0].user_id;

    await client.query(
      `UPDATE users
       SET email_verified_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [userId]
    );

    await client.query(
      `DELETE FROM email_verification_tokens
       WHERE user_id = $1`,
      [userId]
    );

    await client.query("COMMIT");

    return NextResponse.redirect(
      new URL("/auth?verified=1", appUrl)
    );
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});

    console.error("Email verification error:", error);

    return NextResponse.redirect(
      new URL("/auth?verification=error", appUrl)
    );
  } finally {
    client.release();
  }
}
