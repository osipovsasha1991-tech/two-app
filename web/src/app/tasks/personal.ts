import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { coworkers, type Notice } from "./board";
import { settings, changeSettings, type Settings } from "./delivery";
import { recipients, subscribe } from "./subscriptions";

const site = "https://only-two.ru/tasks";
const webhook = site + "/api/telegram";
function json(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}
async function telegram(s: Settings, method: string, body: object = {}) {
  const response = await fetch(
    "https://api.telegram.org/bot" + s.bot + "/" + method,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    },
  );
  const result = await response.json();
  if (result?.ok === false) throw new TelegramRejected();
  if (!response.ok || !result?.ok) throw Error("Telegram request failed");
  return result.result;
}
class TelegramRejected extends Error {}

// Only possession of the complete, still unused invitation set authorizes
// delivery. Neither the destination nor the message template is supplied by the caller.
export async function forwardInvites(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  if (
    !/^Bearer [\w-]{43}\.[\w-]{43}\.[\w-]{43}$/.test(auth) ||
    process.env.APP_URL?.replace(/\/$/, "") !== "https://only-two.ru" ||
    ["staging", "local-integration", "test"].includes(
      process.env.TWO_DEPLOYMENT_ENV ?? "",
    )
  )
    return json({}, 403);
  const codes = auth.slice(7).split(".");
  const digests = codes.map((c) =>
    createHash("sha256").update(c).digest("hex"),
  );
  const s = await settings();
  const valid = (cfg: Settings) =>
    cfg.personal &&
    Date.parse(cfg.personal.expires) > Date.now() &&
    cfg.bot === s.bot &&
    cfg.chat === s.chat &&
    /^[1-9]\d{0,15}$/.test(String(cfg.chat)) &&
    cfg.personal.people.length === codes.length &&
    cfg.personal.people.every(
      (p, i) => !p.chat && p.name === coworkers[i] && p.digest === digests[i],
    );
  if (!valid(s)) return json({}, 403);
  const [owner, bot] = await Promise.all([
    telegram(s, "getChat", { chat_id: s.chat }),
    telegram(s, "getMe"),
  ]);
  if (
    owner.type !== "private" ||
    String(owner.id) !== String(s.chat) ||
    bot.username !== "TaskTrackerReportsBot"
  )
    return json({}, 409);
  for (const [i, name] of coworkers.entries()) {
    const claimed = await changeSettings((current) => {
      if (!valid(current)) return false;
      const person = current.personal!.people[i];
      if (
        person.inviteDelivery === "sent" ||
        person.inviteDelivery === "pending"
      )
        return false;
      person.inviteDelivery = "pending";
      return true;
    });
    if (!claimed) continue;
    let state: "sent" | "rejected" | "pending" = "pending";
    try {
      const text =
        "Личные уведомления о задачах — " +
        name +
        "\n\nОткройте ссылку и нажмите «Запустить». Бот будет сообщать о назначении и изменениях ваших задач и подзадач.\n\nhttps://t.me/" +
        bot.username +
        "?start=" +
        codes[i] +
        "\n\nСсылка одноразовая. Не передавайте её другим людям.";
      const msg = await telegram(s, "sendMessage", {
        chat_id: s.chat,
        text,
        disable_web_page_preview: true,
        protect_content: false,
      });
      if (
        msg?.message_id &&
        msg.chat?.type === "private" &&
        String(msg.chat.id) === String(s.chat)
      )
        state = "sent";
    } catch (error) {
      if (error instanceof TelegramRejected) state = "rejected";
    }
    await changeSettings((current) => {
      const p = current.personal?.people[i];
      if (p?.digest === digests[i] && p.inviteDelivery === "pending")
        p.inviteDelivery = state;
    });
    if (i < coworkers.length - 1)
      await new Promise((resolve) => setTimeout(resolve, 1300));
  }
  const after = await settings();
  return json({
    results: after.personal?.people.map((p) => ({
      name: p.name,
      state: p.inviteDelivery,
    })),
  });
}

async function send(s: Settings, chat: string, text: string) {
  await telegram(s, "sendMessage", {
    chat_id: chat,
    text,
    disable_web_page_preview: true,
  });
}

