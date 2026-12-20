import { admittedBetaUser, betaRequest, isReviewer } from "@/lib/staging-beta-core.mjs";

import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { hashToken } from "@/lib/auth";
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

  let code = "";
  let token = "";

  try {
    const body = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Приглашение не указано." }, { status: 400 });

    code =
      typeof body.code === "string"
        ? body.code.trim().toUpperCase()
        : "";

    token =
      typeof body.token === "string"
        ? body.token.trim()
        : "";
  } catch {
    return NextResponse.json(
      { error: "Приглашение не указано." },
      { status: 400 }
    );
  }

  const usingCode = Boolean(code);
  const usingToken = Boolean(token);

  if (usingCode === usingToken) {
    return NextResponse.json(
      { error: "Укажите код или ссылку приглашения." },
      { status: 400 }
    );
  }

  if (usingCode && !/^[A-F0-9]{12}$/.test(code)) {
    return NextResponse.json(
      { error: "Неверный формат кода приглашения." },
      { status: 400 }
    );
  }

  if (usingToken && !/^[a-f0-9]{64}$/.test(token)) {
    return NextResponse.json(
      { error: "Неверный формат ссылки приглашения." },
      { status: 400 }
    );
  }

  const invitationHash = hashToken(usingCode ? code : token);
  if (!(await consumeRateLimit("invite-use:global", 10000, 3600)) || !(await consumeRateLimit(`invite:${invitationHash}`, 10, 3600))) return jsonTooManyRequests();
  const invitationColumn = usingCode
    ? "code_hash"
    : "link_token_hash";

  let client;
  let clientReleased = false;

  try {
    client = await db.connect();
    await client.query("BEGIN");

    await client.query("SELECT set_config('app.invitation_hash', $1, true)", [invitationHash]);

    const initialInvite = await client.query(
      `SELECT couple_id, created_by
       FROM couple_invites
       WHERE ${invitationColumn} = $1
         AND expires_at > NOW()
         AND redeemed_at IS NULL
       LIMIT 1`,
      [invitationHash]
    );

    if (initialInvite.rows.length === 0) {
      await client.query("ROLLBACK");

      return NextResponse.json(
        { error: "Приглашение недействительно, уже использовано или устарело." },
        { status: 404 }
      );
    }

    if (betaRequest(process.env, request.headers)) {
      const owner = (await client.query("SELECT email, created_at FROM users WHERE id = $1", [initialInvite.rows[0].created_by])).rows[0];
      if (!owner || !admittedBetaUser(process.env, owner.email, owner.created_at) ||
          isReviewer(process.env, owner.email) || isReviewer(process.env, user.email)) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Приглашение недоступно." }, { status: 403 });
      }
    }
    const coupleId = initialInvite.rows[0].couple_id;

    await client.query("SELECT set_config('app.couple_id', $1, true)", [coupleId]);

    // Keep lock order consistent with pair creation and departure: user first, then couple.
    await client.query(
      "SELECT id FROM users WHERE id = $1 FOR UPDATE",
      [user.id]
    );
    await client.query(
      "SELECT id FROM couples WHERE id = $1 FOR UPDATE",
      [coupleId]
    );

    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))", [coupleId]);
    const existingMembership = await client.query(
      "SELECT couple_id FROM couple_members WHERE user_id = $1",
      [user.id]
    );

    if (existingMembership.rows.length > 0) {
      await client.query("ROLLBACK");

      return NextResponse.json(
        { error: existingMembership.rows[0].couple_id === coupleId
          ? "Вы уже состоите в этом пространстве TWO."
          : "Вы уже состоите в другом пространстве TWO." },
        { status: 409 }
      );
    }

    const invite = await client.query(
      `SELECT id
       FROM couple_invites
       WHERE ${invitationColumn} = $1
         AND couple_id = $2
         AND expires_at > NOW()
         AND redeemed_at IS NULL
       FOR UPDATE`,
      [invitationHash, coupleId]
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

    if (members.rows.length === 1) {
      const blocked = await client.query(
        "SELECT FROM partner_blocks WHERE (blocker=$1 AND blocked=$2) OR (blocker=$2 AND blocked=$1)",
        [user.id, members.rows[0].user_id]
      );
      if (blocked.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error:"Присоединиться к этому пространству нельзя." },{status:403});
      }
    }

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
  } catch {
    if (client) {
      await rollbackAndReleaseClient(client);
      clientReleased = true;
    }
    console.error("Joining couple space failed.");

    return NextResponse.json(
      { error: "Не удалось присоединиться к пространству." },
      { status: 500 }
    );
  } finally {
    if (client && !clientReleased) client.release();
  }
}
