/**
 * Серверный модуль. senderId берётся из сессии, snapshot — из БД.
 * Контракт атомарной записи и требования к выборке см. в .d.mts.
 */
const isId = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9:_.@+-]{0,159}$/.test(value);
const isMs = value => Number.isSafeInteger(value) && value >= 0;
const requestKeys = ["senderId", "eventId", "occurrenceId", "requestId"];

// Единая проверка перед записью и непосредственно перед каждой попыткой доставки.
function resolveAudience(reference, snapshot) {
  const { coupleId, event, members } = snapshot ?? {};
  if (
    !isId(coupleId) || !Array.isArray(members) || members.length !== 2 ||
    !Array.from(members).every(member => isId(member?.userId) && isId(member?.membershipId) && Array.isArray(member.deviceIds)) ||
    members[0].userId === members[1].userId || members[0].membershipId === members[1].membershipId ||
    event?.coupleId !== coupleId || event.id !== reference.eventId ||
    event.occurrenceId !== reference.occurrenceId ||
    !["event", "birthday"].includes(event.kind) || event.saved !== true ||
    event.visibility !== "shared" || event.visibleToBoth !== true || event.surprise !== false
  ) return null;

  const sender = members.find(member => member.userId === reference.senderId);
  const partner = members.find(member => member.userId !== reference.senderId);
  if (!sender || partner?.pushEnabled !== true) return null;

  // Регистрации, одновременно связанные с отправителем, исключаем.
  const own = new Set(sender.deviceIds);
  const deviceIds = [...new Set(partner.deviceIds.filter(id => isId(id) && !own.has(id)))];
  if (!deviceIds.length) return null;
  const job = {
    coupleId, eventId: event.id, occurrenceId: event.occurrenceId,
    senderId: sender.userId, senderMembershipId: sender.membershipId,
    recipientId: partner.userId, recipientMembershipId: partner.membershipId,
  };
  return { job, deviceIds, event, showDetails: partner.showDetails === true };
}

export async function queuePartnerReminder(request, transact, cooldownMs = 300_000) {
  if (
    !requestKeys.every(key => isId(request?.[key])) ||
    Object.keys(request).some(key => !requestKeys.includes(key))
  ) return { status: "invalid" };
  if (!isMs(cooldownMs) || cooldownMs === 0) throw new RangeError("Invalid reminder cooldown");
  const input = Object.freeze({ ...request });
  return transact(input, async tx => {
    const target = resolveAudience(input, tx.snapshot);
    if (!target) return { status: "unavailable" };
    const { requestSeen, nowMs, lastQueuedMs } = tx;
    if (requestSeen === "conflict") return { status: "conflict" };
    if (requestSeen === true) return { status: "duplicate" };
    if (requestSeen !== false || !isMs(nowMs) || !(lastQueuedMs === null || isMs(lastQueuedMs))) {
      throw new TypeError("Invalid reminder transaction state");
    }
    if (lastQueuedMs !== null && nowMs - lastQueuedMs < cooldownMs) {
      return { status: "cooldown", retryAfterMs: cooldownMs - Math.max(0, nowMs - lastQueuedMs) };
    }
    await tx.enqueue(target.job);
    return { status: "queued" };
  });
}

// Входная дата уже в зоне получателя. Для событий на весь день сохраняется
// исходная календарная дата. UTC здесь нужен только для стабильного форматирования.
const ruDate = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
});

function pushText(event, showDetails) {
  const neutral = { title: "TWO", body: "У вас новое напоминание." };
  if (!showDetails || typeof event.title !== "string" || typeof event.date !== "string") return neutral;
  const title = event.title.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069\s]+/gu, " ").trim();
  const date = new Date(event.date + "T00:00:00Z");
  if (
    !title || !Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1 ||
    date.toISOString().slice(0, 10) !== event.date ||
    !(event.time === null || (typeof event.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(event.time)))
  ) return neutral;
  const chars = Array.from(title);
  const label = chars.length > 96 ? chars.slice(0, 95).join("") + "…" : title;
  const when = event.time === null ? ", весь день" : " в " + event.time;
  return { title: "TWO · Напоминание о событии", body: label + " · " + ruDate.format(date) + when };
}

// linkFor формирует только прямой маршрут к событию, без внешнего URL от клиента.
function localPath(value) {
  if (
    typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") ||
    /[\\\p{Cc}]|%(?:25|2f|5c|0a|0d)/iu.test(value)
  ) return null;
  const origin = "https://two.invalid";
  if (!URL.canParse(value, origin)) return null;
  const url = new URL(value, origin);
  if (url.origin !== origin || url.pathname.startsWith("//")) return null;
  return url.pathname + url.search + url.hash;
}

export function preparePartnerPush(job, snapshot, linkFor) {
  if (!isId(job?.eventId) || !isId(job.occurrenceId)) return null;
  const target = resolveAudience(job, snapshot);
  if (!target || Object.entries(target.job).some(([key, value]) => job[key] !== value)) return null;
  const url = localPath(linkFor({ eventId: job.eventId, occurrenceId: job.occurrenceId }));
  if (!url) return null;
  return { deviceIds: target.deviceIds, payload: { ...pushText(target.event, target.showDetails), url } };
}
