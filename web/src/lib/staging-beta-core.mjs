import { isValidEmail } from "./security-core.mjs";
import { STAGING_DB_NAME, STAGING_ORIGIN, parseStagingEmailAllowlist } from "./staging-config-core.mjs";

export const BETA_LIMIT = 20;
// The existing stage contains synthetic fixtures. A real mailbox can join only
// through the new registration flow and must never claim a pre-beta identity.
const FIRST_BETA = Date.parse("2026-12-18T18:41:00Z");
export function isBetaEnabled(env) {
  return env.TWO_DEPLOYMENT_ENV === "staging" && env.APP_URL === STAGING_ORIGIN &&
    env.DB_NAME === STAGING_DB_NAME && env.STAGING_BETA_ENABLED === "1";
}

export function betaMailbox(email) {
  if (!isValidEmail(email) || email !== email.trim().toLowerCase()) return false;
  const [local, domain] = email.split("@");
  return /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*$/u.test(local) &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(domain) &&
    !/(?:^|\.)(?:example\.(?:com|org|net)|invalid|test|localhost|example|local|internal|onion)$/u.test(domain);
}

// A reviewer can sign in to a deliberately prepared, already verified sandbox
// identity only for the configured interval. No registration or email for it.
export function isReviewer(env, email, now = Date.now()) {
  if (!isBetaEnabled(env) || !email || email !== env.STAGING_BETA_REVIEW_EMAIL) return false;
  const expires = Date.parse(env.STAGING_BETA_REVIEW_UNTIL);
  if (!(now < expires && expires - now <= 14 * 86400000)) return false;
  try { return parseStagingEmailAllowlist(env.STAGING_SMTP_ALLOWED_RECIPIENTS).has(email); }
  catch { return false; }
}

export function admittedBetaUser(env, email, createdAt) {
  return isBetaEnabled(env) && (isReviewer(env, email) ||
    (betaMailbox(email) && new Date(createdAt).getTime() >= FIRST_BETA));
}

// This public selector grants no identity. Only these exact operations can
// reach the usual session, membership and RLS checks without operator Basic.
export function betaRequest(env, headers) {
  return isBetaEnabled(env) && headers.get("x-two-beta") === "1" &&
    !headers.has("authorization") && headers.get("origin") === STAGING_ORIGIN &&
    ["same-origin", "none", null].includes(headers.get("sec-fetch-site"));
}

const routes = new Map();
function permit(methods, paths) {
  for (const path of paths.split(" ")) routes.set("/api/" + path, methods.split(" "));
}
permit("POST", "auth/login auth/logout auth/register auth/resend-verification auth/forgot-password auth/verify-email auth/reset-password auth/change-password couples/create couples/join");
permit("GET", "auth/me home/summary messaging/unread messaging/sync messaging/conversations");
permit("POST", "messaging/conversations/couple");
permit("GET PATCH", "profile couples/mine");
permit("GET POST", "notifications");
permit("GET POST DELETE", "couples/invite profile/avatar profile/wishlist/image profile/wishlist/surprises");
permit("POST PATCH DELETE", "couples/trips/items");
permit("GET POST PATCH DELETE", "calendar/events couples/albums couples/entries couples/finance couples/milestones couples/photos couples/shopping-lists couples/task-lists couples/trips profile/preferences profile/wishlist");
const uuid = "[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}";
const variable = [
  ["GET", "couples/photos/" + uuid],
  ["GET POST", "couples/trips/bookings/" + uuid + "/attachments"],
  ["GET DELETE", "couples/trips/attachments/" + uuid],
  ["GET POST", "messaging/conversations/" + uuid + "/messages"],
  ["POST", "messaging/conversations/" + uuid + "/(?:search|actions|delivered|read|typing|uploads|cancel|cards)"],
  ["PATCH", "messaging/conversations/" + uuid + "/settings"],
  ["GET PUT", "messaging/conversations/" + uuid + "/files/" + uuid],
].map(([methods, path]) => ({ methods: methods.split(" "), pattern: new RegExp("^/api/" + path + "$", "u") }));

