
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { createCoupleInvite } from "@/lib/couples";
import { rollbackAndReleaseClient } from "@/lib/api-safety-core.mjs";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  const user = await getCurrentUser();

  if (!user) {
    return NextResponse.json(
      { error: "Сначала войдите в аккаунт." },
      { status: 401 }
    );
  }
  if (!(await consumeRateLimit(`invite-create:${user.id}`, 10, 3600))) return jsonTooManyRequests();

  let client;
  let clientReleased = false;

  try {
    client = await db.connect();
    await client.query("BEGIN");

    // Keep ownership/membership stable while creating a replacement invite.
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [user.id]);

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

    const coupleId = membership.rows[0].couple_id;

    await client.query(
      "SELECT id FROM couples WHERE id = $1 FOR UPDATE",
      [coupleId]
    );

    const currentMembership = await client.query(
      "SELECT role FROM couple_members WHERE user_id = $1 AND couple_id = $2 FOR UPDATE",
      [user.id, coupleId]
    );
    if (currentMembership.rows[0]?.role !== "owner") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Создать приглашение может только владелец пространства." }, { status: 403 });
    }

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

    const invite = await createCoupleInvite(client, coupleId, user.id);

    await client.query("COMMIT");

    return NextResponse.json({
      success: true,
      ...invite,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    if (client) {
      await rollbackAndReleaseClient(client);
      clientReleased = true;
    }

    console.error("Couple invite creation failed.");

    return NextResponse.json(
      { error: "Не удалось создать приглашение." },
      { status: 500 }
    );
  } finally {
    if (client && !clientReleased) client.release();
  }
}

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    const result = await db.query(
      `SELECT ci.expires_at AS "expiresAt"
       FROM couple_members cm JOIN couple_invites ci ON ci.couple_id = cm.couple_id
       WHERE cm.user_id = $1 AND cm.role = 'owner' AND ci.redeemed_at IS NULL AND ci.expires_at > NOW()
       ORDER BY ci.created_at DESC LIMIT 1`, [user.id]);
    return NextResponse.json({ active: Boolean(result.rows[0]), expiresAt: result.rows[0]?.expiresAt ?? null }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Couple invite status could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить состояние приглашения." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
  if (!(await consumeRateLimit(`invite-revoke:${user.id}`, 10, 3600))) return jsonTooManyRequests();
  try {
    const client = await db.connect();
    let destroy = false;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [user.id]);
      const membership = await client.query("SELECT couple_id FROM couple_members WHERE user_id = $1", [user.id]);
      if (!membership.rows[0]) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Отозвать приглашение может только владелец пространства." }, { status: 403 });
      }
      const coupleId = membership.rows[0].couple_id;
      await client.query("SELECT id FROM couples WHERE id = $1 FOR UPDATE", [coupleId]);
      const currentMembership = await client.query("SELECT role FROM couple_members WHERE user_id = $1 AND couple_id = $2 FOR UPDATE", [user.id, coupleId]);
      if (currentMembership.rows[0]?.role !== "owner") {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Отозвать приглашение может только владелец пространства." }, { status: 403 });
      }
      await client.query("DELETE FROM couple_invites WHERE couple_id = $1", [coupleId]);
      await client.query("COMMIT");
      return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
    } catch {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
      throw new Error("Invite revocation failed");
    } finally { client.release(destroy); }
  } catch {
    console.error("Couple invite could not be revoked.");
    return NextResponse.json({ error: "Не удалось отозвать приглашение." }, { status: 500 });
  }
}
