import { createCipheriv, createDecipheriv, createECDH, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { getVapidHeaders } from "web-push";

export function matchingVapidKeys(env) {
  try {
    const key=createECDH("prime256v1");
    key.setPrivateKey(Buffer.from(env.WEB_PUSH_VAPID_PRIVATE_KEY,"base64url"));
    return key.getPublicKey().equals(Buffer.from(env.WEB_PUSH_VAPID_PUBLIC_KEY,"base64url"));
  } catch {return false;}
}

// Apple limits JWT refreshes. Reuse authorization only for this origin and signing identity.
let appleAuth;
export function providerAuth(endpoint, details, now=Date.now()){
  const origin=new URL(endpoint).origin;
  if(origin!=="https://web.push.apple.com")return {vapidDetails:details};
  const identity=createHash("sha256").update(JSON.stringify(details)).digest("hex");
  if(!appleAuth||appleAuth.identity!==identity||now>=appleAuth.refresh){
    const headers=getVapidHeaders(origin,details.subject,details.publicKey,details.privateKey,"aes128gcm");
    appleAuth={identity,headers,refresh:now+3600000};
  }
  return {headers:{...appleAuth.headers}};
}

export function pushFailure(error){
  if(Number.isInteger(error?.statusCode)&&error.statusCode>=400&&error.statusCode<=599)return "HTTP_"+error.statusCode;
  const code=error?.code??error?.cause?.code;
  if(["ENOTFOUND","EAI_AGAIN"].includes(code))return "DNS";
  if(["ETIMEDOUT","ESOCKETTIMEDOUT"].includes(code)||/timeout|timed out/i.test(error?.message??""))return "TIMEOUT";
  if(/CERT|TLS|SSL/.test(String(code)))return "TLS";
  if(["ENETUNREACH","ECONNRESET","ECONNREFUSED","EHOSTUNREACH"].includes(code))return "NETWORK";
  return "SEND_FAILED";
}
import { deferDuringQuietHours, isValidTimeZone, localDateTimeToInstant } from "./notification-time-core.mjs";

const MAX_SCHEDULE_DAYS = 366;
const MAX_STALE_MINUTES = 360;
const MAX_ATTEMPTS = 8;
const ALLOWED_PUSH_HOSTS = new Set(["fcm.googleapis.com", "web.push.apple.com"]);

function fromBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/u.test(value)) return null;
  try { return Buffer.from(value, "base64url"); } catch { return null; }
}

export function parseNotificationSubscriptionSecret(value) {
  const secret = fromBase64Url(value);
  return secret?.length === 32 && value.length === 43 ? secret : null;
}

export function isAllowedPushEndpoint(value, { allowLocalTestTransport = false } = {}) {
  if (typeof value !== "string" || value.length > 2048) return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  if (allowLocalTestTransport && url.protocol === "http:" && url.hostname === "push-sink" && url.port === "8765"
      && /^\/push\/[0-9a-f-]{36}$/u.test(url.pathname) && !url.username && !url.password && !url.search && !url.hash) return true;
  const host = url.hostname.toLowerCase();
  const allowedHost = ALLOWED_PUSH_HOSTS.has(host)
    || host.endsWith(".push.services.mozilla.com")
    || host.endsWith(".notify.windows.com");
  return url.protocol === "https:" && allowedHost && (!url.port || url.port === "443")
    && !url.username && !url.password && !url.hash && url.pathname.length > 1;
}

function validKey(value, expectedLength) {
  const decoded = fromBase64Url(value);
  return decoded?.length === expectedLength ? value : null;
}

export function normalizePushSubscription(input, options = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  if (Object.keys(input).some((key) => !["endpoint", "expirationTime", "keys"].includes(key))) return null;
  if (!isAllowedPushEndpoint(input.endpoint, options) || !input.keys || typeof input.keys !== "object" || Array.isArray(input.keys)) return null;
  if (Object.keys(input.keys).some((key) => !["p256dh", "auth"].includes(key))) return null;
  const p256dh = validKey(input.keys.p256dh, 65);
  const auth = validKey(input.keys.auth, 16);
  if (!p256dh || !auth) return null;
  if (input.expirationTime !== undefined && input.expirationTime !== null && (!Number.isSafeInteger(input.expirationTime) || input.expirationTime < 0)) return null;
  return { endpoint: input.endpoint, keys: { p256dh, auth } };
}

