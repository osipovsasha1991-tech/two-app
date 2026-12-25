import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { db } from "@/lib/db";
import { report, today } from "./reports";
import type { Task } from "./board";

export type Settings = {
  authSalt: string;
  authHash: string;
  recipient: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  bot: string;
  chat: string;
};
function key() {
  const secret = process.env.TRACKER_SETTINGS_KEY || process.env.DB_PASSWORD;
  if (!secret) throw Error("Tracker settings unavailable");
  return Buffer.from(
    hkdfSync("sha256", secret, "only-two.ru", "tracker-settings-v1", 32),
  );
}
export function seal(settings: Settings) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([
    cipher.update(JSON.stringify(settings), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}
export async function settings(): Promise<Settings> {
  const { rows } = await db.query(
    "SELECT sealed FROM public.team_tracker_settings WHERE id=1",
  );
  const data: Buffer = rows[0].sealed;
  const cipher = createDecipheriv("aes-256-gcm", key(), data.subarray(0, 12));
  cipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString(
      "utf8",
    ),
  );
}
export async function gmail(s: Settings) {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: s.clientId,
      client_secret: s.clientSecret,
      refresh_token: s.refreshToken,
      grant_type: "refresh_token",
    }),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Error("Gmail unavailable");
  const token = await response.json();
  if (
    !token.access_token ||
    !token.scope
      ?.split(" ")
      .includes("https://www.googleapis.com/auth/gmail.send")
  )
    throw Error("Gmail permission missing");
  return token.access_token as string;
}
export async function delivery(req: Request, path: string) {
  const deny = () =>
    new Response("Требуется вход в Task Tracker.", {
      status: 401,
      headers: {
        "WWW-Authenticate": 'Basic realm="Task Tracker"',
        "Cache-Control": "no-store",
      },
    });
  const header = req.headers.get("authorization");
  if (!header?.startsWith("Basic ") || header.length > 4096) return deny();
  try {
    const s = await settings();
    const supplied = Buffer.from(header.slice(6), "base64");
    if (
      !timingSafeEqual(
        scryptSync(supplied, Buffer.from(s.authSalt, "hex"), 32),
        Buffer.from(s.authHash, "hex"),
      )
    )
      return deny();
    const { rows } = await db.query(
      "SELECT data FROM public.team_tracker_board WHERE id=1",
    );
    const tasks: Task[] = rows[0].data.tasks;
    const headers = { "Cache-Control": "no-store" };
    if (path.startsWith("report/"))
      return Response.json(
        {
          text: report(tasks, path === "report/daily" ? "daily" : "end-of-day"),
        },
        { headers },
      );
    const test = path === "email/test";
    const date = today();
    const subject =
      "Task Tracker — " +
      (test ? "тестовый" : "ежедневный") +
      " отчёт за " +
      date.split("-").reverse().join(".");
    const body =
      (test ? "ТЕСТОВОЕ ПИСЬМО\n\n" : "") + report(tasks, "email", date);
    const msg = [
      "To: " + s.recipient,
      "Subject: =?UTF-8?B?" + Buffer.from(subject).toString("base64") + "?=",
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from(body)
        .toString("base64")
        .match(/.{1,76}/g)
        ?.join("\r\n"),
    ].join("\r\n");
    const access = await gmail(s);
    const sent = await fetch(
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
      {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: "Bearer " + access,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ raw: Buffer.from(msg).toString("base64url") }),
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!sent.ok) throw Error("Delivery failed");
    return Response.json({ ok: true, to: s.recipient, date }, { headers });
  } catch {
    return Response.json(
      { error: "Отчёт временно недоступен" },
      { status: 503 },
    );
  }
}
