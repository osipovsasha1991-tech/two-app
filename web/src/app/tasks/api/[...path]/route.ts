import { delivery, settings } from "../../delivery";
import { db } from "@/lib/db";

import { change, Invalid, type Board } from "../../board";

const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers });
}
type Context = { params: Promise<{ path: string[] }> };
async function handle(req: Request, ctx: Context) {
  const path = (await ctx.params).path.join("/");
  const method = req.method;
  if (
    (method === "GET" &&
      ["report/daily", "report/end-of-day"].includes(path)) ||
    (method === "POST" && ["email/test", "email/daily"].includes(path))
  )
    return delivery(req, path);
  if (path === "next-working-day" && method === "GET") {
    const date = new Date(Date.now() + 10800000);
    date.setUTCDate(date.getUTCDate() + 1);
    const start = date.toISOString().slice(0, 10).replaceAll("-", "");
    const end = new Date(date.getTime() + 13 * 86400000)
      .toISOString()
      .slice(0, 10)
      .replaceAll("-", "");
    try {
      const r = await fetch(
        "https://isdayoff.ru/api/getdata?cc=ru&date1=" +
          start +
          "&date2=" +
          end,
        { signal: AbortSignal.timeout(6000), next: { revalidate: 3600 } },
      );
      const days = (await r.text()).trim();
      const offset = days.search(/[02]/);
      if (r.ok && /^[012]{14}$/.test(days) && offset >= 0) {
        date.setUTCDate(date.getUTCDate() + offset);
        return json({ date: date.toISOString().slice(0, 10) });
      }
    } catch {}
    return json({ error: "��������� ����������" }, 503);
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
  const config = output.message ? await settings().catch(() => null) : null;
  const token = config?.bot;
  const chat = config?.chat;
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
