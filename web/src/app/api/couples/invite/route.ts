
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { createToken, hashToken } from "@/lib/auth";

export async function POST() {
  const user = await getCurrentUser();

  if (!user) {
    return NextResponse.json(
      { error: "Сначала войдите в аккаунт." },
      { status: 401 }
    );
  }

  const client = await db.connect();

  try {
    await client.query("BEGIN");

    const membership = await client.query(
      `SELECT couple_id, role
       FROM couple_members
       WHERE user_id = $1
       LIMIT 1`,
      [user.id]
    );

    if (membership.rows.length === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Сначала создайте общее пространство TWO." },
        { status: 404 }
      );
    }

    const { couple_id: coupleId, role } = membership.rows[0];

    if (role !== "owner") {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Создать приглашение может только владелец пространства." },
        { status: 403 }
      );
    }

    // Блокируем пространство на время проверки и создания приглашения.
    await client.query(
      "SELECT id FROM couples WHERE id = $1 FOR UPDATE",
      [coupleId]
    );

    const members = await client.query(
      `SELECT user_id
       FROM couple_members
       WHERE couple_id = $1`,
      [coupleId]
    );

    if (members.rows.length >= 2) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "В пространстве уже два участника." },
        { status: 409 }
      );
    }

    const code = createToken().slice(0, 12).toUpperCase();
    const codeHash = hashToken(code);

    await client.query(
      "DELETE FROM couple_invites WHERE couple_id = $1",
      [coupleId]
    );

    await client.query(
      `INSERT INTO couple_invites
         (couple_id, code_hash, created_by, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '7 days')`,
      [coupleId, codeHash, user.id]
    );

    await client.query("COMMIT");

    return NextResponse.json({
      success: true,
      code,
      expiresInDays: 7,
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Create couple invite error:", error);

    return NextResponse.json(
      { error: "Не удалось создать приглашение." },
      { status: 500 }
    );
  } finally {
    client.release();
  }
}
