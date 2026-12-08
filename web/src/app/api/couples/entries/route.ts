import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

const ENTRY_KINDS = new Set(["plan", "memory", "collection", "note", "goal", "habit"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function getMembership() {
  const user = await getCurrentUser();
  if (!user) return { response: NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401 }) };

  const result = await db.query(
    "SELECT couple_id FROM couple_members WHERE user_id = $1 LIMIT 1",
    [user.id]
  );
  if (!result.rows[0]) return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403 }) };

  return { user, coupleId: result.rows[0].couple_id as string };
}

async function beginMembershipTransaction(userId: string) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const membership = await client.query("SELECT couple_id FROM couple_members WHERE user_id = $1 LIMIT 1", [userId]);
    const coupleId = membership.rows[0]?.couple_id as string | undefined;
    if (!coupleId) {
      await client.query("ROLLBACK");
      client.release();
      return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403 }) };
    }
    await client.query("SELECT id FROM couples WHERE id = $1 FOR UPDATE", [coupleId]);
    const stillMember = await client.query("SELECT 1 FROM couple_members WHERE user_id = $1 AND couple_id = $2 FOR UPDATE", [userId, coupleId]);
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

async function allowRequest(userId: string, operation: "read" | "write") {
  const globalLimit = operation === "read" ? 10000 : 3000;
  const userLimit = operation === "read" ? 600 : 120;
  if (!(await consumeRateLimit(`couple-entries:${operation}:global`, globalLimit, 3600))) return false;
  return consumeRateLimit(`couple-entries:${operation}:user:${userId}`, userLimit, 3600);
}

function parseEntry(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const input = body as Record<string, unknown>;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  if (!title || title.length > 160 || description.length > 10000) return null;

  let url: string | null = null;
  if (input.url !== undefined && input.url !== null && input.url !== "") {
    if (typeof input.url !== "string" || input.url.length > 2048) return null;
    try {
      const parsed = new URL(input.url);
      if (!(parsed.protocol === "https:" || parsed.protocol === "http:") || parsed.username || parsed.password) return null;
      url = parsed.toString();
    } catch { return null; }
  }

  let startsAt: Date | null = null;
  if (input.startsAt !== undefined && input.startsAt !== null && input.startsAt !== "") {
    if (typeof input.startsAt !== "string") return null;
    startsAt = new Date(input.startsAt);
    if (!Number.isFinite(startsAt.getTime())) return null;
  }
  if (input.completed !== undefined && typeof input.completed !== "boolean") return null;

  return { title, description, url, startsAt, completed: input.completed === true };
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const body = await readBoundedJson(request, 64 * 1024);
  return body && typeof body === "object" ? body as Record<string, unknown> : null;
}

