import { db } from "@/lib/db";
import { createSession } from "@/lib/session";
import { hashPassword, verifyPassword } from "@/lib/auth";
import { getApplicationOrigin, consumeRequestRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { verifyGuest, attachGuest } from "@/lib/testflight-guest.mjs";

export const runtime = "nodejs";

function reply(status: number) {
  return Response.json({ success: status === 200 }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  // A fixed end prevents subsequent deploys from extending the approved trial.
  const cutoff = Date.parse("2027-03-18T21:51:00Z");
  const until = Math.min(cutoff, Date.parse(process.env.TWO_TESTFLIGHT_GUEST_UNTIL ?? "2027-03-18T21:51:00Z"));
  if (process.env.NODE_ENV !== "production" || getApplicationOrigin() !== "https://only-two.ru") return reply(404);
  if (!Number.isFinite(until) || Date.now() >= until) return reply(404);
  if (!isSameOriginRequest(request) || request.headers.has("cookie")) return reply(403);
  try {
    if (!await consumeRequestRateLimit(request, "tf-guest", {
      globalLimit: 240, ipLimit: 60, windowSeconds: 900,
    })) return jsonTooManyRequests();
    const body = await readBoundedJson(request, 32 * 1024);
    const guest = await verifyGuest(body).catch(() => null);
    if (!guest) return reply(403);
    const client = await db.connect();
    let user;
    try {
      user = await attachGuest(client, guest, hashPassword, verifyPassword);
    } finally {
      client.release();
    }
    if (!user) return reply(403);
    await createSession(user, until);
    return reply(200);
  } catch {
    return reply(503);
  }
}
