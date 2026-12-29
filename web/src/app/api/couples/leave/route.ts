import { NextResponse } from "next/server";
import {resetOfflineSelection} from "@/lib/offline-selection";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { planCoupleDeparture, rollbackAndReleaseClient } from "@/lib/api-safety-core.mjs";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { enqueueObjectDeletions, processObjectDeletionQueue } from "@/lib/storage-cleanup";
import { readBoundedJson } from "@/lib/request-input.mjs";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 });
  if (!(await consumeRateLimit(`couple-leave:user:${user.id}`, 3, 3600))) return jsonTooManyRequests();

  const blocking = new URL(request.url).pathname.replace(/\/$/,"") === "/api/safety/block";
  let blockTarget = "";
  let confirmSoloDeletion = false;
  try {
    const body: unknown = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Проверьте подтверждение выхода." }, { status: 400 });
    const input = body as Record<string, unknown>;
    if (blocking) {
      if (input.confirm !== true || typeof input.partnerId !== "string" || !input.partnerId || input.partnerId === user.id) {
        return NextResponse.json({ error:"Подтвердите блокировку партнёра." },{status:400});
      }
      blockTarget = input.partnerId;
    } else if (input.partnerId !== undefined) {
      return NextResponse.json({ error:"Проверьте действие." },{status:400});
    }
    const value = input.confirmSoloSpaceDeletion;
    if (value !== undefined && typeof value !== "boolean") return NextResponse.json({ error: "Проверьте подтверждение выхода." }, { status: 400 });
    confirmSoloDeletion = value === true;
  } catch {
    return NextResponse.json({ error: "Подтвердите выход из пространства." }, { status: 400 });
  }

  let client;
  let clientReleased = false;
  try {
    client = await db.connect();
    await client.query("BEGIN");
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [user.id]);

    const membership = await client.query(
      "SELECT couple_id FROM couple_members WHERE user_id = $1",
      [user.id]
    );
    if (!membership.rows[0]) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Вы уже не состоите в пространстве." }, { status: 409 });
    }
    const coupleId = membership.rows[0].couple_id;

    // Lock the parent first, then all memberships in a stable order. Never hold one
    // member row while waiting for the couple lock; concurrent exits could deadlock.
    await client.query("SELECT id FROM couples WHERE id = $1 FOR UPDATE", [coupleId]);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))", [coupleId]);
    const locked = await client.query(
      "SELECT user_id, role FROM couple_members WHERE couple_id = $1 ORDER BY user_id FOR UPDATE",
      [coupleId]
    );
    // FOR UPDATE is owner-only under RLS. A departing partner can read the
    // membership under the same transaction lock used by join and chat sends.
    const memberResult = locked.rowCount ? locked : await client.query(
      "SELECT user_id, role FROM couple_members WHERE couple_id = $1 ORDER BY user_id",
      [coupleId]
    );
    if (blocking) {
      if (memberResult.rows.length !== 2 || !memberResult.rows.some(row => row.user_id === blockTarget)) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error:"Состав пары изменился. Обновите страницу." },{status:409});
      }
      await client.query("INSERT INTO partner_blocks(blocker,blocked) VALUES ($1,$2) ON CONFLICT DO NOTHING",[user.id,blockTarget]);
    }
    const departure = planCoupleDeparture(memberResult.rows, user.id, confirmSoloDeletion);

    if (departure.kind === "confirm-solo-deletion") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Это единственный участник. Повторите запрос после явного подтверждения удаления пространства и всех его записей." }, { status: 409 });
    }
    if (departure.kind === "invalid-membership") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Состав пространства некорректен. Обратитесь в поддержку." }, { status: 409 });
    }
    if (departure.kind === "not-a-member") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Вы уже не состоите в пространстве." }, { status: 409 });
    }

    await client.query("DELETE FROM couple_invites WHERE couple_id = $1", [coupleId]);
    if (departure.kind === "delete-solo-space") {
      const photoKeys = await client.query("SELECT object_key,thumbnail_key FROM couple_photos WHERE couple_id = $1", [coupleId]);
      await enqueueObjectDeletions(client, photoKeys.rows.flatMap((row) => [row.object_key, row.thumbnail_key].filter((key): key is string => typeof key === "string")));
      await client.query("DELETE FROM couples WHERE id = $1", [coupleId]);
      await client.query("COMMIT");
      await resetOfflineSelection();
      await processObjectDeletionQueue(10).catch(() => undefined);
      return NextResponse.json({ success: true, spaceDeleted: true, message: "Пространство и его записи удалены." }, { headers: { "Cache-Control": "no-store" } });
    }

    if (departure.newOwnerId) {
      await client.query(
        "UPDATE couple_members SET role = 'owner' WHERE couple_id = $1 AND user_id = $2",
        [coupleId, departure.newOwnerId]
      );
    }
    const removed = await client.query("DELETE FROM couple_members WHERE couple_id = $1 AND user_id = $2", [coupleId, user.id]);
    if (removed.rowCount !== 1) throw new Error("Member changed");
    await client.query("COMMIT");
    await resetOfflineSelection();
    return NextResponse.json({ success: true, spaceDeleted: false, ownershipTransferred: Boolean(departure.newOwnerId), message: "Вы вышли из пространства. Оно и общие записи остались второму участнику." }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    if (client) {
      await rollbackAndReleaseClient(client);
      clientReleased = true;
    }
    console.error("Leaving couple space failed.");
    return NextResponse.json({ error: "Не удалось выйти из пространства." }, { status: 500 });
  } finally {
    if (client && !clientReleased) client.release();
  }
}