function deriveKeys(secretValue) {
  const secret = parseNotificationSubscriptionSecret(secretValue);
  if (!secret) throw new Error("Notification subscription encryption is not configured.");
  const salt = Buffer.from("two-notification-subscriptions-v1", "utf8");
  return {
    encryption: Buffer.from(hkdfSync("sha256", secret, salt, Buffer.from("aes-256-gcm", "utf8"), 32)),
    lookup: Buffer.from(hkdfSync("sha256", secret, salt, Buffer.from("endpoint-hmac-sha256", "utf8"), 32)),
  };
}

export function hashPushEndpoint(endpoint, secretValue, options = {}) {
  if (!isAllowedPushEndpoint(endpoint, options)) throw new Error("Push endpoint is invalid.");
  const { lookup } = deriveKeys(secretValue);
  return createHmac("sha256", lookup).update(endpoint, "utf8").digest();
}

export function encryptPushSubscription(subscription, secretValue, iv = randomBytes(12), options = {}) {
  const normalized = normalizePushSubscription(subscription, options);
  if (!normalized || !Buffer.isBuffer(iv) || iv.length !== 12) throw new Error("Push subscription is invalid.");
  const { encryption } = deriveKeys(secretValue);
  const cipher = createCipheriv("aes-256-gcm", encryption, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(normalized), "utf8"), cipher.final()]);
  return { ciphertext, iv, tag: cipher.getAuthTag(), endpointHash: hashPushEndpoint(normalized.endpoint, secretValue, options) };
}

