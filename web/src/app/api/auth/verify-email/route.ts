import { betaRequest } from "@/lib/staging-beta-core.mjs";
import { linkDigest } from "@/lib/staging-beta";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashToken } from "@/lib/auth";
import { createSession } from "@/lib/session";
import { rollbackAndReleaseClient } from "@/lib/api-safety-core.mjs";
import { consumeRateLimit, getApplicationOrigin, isSameOriginRequest, jsonTooManyRequests, safeInternalPath } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

// Email scanners may follow GET links. Keep GET strictly non-mutating.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const destination = new URL("/auth/verify-email", getApplicationOrigin());
  const token = url.searchParams.get("token");
  const next = safeInternalPath(url.searchParams.get("next"), "/setup");
  if (token) destination.searchParams.set("token", token);
  destination.searchParams.set("next", next);
  return NextResponse.redirect(destination, { headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

export async function POST(request: Request) {
  const beta = betaRequest(process.env, request.headers);
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403 });
  let token = "";
  try {
    const body = await readBoundedJson(request, 16 * 1024);
    token = body && typeof body === "object" && "token" in body && typeof body.token === "string" ? body.token : "";
  } catch {
    return NextResponse.json({ error: "Ссылка недействительна или устарела." }, { status: 400 });
  }
  if (!/^[a-f0-9]{64}$/.test(token)) return NextResponse.json({ error: "Ссылка недействительна или устарела." }, { status: 400 });
  if (!(await consumeRateLimit(`verify-token:${hashToken(token)}`, 5, 3600))) return jsonTooManyRequests();

  let client;
  let clientReleased = false;
  let transactionOpen = false;
  try {
    client = await db.connect();
    await client.query("BEGIN");
    transactionOpen = true;
    const found = await client.query(
      `SELECT user_id FROM email_verification_tokens
       WHERE token_hash = $1 AND expires_at > NOW() FOR UPDATE`,
      [linkDigest(beta, "verify", token)]
    );
    if (!found.rows.length) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return NextResponse.json({ error: "Ссылка недействительна, уже использована или устарела." }, { status: 400 });
    }
    const userId = found.rows[0].user_id;
    await client.query("UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()), updated_at = NOW() WHERE id = $1", [userId]);
    await client.query("DELETE FROM email_verification_tokens WHERE user_id = $1", [userId]);
    await client.query("COMMIT");
    transactionOpen = false;
    if (!beta) await createSession(userId);
    return NextResponse.json({ success: true });
  } catch {
    if (client && transactionOpen) {
      await rollbackAndReleaseClient(client);
      clientReleased = true;
    }
    console.error("Email verification request failed.");
    return NextResponse.json({ error: "Не удалось подтвердить email." }, { status: 500 });
  } finally {
    if (client && !clientReleased) client.release();
  }
}
