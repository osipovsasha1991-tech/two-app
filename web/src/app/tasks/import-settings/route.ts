import { generateKeyPairSync, sign, randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { seal, settings, gmail, type Settings } from "../delivery";

const origin = "https://task-tracker-ir2t.onrender.com";
async function requestKey() {
  await db.query(
    "CREATE TABLE IF NOT EXISTS public.team_tracker_settings (id integer PRIMARY KEY CHECK(id=1),sealed bytea NOT NULL)",
  );
  const { rows } = await db.query(
    "SELECT sealed FROM public.team_tracker_settings WHERE id=1",
  );
  if (!rows.length) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const temporary = {
      privateKey: privateKey
        .export({ format: "pem", type: "pkcs8" })
        .toString(),
      publicKey: publicKey
        .export({ format: "der", type: "spki" })
        .toString("base64"),
    };
    await db.query(
      "INSERT INTO public.team_tracker_settings(id,sealed) VALUES(1,$1) ON CONFLICT DO NOTHING",
      [seal(temporary as unknown as Settings)],
    );
  }
  return (await settings()) as Settings & {
    privateKey?: string;
    publicKey?: string;
  };
}
export async function GET() {
  try {
    const s = await requestKey();
    if (s.publicKey)
      return Response.json(
        { publicKey: s.publicKey },
        { headers: { "Cache-Control": "no-store" } },
      );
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
export async function POST() {
  try {
    const s = await requestKey();
    if (!s.privateKey) return new Response(null, { status: 409 });
    const challenge =
      "only-two.ru/tasks " +
      Math.floor(Date.now() / 1000) +
      " " +
      randomBytes(24).toString("hex");
    const signature = sign(null, Buffer.from(challenge), s.privateKey).toString(
      "base64",
    );
    const res = await fetch(origin + "/transfer-settings", {
      method: "POST",
      body: JSON.stringify({ challenge, signature }),
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok)
      return Response.json({ upstream: res.status }, { status: 502 });
    const data: Settings = await res.json();
    if (
      !data.authHash ||
      !data.refreshToken ||
      !data.recipient ||
      /[\r\n]/.test(data.recipient)
    )
      return new Response(null, { status: 422 });
    await db.query(
      "UPDATE public.team_tracker_settings SET sealed=$1 WHERE id=1",
      [seal(data)],
    );
    return new Response(null, { status: 204 });
  } catch (e) {
    return Response.json({ error: (e as Error).name }, { status: 503 });
  }
}
