import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { seal, settings, gmail } from "../delivery";

// Temporary. Only accept the exact package attested by the existing service over TLS.
export async function POST(req: Request) {
  if (
    process.env.APP_URL?.replace(/\/$/, "") !== "https://only-two.ru" ||
    Number(req.headers.get("content-length") || 1e9) > 16384
  )
    return new Response(null, { status: 403 });
  const raw = await req.text();
  if (!raw) return new Response(null, { status: 400 });
  try {
    const proof = await fetch(
      "https://task-tracker-ir2t.onrender.com/migration-proof",
      {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (
      !proof.ok ||
      (await proof.text()) !== createHash("sha256").update(raw).digest("hex")
    )
      return new Response(null, { status: 403 });
    const data = JSON.parse(raw);
    if (
      !data.authHash ||
      !data.refreshToken ||
      !data.recipient ||
      /[\r\n]/.test(data.recipient)
    )
      return new Response(null, { status: 422 });
    await db.query(
      "CREATE TABLE IF NOT EXISTS public.team_tracker_settings (id integer PRIMARY KEY CHECK(id=1),sealed bytea NOT NULL)",
    );
    await db.query(
      "INSERT INTO public.team_tracker_settings(id,sealed) VALUES(1,$1) ON CONFLICT DO NOTHING",
      [seal(data)],
    );
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
export async function GET() {
  try {
    const s = await settings();
    const google = await gmail(s).then(
      () => true,
      () => false,
    );
    const telegram =
      !!s.bot &&
      !!s.chat &&
      (await fetch("https://api.telegram.org/bot" + s.bot + "/getMe", {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(7000),
      }).then(
        (r) => r.ok,
        () => false,
      ));
    return Response.json(
      { configured: true, google, telegram },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json({ configured: false });
  }
}
