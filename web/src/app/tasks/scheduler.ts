import { db } from "@/lib/db";
import { prepareMail, settings, seal, type Settings } from "./delivery";
import { report } from "./reports";
import type { Task } from "./board";

const headers = { "Cache-Control": "no-store" };
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers });
type Lane = "morning-mail" | "morning-telegram" | "evening-telegram";
const local = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Moscow",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
export function plan(now: Date) {
  const [day, hm] = local.format(now).split(" ");
  const [h, m] = hm.split(":").map(Number);
  const minute = h * 60 + m,
    weekday = new Date(day).getUTCDay();
  const evening = weekday === 5 ? 14 * 60 + 45 : 16 * 60;
  const lanes: Lane[] = [];
  if (weekday >= 1 && weekday <= 5) {
    if (minute >= 570 && minute < 660)
      lanes.push("morning-mail", "morning-telegram");
    if (minute >= evening && minute < evening + 90)
      lanes.push("evening-telegram");
  }
  return { day, lanes, minute, weekday };
}

async function setup() {
  await db.query(`CREATE TABLE IF NOT EXISTS public.team_tracker_clock(
 id integer PRIMARY KEY CHECK(id=1), heartbeat timestamptz NOT NULL,
 calendar jsonb NOT NULL DEFAULT '{}', fetched_at timestamptz)`);
  await db.query(`CREATE TABLE IF NOT EXISTS public.team_tracker_runs(
 day date NOT NULL,lane text NOT NULL,state text NOT NULL,attempt integer NOT NULL,
 touched timestamptz NOT NULL DEFAULT now(),retry_at timestamptz, history jsonb NOT NULL DEFAULT '[]',
 PRIMARY KEY(day,lane))`);
}

const api = (token: string, name: string, data: object) =>
  fetch("https://api.telegram.org/bot" + token + "/" + name, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
  });

// Called only after report authentication. Never return credentials, chat IDs or report contents.
export async function control(req: Request, s: Settings) {
  if (req.method === "POST") {
    if (s.groupChat) return json({ error: "already configured" }, 409);
    const { chat, botId } = await req.json();
    if (
      typeof chat !== "string" ||
      !/^-[0-9]{1,18}$/.test(chat) ||
      !s.bot ||
      s.bot.split(":")[0] !== botId
    )
      return json({ error: "check bot identity or group format" }, 422);
    const meta = await (await api(s.bot, "getChat", { chat_id: chat })).json();
    if (
      !meta.ok ||
      !["group", "supergroup"].includes(meta.result.type) ||
      String(meta.result.id) !== chat
    )
      return json({ error: "group not verified" }, 422);
    const old = await db.query(
      "SELECT sealed FROM public.team_tracker_settings WHERE id=1",
    );
    const current = await settings();
    if (current.groupChat || s.bot !== current.bot)
      return json({ error: "settings changed" }, 409);
    const saved = await db.query(
      "UPDATE public.team_tracker_settings SET sealed=$1 WHERE id=1 AND sealed=$2",
      [seal({ ...current, groupChat: chat }), old.rows[0].sealed],
    );
    return json(
      { groupVerified: saved.rowCount === 1 },
      saved.rowCount === 1 ? 200 : 409,
    );
  }
  const clock = await db.query(
    "SELECT heartbeat,now()-heartbeat < interval '2 minutes' AS alive, calendar->>to_char(now() AT TIME ZONE 'Europe/Moscow','YYYY-MM-DD') as calendar FROM public.team_tracker_clock WHERE id=1",
  );
  const log = await db.query(
    "SELECT day::text,lane,state,attempt,touched,history FROM public.team_tracker_runs ORDER BY touched DESC LIMIT 9",
  );
  return json({
    configured: !!s.groupChat,
    clock: clock.rows[0] ?? null,
    runs: log.rows,
  });
}

async function calendar(day: string) {
  const end = new Date(Date.parse(day) + 13 * 86400000)
    .toISOString()
    .slice(0, 10);
  const r = await fetch(
    "https://isdayoff.ru/api/getdata?cc=ru&date1=" +
      day.replaceAll("-", "") +
      "&date2=" +
      end.replaceAll("-", ""),
    { signal: AbortSignal.timeout(7000), cache: "no-store" },
  );
  const codes = (await r.text()).trim();
  if (!r.ok || !/^([012]){14}$/.test(codes))
    throw Error("Calendar unavailable");
  const values = Object.fromEntries(
    [...codes].map((c, i) => [
      new Date(Date.parse(day) + i * 86400000).toISOString().slice(0, 10),
      c,
    ]),
  );
  await db.query(
    "UPDATE public.team_tracker_clock SET calendar=$1::jsonb,fetched_at=now() WHERE id=1",
    [JSON.stringify(values)],
  );
  return codes[0];
}