export function betaRouteAllowed(env, headers, method, path) {
  if (!isBetaEnabled(env)) return false;
  if (method === "GET" && path === "/api/beta/confirm") return true;
  if (!betaRequest(env, headers)) return false;
  return routes.get(path)?.includes(method) ||
    variable.some((entry) => entry.methods.includes(method) && entry.pattern.test(path));
}

export function betaTokenInput(kind, token) {
  if (typeof token !== "string" || !["session", "verify", "reset"].includes(kind) || !/^[0-9a-f]{64}$/u.test(token)) return null;
  return "two-ios-beta/" + kind + "/" + token;
}

// Run inside the same READ COMMITTED transaction as the insert. Lock and
// SELECT are separate statements, so the next waiter sees the preceding commit.
// Count all non-fixture accounts, including pending registrations.
export async function hasBetaSeat(client, env) {
  if (!isBetaEnabled(env)) return false;
  const fixtures = [...parseStagingEmailAllowlist(env.STAGING_SMTP_ALLOWED_RECIPIENTS)];
  await client.query("SELECT pg_advisory_xact_lock(878412, 2)");
  const seats = await client.query(
    "SELECT count(*)::int AS used FROM users WHERE NOT (lower(email) = ANY($1::text[]))", [fixtures]
  );
  const used = seats.rows[0]?.used;
  return Number.isInteger(used) && used >= 0 && used < BETA_LIMIT;
}

export function betaSmtp(env) {
  const host = env.STAGING_BETA_SMTP_HOST;
  const user = env.STAGING_BETA_SMTP_USER;
  const pass = env.STAGING_BETA_SMTP_PASSWORD;
  const sender = env.STAGING_BETA_FROM;
  if (!isBetaEnabled(env) || typeof host !== "string" ||
      !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/u.test(host) || host === "sandbox.smtp.mailtrap.io" ||
      typeof user !== "string" || !user || typeof pass !== "string" || !pass || !betaMailbox(sender) || user === env.STAGING_SMTP_USER ||
      pass === env.STAGING_SMTP_PASSWORD || pass === env.STAGING_ACCESS_PASSWORD) return null;
  return { host, user, pass, sender };
}

// Shared by the real delivery path and the operator's verify-only command.
export function betaTransportOptions(env) {
  const config = betaSmtp(env);
  if (!config) return null;
  return {
    host: config.host, port: 465, secure: true,
    auth: { user: config.user, pass: config.pass },
    tls: { rejectUnauthorized: true, minVersion: /** @type {const} */ ("TLSv1.2") },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 15000,
    disableFileAccess: true, disableUrlAccess: true,
  };
}

// Shared across registration, resend and recovery, including clients with no
// trusted IP header. consumeRateLimit hashes its key in PostgreSQL.
export async function reserveBetaEmail(consume, email) {
  return betaMailbox(email) &&
    await consume("beta-mail:minute:" + email, 1, 60) &&
    await consume("beta-mail:hour:" + email, 3, 3600) &&
    await consume("beta-mail:total", 40, 3600);
}

export function betaMail(env, email, purpose, token) {
  const config = betaSmtp(env);
  if (!config || !betaMailbox(email) || !["verify", "reset"].includes(purpose) || !betaTokenInput(purpose, token)) {
    throw new Error("Beta email blocked");
  }
  const link = STAGING_ORIGIN + "/api/beta/confirm#" + purpose + "=" + token;
  const action = purpose === "verify" ? "Подтвердить почту" : "Изменить пароль";
  const duration = purpose === "verify" ? "24 часа" : "30 минут";
  return {
    from: { name: "TWO Stage", address: config.sender },
    to: { name: "", address: email },
    subject: purpose === "verify" ? "Подтвердите почту для бета-версии TWO" : "Новый пароль для бета-версии TWO",
    text: action + " в TWO Stage\n" + link + "\nСсылка действует " + duration + ". Если вы не отправляли запрос, проигнорируйте письмо.",
  };
}
