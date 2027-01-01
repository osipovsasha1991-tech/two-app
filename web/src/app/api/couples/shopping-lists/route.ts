import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { parseChange } from "@/lib/shopping-sync";
import { deleteShoppingList, shoppingSnapshot, syncShopping } from "@/lib/shopping-server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

async function getMembership() {
  const user = await getCurrentUser();
  if (!user) return { response: NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 }) };
  const result = await db.query("SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1", [user.id]);
  if (!result.rows[0]) return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403 }) };
  return { user, coupleId: String(result.rows[0].couple_id) };
}

async function beginMembershipTransaction(userId: string) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
    const membership = await client.query("SELECT couple_id, role FROM couple_members WHERE user_id=$1 LIMIT 1", [userId]);
    const coupleId = membership.rows[0]?.couple_id as string | undefined;
    if (!coupleId) {
      await client.query("ROLLBACK");
      client.release();
      return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403 }) };
    }
    await client.query("SELECT id FROM couples WHERE id=$1 FOR UPDATE", [coupleId]);
    // Same transaction lock as join/leave. RLS permits membership row locks only for owners.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))", [coupleId]);
    const stillMember = await client.query(
      membership.rows[0].role === "owner"
        ? "SELECT 1 FROM couple_members WHERE user_id=$1 AND couple_id=$2 FOR UPDATE"
        : "SELECT 1 FROM couple_members WHERE user_id=$1 AND couple_id=$2 AND role='member'",
      [userId, coupleId]
    );
    if (!stillMember.rowCount) {
      await client.query("ROLLBACK");
      client.release();
      return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403 }) };
    }
    return { client, coupleId };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { client.release(true); throw error; }
    client.release();
    throw error;
  }
}

async function readInput(request: Request) {
  const body = await readBoundedJson(request, 4096);
  return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
}

async function allow(userId: string, operation: "read" | "write") {
  const globalLimit = operation === "read" ? 10000 : 3000;
  const userLimit = operation === "read" ? 600 : 120;
  if (!(await consumeRateLimit(`shopping-lists:${operation}:global`, globalLimit, 3600))) return false;
  return consumeRateLimit(`shopping-lists:${operation}:user:${userId}`, userLimit, 3600);
}

