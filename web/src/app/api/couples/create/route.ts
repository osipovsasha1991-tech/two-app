
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { createCoupleInvite } from "@/lib/couples";
import { rollbackAndReleaseClient } from "@/lib/api-safety-core.mjs";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  const user = await getCurrentUser();

  if (!user) {
    return NextResponse.json(
      { error: "Сначала войдите в аккаунт." },
      { status: 401 }
    );
  }
  if (!(await consumeRateLimit(`space-create:${user.id}`, 5, 3600))) return jsonTooManyRequests();

  const body = await readBoundedJson(request, 16 * 1024);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Проверьте название пространства." }, { status: 400 });
  let name = "Наш TWO";
  if ("name" in body && typeof body.name === "string") name = body.name.trim() || "Наш TWO";

  if (name.length > 60) {
    return NextResponse.json(
      { error: "Название пространства должно быть не длиннее 60 символов." },
      { status: 400 }
    );
  }

  let client;
  let clientReleased = false;

  try {
    client = await db.connect();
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

    // Keep creation and the first usable invitation in one transaction.
    const invite = await createCoupleInvite(client, couple.id, user.id);

    await client.query("COMMIT");

    return NextResponse.json(
      {
        success: true,
        couple,
        invite,
      },
      { status: 201 }
    );
  } catch {
    if (client) {
      await rollbackAndReleaseClient(client);
      clientReleased = true;
    }
    console.error("Couple space creation failed.");

    return NextResponse.json(
      { error: "Не удалось создать общее пространство." },
      { status: 500 }
    );
  } finally {
    if (client && !clientReleased) client.release();
  }
}
