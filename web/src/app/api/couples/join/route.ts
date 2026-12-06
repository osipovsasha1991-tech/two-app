
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { hashToken } from "@/lib/auth";

export async function POST(request: Request) {
  const user = await getCurrentUser();

  if (!user) {
    return NextResponse.json(
      { error: "Сначала войдите в аккаунт." },
      { status: 401 }
    );
  }

  let code = "";

  try {
    const body = await request.json();
    code =
      typeof body.code === "string"
        ? body.code.trim().toUpperCase()
        : "";
  } catch {
    return NextResponse.json(
      { error: "Введите код приглашения." },
      { status: 400 }
    );
  }

  if (!/^[A-F0-9]{12}$/.test(code)) {
    return NextResponse.json(
      { error: "Неверный формат кода приглашения." },
      { status: 400 }
    );
  }

  const client = await db.connect();

  try {
    await client.query("BEGIN");

    // Сначала находим пространство по коду.
    const initialInvite = await client.query(
      `SELECT couple_id
       FROM couple_invites
       WHERE code_hash = $1
         AND expires_at > NOW()
         AND redeemed_at IS NULL
       LIMIT 1`,
      [hashToken(code)]
    );

    if (initialInvite.rows.length === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Код приглашения недействителен или устарел." },
        { status: 404 }
      );
    }

    const coupleId = initialInvite.rows[0].couple_id;

    // Блокировка пространства не позволяет двум запросам
    // одновременно добавить третьего участника.
    await client.query(
      "SELECT id FROM couples WHERE id = $1 FOR UPDATE",
      [coupleId]
    );

    // Блокируем аккаунт и проверяем, не состоит ли пользователь
    // уже в другом пространстве.
    await client.query(
      "SELECT id FROM users WHERE id = $1 FOR UPDATE",
      [user.id]
    );

    const existingMembership = await client.query(
      "SELECT couple_id FROM couple_members WHERE user_id = $1",
      [user.id]
    );

    if (existingMembership.rows.length > 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Вы уже состоите в общем пространстве TWO." },
        { status: 409 }
      );
    }

    // Повторно проверяем приглашение после блокировки пространства.
    const invite = await client.query(
      `SELECT id
       FROM couple_invites
       WHERE code_hash = $1
         AND couple_id = $2
         AND expires_at > NOW()
         AND redeemed_at IS NULL
       FOR UPDATE`,
      [hashToken(code), coupleId]
    );

    if (invite.rows.length === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Приглашение уже использовано или недействительно." },
        { status: 404 }
      );
    }

    const members = await client.query(
      "SELECT user_id FROM couple_members WHERE couple_id = $1",
      [coupleId]
    );

    if (members.rows.length >= 2) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "В этом пространстве уже два участника." },
        { status: 409 }
      );
    }

    await client.query(
      `INSERT INTO couple_members (couple_id, user_id, role)
       VALUES ($1, $2, 'member')`,
      [coupleId, user.id]
    );

    await client.query(
      `UPDATE couple_invites
       SET redeemed_by = $1,
           redeemed_at = NOW()
       WHERE id = $2`,
      [user.id, invite.rows[0].id]
    );

    await client.query("COMMIT");

    return NextResponse.json({
      success: true,
      message: "Вы присоединились к общему пространству TWO.",
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Join couple error:", error);

    return NextResponse.json(
      { error: "Не удалось присоединиться к пространству." },
      { status: 500 }
    );
  } finally {
    client.release();
  }
}
