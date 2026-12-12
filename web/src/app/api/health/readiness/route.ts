import { db } from "@/lib/db";
import type { QueryConfig } from "pg";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const headers = {
  "Cache-Control": "no-store, private",
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
};

/** Readiness tests only PostgreSQL, the critical request dependency. */
export async function GET() {
  try {
    const probe = { text: "SELECT 1", query_timeout: 3500 } as unknown as QueryConfig;
    await db.query(probe);
    return new Response(null, { status: 204, headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