export async function GET(request: Request) {
  try {
    const membership = await getMembership();
    if ("response" in membership) return membership.response;
    const kind = new URL(request.url).searchParams.get("kind") ?? "";
    if (!ENTRY_KINDS.has(kind)) return NextResponse.json({ error: "Неизвестный раздел." }, { status: 400 });
    if (!(await allowRequest(membership.user.id, "read"))) return jsonTooManyRequests();

    const result = await db.query(
      `SELECT id, kind, title, body AS description, url, starts_at AS "startsAt",
              completed_at AS "completedAt", created_at AS "createdAt", updated_at AS "updatedAt"
       FROM couple_entries
       WHERE couple_id = $1 AND kind = $2
       ORDER BY CASE WHEN $2 = 'plan' THEN starts_at END ASC NULLS LAST, created_at DESC
       LIMIT 200`,
      [membership.coupleId, kind]
    );
    return NextResponse.json({ entries: result.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Couple entries could not be loaded.");
    return NextResponse.json({ error: "Не удалось загрузить записи." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const membership = await getMembership();
    if ("response" in membership) return membership.response;
    if (!(await allowRequest(membership.user.id, "write"))) return jsonTooManyRequests();

    const input = await readJsonObject(request);
    if (!input) return NextResponse.json({ error: "Проверьте введённые данные." }, { status: 400 });
    const kind = input.kind;
    const entry = parseEntry(input);
    if (typeof kind !== "string" || !ENTRY_KINDS.has(kind) || !entry) {
      return NextResponse.json({ error: "Проверьте название и описание." }, { status: 400 });
    }
    const completedAt = entry.completed ? new Date() : null;
    const transaction = await beginMembershipTransaction(membership.user.id);
    if ("response" in transaction) return transaction.response;
    let destroy = false;
    try {
    const result = await transaction.client.query(
      `INSERT INTO couple_entries (couple_id, kind, title, body, url, starts_at, completed_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, kind, title, body AS description, url, starts_at AS "startsAt",
                 completed_at AS "completedAt", created_at AS "createdAt", updated_at AS "updatedAt"`,
      [transaction.coupleId, kind, entry.title, entry.description, entry.url, entry.startsAt, completedAt, membership.user.id]
    );
    await transaction.client.query("COMMIT");
    return NextResponse.json({ entry: result.rows[0] }, { status: 201, headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
      throw error;
    } finally { transaction.client.release(destroy); }
  } catch {
    console.error("Couple entry could not be created.");
    return NextResponse.json({ error: "Не удалось сохранить запись." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const membership = await getMembership();
    if ("response" in membership) return membership.response;
    if (!(await allowRequest(membership.user.id, "write"))) return jsonTooManyRequests();
    const input = await readJsonObject(request);
    if (!input) return NextResponse.json({ error: "Проверьте введённые данные." }, { status: 400 });
    const id = typeof input.id === "string" ? input.id : "";
    const entry = parseEntry(input);
    if (!UUID_PATTERN.test(id) || !entry || typeof input.kind !== "string" || !ENTRY_KINDS.has(input.kind)) {
      return NextResponse.json({ error: "Проверьте данные записи." }, { status: 400 });
    }
    const transaction = await beginMembershipTransaction(membership.user.id);
    if ("response" in transaction) return transaction.response;
    let destroy = false;
    try {
    const result = await transaction.client.query(
      `UPDATE couple_entries
       SET title = $3, body = $4, url = $5, starts_at = $6,
           completed_at = CASE WHEN $7 THEN COALESCE(completed_at, NOW()) ELSE NULL END,
           updated_at = NOW()
       WHERE id = $1 AND couple_id = $2 AND kind = $8
       RETURNING id, kind, title, body AS description, url, starts_at AS "startsAt",
                 completed_at AS "completedAt", created_at AS "createdAt", updated_at AS "updatedAt"`,
      [id, transaction.coupleId, entry.title, entry.description, entry.url, entry.startsAt, entry.completed, input.kind]
    );
    if (!result.rows[0]) {
      await transaction.client.query("ROLLBACK");
      return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
    }
    await transaction.client.query("COMMIT");
    return NextResponse.json({ entry: result.rows[0] }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
      throw error;
    } finally { transaction.client.release(destroy); }
  } catch {
    console.error("Couple entry could not be updated.");
    return NextResponse.json({ error: "Не удалось обновить запись." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  try {
    const membership = await getMembership();
    if ("response" in membership) return membership.response;
    if (!(await allowRequest(membership.user.id, "write"))) return jsonTooManyRequests();
    const params = new URL(request.url).searchParams;
    const id = params.get("id") ?? "";
    const kind = params.get("kind") ?? "";
    if (!UUID_PATTERN.test(id) || !ENTRY_KINDS.has(kind)) return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
    const transaction = await beginMembershipTransaction(membership.user.id);
    if ("response" in transaction) return transaction.response;
    let destroy = false;
    try {
    const result = await transaction.client.query(
      "DELETE FROM couple_entries WHERE id = $1 AND couple_id = $2 AND kind = $3 RETURNING id",
      [id, transaction.coupleId, kind]
    );
    if (!result.rows.length) {
      await transaction.client.query("ROLLBACK");
      return NextResponse.json({ error: "Запись не найдена." }, { status: 404 });
    }
    await transaction.client.query("COMMIT");
    return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      try { await transaction.client.query("ROLLBACK"); } catch { destroy = true; throw error; }
      throw error;
    } finally { transaction.client.release(destroy); }
  } catch {
    console.error("Couple entry could not be deleted.");
    return NextResponse.json({ error: "Не удалось удалить запись." }, { status: 500 });
  }
}