export function decryptPushSubscription({ ciphertext, iv, tag }, secretValue, options = {}) {
  if (!Buffer.isBuffer(ciphertext) || ciphertext.length < 1 || ciphertext.length > 8192
      || !Buffer.isBuffer(iv) || iv.length !== 12 || !Buffer.isBuffer(tag) || tag.length !== 16) {
    throw new Error("Stored push subscription is invalid.");
  }
  const { encryption } = deriveKeys(secretValue);
  const decipher = createDecipheriv("aes-256-gcm", encryption, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  const subscription = normalizePushSubscription(JSON.parse(plaintext), options);
  if (!subscription) throw new Error("Stored push subscription is invalid.");
  return subscription;
}

export function isValidVapidConfig(env) {
  if (env?.TWO_DEPLOYMENT_ENV === "staging") return false;
  const publicKey = fromBase64Url(env?.WEB_PUSH_VAPID_PUBLIC_KEY);
  const privateKey = fromBase64Url(env?.WEB_PUSH_VAPID_PRIVATE_KEY);
  const contact = env?.WEB_PUSH_CONTACT;
  let contactUrl;
  try { contactUrl = new URL(contact); } catch { return false; }
  return publicKey?.length === 65 && privateKey?.length === 32
    && ((contactUrl.protocol === "https:" && Boolean(contactUrl.hostname))
      || (contactUrl.protocol === "mailto:" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(contactUrl.pathname)));
}

function categoryEnabled(kind, settings) {
  if (kind === "birthday") return settings.birthdaysEnabled !== false;
  if (kind === "anniversary") return settings.anniversariesEnabled !== false;
  if (kind === "trip") return settings.travelEnabled !== false;
  if (kind === "task") return settings.tasksEnabled !== false;
  return settings.eventsEnabled !== false;
}

function calendarKind(event) {
  const category = String(event.category || "").toLowerCase();
  if (["trip", "travel", "holiday"].includes(category)) return "trip";
  if (category === "birthday") return "birthday";
  if (["relationship", "anniversary"].includes(category)) return "anniversary";
  return "event";
}

function isoInstant(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function subtractDateOnlyDays(value, days) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || !Number.isInteger(days) || days < 0 || days > 30) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

// Subtract local calendar days before converting 09:00 to an instant, even
// across a DST change. Each delivery points back to the same due-date event.
function automaticReminderDates(event) {
  const date = String(event.startsAt ?? "").slice(0, 10);
  if (event.advance) return [];
  if (Number.isInteger(event.reminderDays)) return [subtractDateOnlyDays(date, event.reminderDays)].filter(Boolean);
  return event.category === "vehicle"
    ? [7, 1, 0].map((days) => subtractDateOnlyDays(date, days)).filter(Boolean)
    : [date];
}

function addSchedule(output, key, kind, instant, now, settings) {
  if (!key || key.length > 240 || !isValidTimeZone(settings.timeZone)) return;
  const scheduledAt = deferDuringQuietHours(instant, settings);
  if (!scheduledAt) return;
  const earliest = now.getTime() - MAX_STALE_MINUTES * 60000;
  const latest = now.getTime() + MAX_SCHEDULE_DAYS * 86400000;
  if (scheduledAt.getTime() < earliest || scheduledAt.getTime() > latest) return;
  output.set(key, { deliveryKey: key, kind, scheduledAt: scheduledAt.toISOString() });
}

/**
 * Build idempotent push jobs from expanded, RLS-scoped occurrences and the current user's settings.
 * Timed calendar events use every selected offset; automatic dates and dated tasks use 09:00 local.
 */
export function buildNotificationDeliveryCandidates({ events = [], automaticEvents = [], entries = [], settings = {}, now = new Date() }) {
  const instant = new Date(now);
  if (!Number.isFinite(instant.getTime()) || !isValidTimeZone(settings.timeZone)) return [];
  const output = new Map();

  for (const event of events) {
    const kind = calendarKind(event);
    if (event.automatic === true || !categoryEnabled(kind, settings)) continue;
    const occurrence = isoInstant(event.occurrenceStart);
    if (!occurrence) continue;
    let start = occurrence;
    if (event.allDay === true) {
      const date = occurrence.toISOString().slice(0, 10);
      start = localDateTimeToInstant(date, "09:00", settings.timeZone);
      if (!start) continue;
    }
    const offsets = Array.isArray(event.reminders)
      ? [...new Set(event.reminders.filter((value) => Number.isInteger(value) && value >= 1 && value <= 525600))]
      : [];
    for (const minutes of offsets) {
      const scheduledAt = new Date(start.getTime() - minutes * 60000);
      const key = calendarKey(event.id, occurrence.toISOString(), minutes);
      addSchedule(output, key, kind, scheduledAt, instant, settings);
    }
  }

  for (const event of automaticEvents) {
    const kind = event.category === "vehicle" ? "event" : event.category === "birthday" ? "birthday" : "anniversary";
    if (!categoryEnabled(kind, settings)) continue;
    for (const date of automaticReminderDates(event)) {
      const scheduledAt = localDateTimeToInstant(date, "09:00", settings.timeZone);
      if (scheduledAt) addSchedule(output, automaticKey(event.id, date), kind, scheduledAt, instant, settings);
    }
  }

  for (const entry of entries) {
    const details = entry.details && typeof entry.details === "object" && !Array.isArray(entry.details) ? entry.details : {};
    const isTask = ["task", "goal"].includes(entry.collection_category);
    const isTrip = entry.collection_category === "travel";
    if ((!isTask && !isTrip) || (entry.completed_at || details.status === "done")) continue;
    const kind = isTrip ? "trip" : "task";
    if (!categoryEnabled(kind, settings)) continue;
    const dueDate = String(isTrip ? details.startsOn ?? "" : details.dueDate ?? "").slice(0, 10);
    const reminderDaysBefore = isTask && [0, 1, 3, 7].includes(details.reminderDaysBefore) ? details.reminderDaysBefore : 0;
    const date = subtractDateOnlyDays(dueDate, reminderDaysBefore);
    const scheduledAt = date ? localDateTimeToInstant(date, "09:00", settings.timeZone) : null;
    if (scheduledAt) addSchedule(output, entryKey(entry.id, kind, dueDate, reminderDaysBefore), kind, scheduledAt, instant, settings);
  }

  return [...output.values()].sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt) || a.deliveryKey.localeCompare(b.deliveryKey)).slice(0, 4000);
}

const calendarKey = (id, occurrence, minutes) => `calendar:${id}:${occurrence}:${minutes}`;
const automaticKey = (id, date) => `automatic:${id}:${date}`;
const entryKey = (id, kind, date, days) => `entry:${id}:${kind}:${date}:${days}`;