export async function notify(event: { message: string; personal: Notice[] }) {
  if (!event.message) return;
  const s = await settings();
  if (!s.bot) return;
  const jobs = Array.from(recipients(s, event), ([chat, text]) =>
    send(s, chat, text.slice(0, 3900) + "\n\n" + site),
  );
  const results = await Promise.allSettled(jobs);
  if (results.some((r) => r.status === "rejected"))
    console.warn("[tracker] Telegram notification delivery failed");
}

// Behind the existing private report credentials. Only hashes cross the provisioning API.
export async function manage(req: Request, s: Settings) {
  const [me, info, owner] = await Promise.all([
    telegram(s, "getMe"),
    telegram(s, "getWebhookInfo"),
    telegram(s, "getChat", { chat_id: s.chat }),
  ]);
  if (owner?.type !== "private" || String(owner.id) !== String(s.chat))
    return json({ error: "check owner" }, 409);
  if (info.url && info.url !== webhook)
    return json({ error: "another webhook is configured" }, 409);
  let current = s;
  let hook = info.url === webhook;
  if (req.method === "POST") {
    if (
      process.env.APP_URL?.replace(/\/$/, "") !== "https://only-two.ru" ||
      ["staging", "local-integration", "test"].includes(
        process.env.TWO_DEPLOYMENT_ENV ?? "",
      )
    )
      return json({ error: "production only" }, 403);
    const { bot, digests } = await req.json();
    if (
      me.username !== bot ||
      !Array.isArray(digests) ||
      digests.length !== coworkers.length ||
      new Set(digests).size !== coworkers.length ||
      !digests.every((d) => typeof d === "string" && /^[0-9a-f]{64}$/.test(d))
    )
      return json({ error: "check bot or digests" }, 422);
    if (hook && !s.personal) return json({ error: "unexpected webhook" }, 409);
    current = await changeSettings((config) => {
      if (config.bot !== s.bot || config.chat !== s.chat)
        throw Error("settings changed");
      if (!config.personal) {
        config.personal = {
          webhookKey: randomBytes(32).toString("base64url"),
          expires: new Date(Date.now() + 14 * 86400000).toISOString(),
          people: coworkers.map((name, i) => ({ name, digest: digests[i] })),
        };
      }
      return config;
    });
    const data = current.personal!;
    if (!data.people.every((p, i) => p.chat || p.digest === digests[i]))
      return json({ error: "already provisioned" }, 409);
    if (!hook) {
      await telegram(current, "setWebhook", {
        url: webhook,
        secret_token: data.webhookKey,
        allowed_updates: ["message"],
        max_connections: 1,
      });
      hook = (await telegram(current, "getWebhookInfo")).url === webhook;
    }
  }
  const personal = current.personal;
  return json({
    ok: !!personal && hook,
    bot: me.username,
    owner: true,
    hook,
    subscriptions: personal?.people.map((p) => ({
      name: p.name,
      state: p.chat
        ? p.paused
          ? "paused"
          : "linked"
        : Date.parse(personal.expires) > Date.now()
          ? "invited"
          : "expired",
    })),
    expires: personal?.expires,
  });
}

export async function receive(req: Request) {
  const auth = req.headers.get("x-telegram-bot-api-secret-token");
  if (!auth || !/^[\w-]{43}$/.test(auth)) return json({}, 403);
  const s = await settings();
  const key = s.personal?.webhookKey;
  if (!key || !timingSafeEqual(Buffer.from(key), Buffer.from(auth)))
    return json({}, 403);
  const { message: m, update_id: id } = await req.json();
  if (
    m?.chat?.type !== "private" ||
    !Number.isSafeInteger(m.chat.id) ||
    m.chat.id <= 0 ||
    m.from?.id !== m.chat.id ||
    m.from?.is_bot ||
    !Number.isSafeInteger(id) ||
    typeof m.text !== "string" ||
    !/^\/(?:start(?: [a-zA-Z0-9_-]{1,64})?|stop)$/.test(m.text)
  )
    return json({ ok: true });
  const chat = String(m.chat.id);
  const reply = await changeSettings((config) => {
    if (config.personal?.webhookKey !== key) return;
    return subscribe(config, chat, m.text, id);
  });
  if (reply)
    await send(s, chat, reply).catch(() =>
      console.warn("[tracker] Telegram confirmation failed"),
    );
  return json({ ok: true });
}
