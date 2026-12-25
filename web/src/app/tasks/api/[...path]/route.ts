import { db } from "@/lib/db";
import { createHash } from "node:crypto";
import { initialize, change, Invalid, type Board } from "../../board";

const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers });
}
type Context = { params: Promise<{ path: string[] }> };
async function handle(req: Request, ctx: Context) {
  const path = (await ctx.params).path.join("/");
  const method = req.method;
  if (path === "next-working-day" && method === "GET") {
    const date = new Date(Date.now() + 10800000);
    try {
      for (let i = 0; i < 14; i++) {
        date.setUTCDate(date.getUTCDate() + 1);
        const iso = date.toISOString().slice(0, 10);
        const res = await fetch(
          "https://isdayoff.ru/api/getdata?cc=ru&date1=" +
            iso.replaceAll("-", ""),
          { signal: AbortSignal.timeout(6000) },
        );
        const status = (await res.text()).trim();
        if (res.ok && ["0", "2"].includes(status)) return json({ date: iso });
        if (status !== "1") break;
      }
    } catch {}
    return json({ error: "Календарь недоступен" }, 503);
  }
  if (method === "POST" && path === "seed") {
    const raw = await req.text();
    if (
      createHash("sha256").update(raw).digest("hex") !==
      "fad028ef0f3bd72ae0d91b5a61c5a789be71eff823670e6e667083d8440f5f8d"
    )
      return json({}, 403);
    try {
      await db.query(
        "CREATE TABLE IF NOT EXISTS public.team_tracker_board (id integer PRIMARY KEY CHECK(id=1), data jsonb NOT NULL)",
      );
      const result = await db.query(
        "INSERT INTO public.team_tracker_board(id,data) VALUES(1,$1::jsonb) ON CONFLICT DO NOTHING",
        [JSON.stringify(initialize(JSON.parse(raw)))],
      );
      return json({ inserted: result.rowCount });
    } catch (e) {
      return json({ code: (e as { code?: string }).code ?? "error" }, 503);
    }
  }
  if (method === "GET" && path === "tasks") {
    const { rows } = await db.query(
      "SELECT data FROM public.team_tracker_board WHERE id=1",
    );
    return rows.length ? json(rows[0].data.tasks) : json({}, 503);
  }
  if (
    !(method === "POST"
      ? /^tasks(?:\/[1-9]\d*\/subtasks)?$/.test(path)
      : ["PATCH", "DELETE"].includes(method) &&
        /^(tasks|subtasks)\/[1-9]\d*$/.test(path))
  )
    return json({}, 404);
  if (req.headers.get("sec-fetch-site") === "cross-site") return json({}, 403);
  const raw = await req.text();
  if (raw.length > 64000) return json({}, 413);
  let body;
  try {
    body = JSON.parse(raw || "{}");
  } catch {
    return json({}, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return json({}, 400);
  const client = await db.connect();
  let output;
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      "SELECT data FROM public.team_tracker_board WHERE id=1 FOR UPDATE",
    );
    const board: Board = rows[0].data;
    output = change(board, method, path, body);
    await client.query(
      "UPDATE public.team_tracker_board SET data=$1::jsonb WHERE id=1",
      [JSON.stringify(board)],
    );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    return e instanceof Invalid
      ? json({ error: "Проверьте поля и номер задачи" }, 400)
      : json({}, 503);
  } finally {
    client.release();
  }
  const token = process.env.TRACKER_TELEGRAM_BOT_TOKEN;
  const chat = process.env.TRACKER_TELEGRAM_PRIVATE_CHAT_ID;
  if (output.message && token && chat) {
    try {
      await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chat,
          text: output.message.slice(0, 3900) + "\n\nhttps://only-two.ru/tasks",
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(7000),
      });
    } catch {
      console.warn("Tracker notification failed");
    }
  }
  return json(output.result);
}
export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