async function run(day: string, lane: Lane, code: string | undefined) {
  // Atomic per-channel lease. Only preparation is reclaimable after a crash.
  const claim = await db.query(
    `INSERT INTO public.team_tracker_runs AS r(day,lane,state,attempt)
 VALUES($1,$2,'preparing',1)
 ON CONFLICT(day,lane) DO UPDATE SET state='preparing',attempt=r.attempt+1,touched=now()
 WHERE (r.state='retry' AND r.retry_at<=now()) OR
 (r.state='preparing' AND r.touched < now()-interval '2 minutes')
 RETURNING attempt`,
    [day, lane],
  );
  if (!claim.rowCount) return;
  const attempt = claim.rows[0].attempt;
  async function finish(state: string, reason: string, delay = 55) {
    if (state === "retry" && attempt >= 8) state = "failed";
    await db.query(
      `UPDATE public.team_tracker_runs SET state=$4,touched=now(),
    retry_at=now()+make_interval(secs=>$6::int),
    history=history||jsonb_build_array(jsonb_build_object('at',now(),'result',$4::text,'reason',$5::text))
    WHERE day=$1 AND lane=$2 AND attempt=$3 AND state IN ('preparing','sending')`,
      [day, lane, attempt, state, reason, delay],
    );
  }
  if (code === "1") return finish("skipped", "holiday");
  if (code !== "0" && code !== "2") return finish("retry", "calendar");
  let sending = false;
  try {
    const s = await settings();
    const tasks: Task[] = (
      await db.query("SELECT data FROM public.team_tracker_board WHERE id=1")
    ).rows[0].data.tasks;
    let send: () => Promise<Response>;
    if (lane === "morning-mail") send = await prepareMail(s, tasks, day);
    else {
      const text = report(
        tasks,
        lane === "morning-telegram" ? "daily" : "end-of-day",
        day,
      );
      if (!text) return finish("skipped", "no unfinished items");
      if (!s.groupChat) return finish("retry", "group not configured");
      send = () =>
        api(s.bot, "sendMessage", {
          chat_id: s.groupChat,
          text,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        });
    }
    const locked = await db.query(
      "UPDATE public.team_tracker_runs SET state='sending',touched=now() WHERE day=$1 AND lane=$2 AND attempt=$3 AND state='preparing'",
      [day, lane, attempt],
    );
    if (!locked.rowCount) return;
    sending = true;
    const response = await send();
    const body = await response.json().catch(() => null);
    if (response.ok && (lane === "morning-mail" ? body?.id : body?.ok === true))
      return finish("sent", "accepted");
    const status = response.status;
    if (
      status === 429 ||
      status === 401 ||
      status === 403 ||
      body?.ok === false
    )
      return finish(
        "retry",
        "rejected " + status,
        Math.max(55, Number(body?.parameters?.retry_after) || 0),
      );
    // Do not blindly retry an ambiguous submission. Neither API guarantees idempotency.
    return finish(
      status >= 400 && status < 500 ? "failed" : "unknown",
      "http " + status,
    );
  } catch {
    return finish(
      sending ? "unknown" : "retry",
      sending ? "submission unconfirmed" : "preparation failed",
    );
  }
}

let ready = false;
export async function tick() {
  if (!ready) {
    await setup();
    ready = true;
  }
  const beat =
    await db.query(`INSERT INTO public.team_tracker_clock(id,heartbeat) VALUES(1,now())
 ON CONFLICT(id) DO UPDATE SET heartbeat=now()
 RETURNING heartbeat,calendar,fetched_at IS NULL OR fetched_at<now()-interval '6 hours' AS stale`);
  const clock = beat.rows[0];
  const { day, lanes } = plan(clock.heartbeat);
  let code = clock.calendar[day];
  if (clock.stale || !code) {
    try {
      code = await calendar(day);
    } catch {
      console.warn("[tracker] calendar refresh unavailable");
    }
  }
  if (!lanes.length) return;
  await Promise.all(lanes.map((lane) => run(day, lane, code)));
}
export function start() {
  const g = globalThis as typeof globalThis & { trackerStarted?: boolean };
  if (g.trackerStarted) return;
  g.trackerStarted = true;
  async function loop() {
    try {
      await tick();
    } catch {
      console.error("[tracker] scheduler tick failed");
    }
    setTimeout(loop, 60000 - (Date.now() % 60000) + 150).unref();
  }
  void loop();
}