// Only resolve a neutral tag against records visible to the authenticated
// recipient. No worker privileges, outbox lookup or event details in the push.
export function resolveReminderTag(tag, { events, automaticEvents, entries }) {
  if (!/^two-[a-f0-9]{24}$/.test(tag)) return null;
  for (const event of events) {
    if (event.automatic || !Array.isArray(event.reminders)) continue;
    for (const offset of event.reminders) {
      if (notificationDeliveryTag(calendarKey(event.id, event.occurrenceStart, offset)) === tag)
        return { tab:"calendar", event:event.id, eventDate:event.occurrenceStart };
    }
  }
  for (const event of automaticEvents) {
    if (automaticReminderDates(event).some((date) => notificationDeliveryTag(automaticKey(event.id, date)) === tag))
      return { tab:"calendar", event:event.id, eventDate:event.startsAt };
  }
  for (const entry of entries) {
    const kind = entry.collection_category === "travel" ? "trip" : "task";
    const date = kind === "trip" ? entry.details?.startsOn : entry.details?.dueDate;
    const days = kind === "task" && [1,3,7].includes(entry.details?.reminderDaysBefore) ? entry.details.reminderDaysBefore : 0;
    if (date && notificationDeliveryTag(entryKey(entry.id, kind, String(date).slice(0,10), days)) === tag)
      return { tab:"collection", entry:entry.id };
  }
  return null;
}

export function notificationDeliveryTag(deliveryKey) {
  if (typeof deliveryKey !== "string" || deliveryKey.length < 1 || deliveryKey.length > 240) throw new Error("Notification delivery key is invalid.");
  return `two-${createHash("sha256").update(deliveryKey, "utf8").digest("hex").slice(0, 24)}`;
}

export function buildNeutralPushPayload(deliveryKey) {
  return JSON.stringify({ title: "TWO", body: "В TWO есть новое напоминание.", path: "/space", tag: notificationDeliveryTag(deliveryKey) });
}

export function buildMessagePushPayload(key,hint) {
  if(hint!==null && !/^[0-9a-f]{32}$/.test(hint))throw Error("Invalid chat hint");
  return JSON.stringify({type:hint?"message":"push_test",tag:notificationDeliveryTag(key),hint});
}

export function retryPlan(statusCode, attempts, now = new Date()) {
  const status = Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599 ? statusCode : null;
  if (status === 404 || status === 410) return { action: "remove-subscription", statusCode: status, nextAttemptAt: null };
  if ((status !== null && status >= 400 && status < 500 && status !== 408 && status !== 425 && status !== 429) || attempts >= MAX_ATTEMPTS) {
    return { action: "dead-letter", statusCode: status, nextAttemptAt: null };
  }
  const delaySeconds = Math.min(3600, 30 * (2 ** Math.max(0, Math.min(MAX_ATTEMPTS - 1, attempts - 1))));
  return { action: "retry", statusCode: status, nextAttemptAt: new Date(new Date(now).getTime() + delaySeconds * 1000).toISOString() };
}

/** Sequential fakeable delivery boundary; repository claim() must use leases and SKIP LOCKED. */
export async function processNotificationDeliveries({ claim, send, settle, limit = 50, now = new Date() }) {
  const jobs = await claim(Math.max(1, Math.min(100, Math.trunc(limit))));
  const summary = { claimed: jobs.length, sent: 0, retried: 0, removed: 0, deadLettered: 0, deferred: 0, cancelled: 0 };
  for (const job of jobs) {
    let delivery;
    try {
      delivery = await send(job.subscription, buildNeutralPushPayload(job.deliveryKey), job.deliveryKey, job);
    } catch (error) {
      const status = Number.isInteger(error?.statusCode) ? error.statusCode : null;
      const plan = retryPlan(status, job.attempts, now);
      await settle(job.id, plan);
      if (plan.action === "retry") summary.retried += 1;
      else if (plan.action === "remove-subscription") summary.removed += 1;
      else summary.deadLettered += 1;
      continue;
    }
    if (delivery?.deferUntil) {
      await settle(job.id, { action: "defer", nextAttemptAt: delivery.deferUntil });
      summary.deferred += 1;
      continue;
    }
    if (delivery?.cancel) {
      await settle(job.id, { action: "cancel", statusCode: 410 });
      summary.cancelled += 1;
      continue;
    }
    await settle(job.id, { action: "delivered", statusCode: Number.isInteger(delivery?.statusCode) ? delivery.statusCode : 201 });
    summary.sent += 1;
  }
  return summary;
}
