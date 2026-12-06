
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";

export async function POST(request: Request) {
  const user = await getCurrentUser();

  if (!user) {
    return NextResponse.json(
      { error: "Сначала войдите в аккаунт." },
      { status: 401 }
    );
  }

  let name = "Наш TWO";

  try {
    const body = await request.json();

    if (typeof body.name === "string") {
      name = body.name.trim() || "Наш TWO";
    }
  } catch {
    // Если тело запроса пустое, используем название по умолчанию.
  }

  if (name.length > 60) {
    return NextResponse.json(
      { error: "Название пространства должно быть не длиннее 60 символов." },
      { status: 400 }
    );
  }

  const client = await db.connect();

  try {
    await client.query("BEGIN");

    // Блокируем пользователя, чтобы параллельные запросы
    // не создали для него несколько пространств.
    await client.query(
      "SELECT id FROM users WHERE id = $1 FOR UPDATE",
      [user.id]
    );

    const existing = await client.query(
      `SELECT couple_id
       FROM couple_members
       WHERE user_id = $1
       LIMIT 1`,
      [user.id]
    );

    if (existing.rows.length > 0) {
      await client.query("ROLLBACK");

      return NextResponse.json(
        { error: "Вы уже состоите в общем пространстве TWO." },
        { status: 409 }
      );
    }

    const coupleResult = await client.query(
      `INSERT INTO couples (name)
       VALUES ($1)
       RETURNING id, name`,
      [name]
    );

    const couple = coupleResult.rows[0];

    await client.query(
      `INSERT INTO couple_members (couple_id, user_id, role)
       VALUES ($1, $2, 'owner')`,
      [couple.id, user.id]
    );

    await client.query("COMMIT");

    return NextResponse.json(
      {
        success: true,
        couple,
      },
      { status: 201 }
    );
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Create couple error:", error);

    return NextResponse.json(
      { error: "Не удалось создать общее пространство." },
      { status: 500 }
    );
  } finally {
    client.release();
  }
}