export async function GET(request: Request) {
  try {
    const membership = await getMembership();
    if ("response" in membership) return membership.response;
    if (!(await allow(membership.user.id, "read"))) return jsonTooManyRequests();
    if (request.headers.has("X-Two-Shopping"))
      return await shoppingSnapshot(request, membership.user.id, membership.coupleId);
    const result = await db.query(
      `SELECT list.id, list.name, list.created_at AS "createdAt", list.updated_at AS "updatedAt",
              COUNT(entry.id)::integer AS "itemCount",
              COUNT(entry.id) FILTER (WHERE entry.completed_at IS NOT NULL OR entry.details->>'purchased'='true')::integer AS "purchasedCount"
       FROM couple_shopping_lists list
       LEFT JOIN couple_entries entry ON entry.couple_id=list.couple_id AND entry.shopping_list_id=list.id
         AND entry.kind='collection' AND entry.collection_category='shopping'
       WHERE list.couple_id=$1
       GROUP BY list.id
       ORDER BY lower(list.name), list.created_at`,
      [membership.coupleId]
    );
    return NextResponse.json({ lists: result.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Shopping lists could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить списки покупок." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const membership = await getMembership();
    if ("response" in membership) return membership.response;
    if (!(await allow(membership.user.id, "write"))) return jsonTooManyRequests();
    if (request.headers.has("X-Two-Shopping")) {
      const body = await readBoundedJson(request, 32 * 1024);
      let change;
      try { change = parseChange(body ?? {}); }
      catch { return NextResponse.json({error:"Проверьте изменения покупок."}, {status:400}); }
      const transaction = await beginMembershipTransaction(membership.user.id);
      if ("response" in transaction) return transaction.response;
      const {client, coupleId} = transaction;
      let destroy = false;
      try {
        const scope = membership.user.id + ":" + coupleId;
        if (scope !== request.headers.get("X-Two-Shopping")) {
          await client.query("ROLLBACK");
          return NextResponse.json({error:"Пространство изменилось."}, {status:403});
        }
        const result = await syncShopping(client, membership.user.id, coupleId, change);
        await client.query("COMMIT");
        return NextResponse.json({...result, scope}, {
          status:result.error ? 409 : 200, headers:{"Cache-Control":"private, no-store"}
        });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
        if ((error as {code?:string})?.code === "23505")
          return NextResponse.json({error:"Запись уже существует."}, {status:409});
        throw error;
      } finally { client.release(destroy); }
    }
    const input = await readInput(request);
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 100) return NextResponse.json({ error: "Название списка должно содержать от 1 до 100 символов." }, { status: 400 });
    const transaction = await beginMembershipTransaction(membership.user.id);
    if ("response" in transaction) return transaction.response;
    let destroy = false;
    try {
      const duplicate = await transaction.client.query("SELECT id FROM couple_shopping_lists WHERE couple_id=$1 AND lower(name)=lower($2) LIMIT 1", [transaction.coupleId, name]);
      if (duplicate.rowCount) {
        await transaction.client.query("ROLLBACK");
        return NextResponse.json({ error: "Список с таким названием уже есть." }, { status: 409 });
      }
      const result = await transaction.client.query(
        `INSERT INTO couple_shopping_lists (couple_id,name,created_by) VALUES ($1,$2,$3)
         RETURNING id,name,created_at AS "createdAt",updated_at AS "updatedAt"`,
        [transaction.coupleId, name, membership.user.id]
      );
      await transaction.client.query("COMMIT");
      return NextResponse.json({ list: { ...result.rows[0], itemCount: 0, purchasedCount: 0 } }, { status: 201, headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
      if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") return NextResponse.json({ error: "Список с таким названием уже есть." }, { status: 409 });
      throw error;
    } finally { transaction.client.release(destroy); }
  } catch {
    console.error("Shopping list could not be created.");
    return NextResponse.json({ error: "Не удалось создать список покупок." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const membership = await getMembership();
    if ("response" in membership) return membership.response;
    if (!(await allow(membership.user.id, "write"))) return jsonTooManyRequests();
    const input = await readInput(request);
    const id = typeof input?.id === "string" ? input.id : "";
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    if (!UUID.test(id) || !name || name.length > 100) return NextResponse.json({ error: "Проверьте название списка." }, { status: 400 });
    const transaction = await beginMembershipTransaction(membership.user.id);
    if ("response" in transaction) return transaction.response;
    let destroy = false;
    try {
      const duplicate = await transaction.client.query("SELECT id FROM couple_shopping_lists WHERE couple_id=$1 AND lower(name)=lower($2) AND id<>$3 LIMIT 1", [transaction.coupleId, name, id]);
      if (duplicate.rowCount) {
        await transaction.client.query("ROLLBACK");
        return NextResponse.json({ error: "Список с таким названием уже есть." }, { status: 409 });
      }
      const result = await transaction.client.query(
        `UPDATE couple_shopping_lists SET name=$3,updated_at=NOW() WHERE couple_id=$1 AND id=$2
         RETURNING id,name,created_at AS "createdAt",updated_at AS "updatedAt"`,
        [transaction.coupleId, id, name]
      );
      if (!result.rowCount) {
        await transaction.client.query("ROLLBACK");
        return NextResponse.json({ error: "Список не найден." }, { status: 404 });
      }
      await transaction.client.query("COMMIT");
      return NextResponse.json({ list: result.rows[0] }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
      if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") return NextResponse.json({ error: "Список с таким названием уже есть." }, { status: 409 });
      throw error;
    } finally { transaction.client.release(destroy); }
  } catch {
    console.error("Shopping list could not be renamed.");
    return NextResponse.json({ error: "Не удалось изменить список покупок." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const membership = await getMembership();
    if ("response" in membership) return membership.response;
    if (!(await allow(membership.user.id, "write"))) return jsonTooManyRequests();
    const id = new URL(request.url).searchParams.get("id") ?? "";
    if (!UUID.test(id)) return NextResponse.json({ error: "Список не найден." }, { status: 404 });
    const transaction = await beginMembershipTransaction(membership.user.id);
    if ("response" in transaction) return transaction.response;
    let destroy = false;
    try {
      const list = await transaction.client.query("SELECT id FROM couple_shopping_lists WHERE couple_id=$1 AND id=$2 FOR UPDATE", [transaction.coupleId, id]);
      if (!list.rowCount) {
        await transaction.client.query("ROLLBACK");
        return NextResponse.json({ error: "Список не найден." }, { status: 404 });
      }
      const count = await transaction.client.query("SELECT COUNT(*)::integer AS count FROM couple_entries WHERE couple_id=$1 AND shopping_list_id=$2 AND kind='collection' AND collection_category='shopping'", [transaction.coupleId, id]);
      const deleteItems = new URL(request.url).searchParams.get("deleteItems") === "1";
      if (!deleteItems && Number(count.rows[0]?.count) > 0) {
        await transaction.client.query("ROLLBACK");
        return NextResponse.json({ error: "Сначала переместите или удалите товары из списка." }, { status: 409 });
      }
      await deleteShoppingList(transaction.client,transaction.coupleId,id,deleteItems);
      await transaction.client.query("COMMIT");
      return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
      throw error;
    } finally { transaction.client.release(destroy); }
  } catch {
    console.error("Shopping list could not be deleted.");
    return NextResponse.json({ error: "Не удалось удалить список покупок." }, { status: 500 });
  }
}
