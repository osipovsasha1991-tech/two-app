/** @param {string} password */
export function isValidPassword(password) {
  const bytes = new TextEncoder().encode(password).length;
  return password.length >= 6 && password.length <= 72 && bytes <= 72;
}

/** Use only the explicitly configured proxy header; invalid or missing values disable IP-specific keys. */
export function parseTrustedClientIp(value, configuredHeader) {
  if (configuredHeader !== "x-real-ip" || typeof value !== "string") return null;
  const ip = value.trim();
  if (!ip || ip.includes(",") || !isValidIpAddress(ip)) return null;
  return ip;
}

function isValidIpAddress(value) {
  const octets = value.split(".");
  if (octets.length === 4 && octets.every((octet) => /^(?:0|[1-9]\d{0,2})$/u.test(octet) && Number(octet) <= 255)) return true;
  if (!value.includes(":") || value.includes("%")) return false;
  try {
    const parsed = new URL(`http://[${value}]/`);
    return parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]");
  } catch {
    return false;
  }
}

/** @param {unknown} value @param {string} [fallback] */
export function safeInternalPath(value, fallback = "/") {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return fallback;
  try {
    const url = new URL(value, "https://internal.invalid");
    if (url.origin !== "https://internal.invalid") return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}

/** @param {string | null | undefined} value */
export function normalizeEmail(value) {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase();
}

/** @param {unknown} value */
export function isValidEmail(value) {
  if (typeof value !== "string" || !value) return false;
  const bytes = new TextEncoder().encode(value).length;
  if (bytes > 254 || /[\s\u0000-\u001f\u007f]/u.test(value)) return false;
  const at = value.lastIndexOf("@");
  if (at < 1 || at !== value.indexOf("@") || new TextEncoder().encode(value.slice(0, at)).length > 64 || at === value.length - 1) return false;
  const domain = value.slice(at + 1);
  if (new TextEncoder().encode(domain).length > 253 || !domain.includes(".")) return false;
  return /^[^@]+@[^@.]+(?:\.[^@.]+)+$/u.test(value);
}

/** @param {string} appUrl @param {string | undefined} nodeEnv */
export function getPublicOrigin(appUrl, nodeEnv) {
  if (!appUrl) throw new Error("APP_URL is not configured");
  const url = new URL(appUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("APP_URL must use HTTP or HTTPS");
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("APP_URL must contain only the public application origin");
  }
  if (nodeEnv === "production" && url.protocol !== "https:") throw new Error("APP_URL must use HTTPS in production");
  return url.origin;
}

/**
 * Trust only APP_URL plus the explicitly owned TWO www/apex sibling in production.
 * @param {string} appUrl
 * @param {string | undefined} nodeEnv
 */
export function getTrustedOrigins(appUrl, nodeEnv) {
  const origin = getPublicOrigin(appUrl, nodeEnv);
  const trusted = new Set([origin]);
  if (nodeEnv === "production" && origin === "https://only-two.ru") trusted.add("https://www.only-two.ru");
  if (nodeEnv === "production" && origin === "https://www.only-two.ru") trusted.add("https://only-two.ru");
  return [...trusted];
}

/** @param {string} scope @param {string | null} clientIp @param {string | undefined} identity */
export function buildRateLimitKeys(scope, clientIp, identity) {
  const keys = [`${scope}:global`];
  if (!clientIp) return keys;
  keys.push(`${scope}:ip:${clientIp}`);
  if (identity) keys.push(`${scope}:ip-identity:${clientIp}:${identity}`);
  return keys;
}

const RATE_LIMIT_CLEANUP_SQL = "DELETE FROM rate_limits WHERE window_started_at < NOW() - INTERVAL '2 days'";
const RATE_LIMIT_UPSERT_SQL = `INSERT INTO rate_limits (key_hash, window_started_at, hits)
  VALUES (encode(digest($1::text, 'sha256'::text), 'hex'), date_trunc('second', NOW()), 1)
  ON CONFLICT (key_hash) DO UPDATE SET
    hits = CASE
      WHEN rate_limits.window_started_at <= NOW() - ($2::double precision * INTERVAL '1 second') THEN 1
      ELSE rate_limits.hits + 1
    END,
    window_started_at = CASE
      WHEN rate_limits.window_started_at <= NOW() - ($2::double precision * INTERVAL '1 second') THEN date_trunc('second', NOW())
      ELSE rate_limits.window_started_at
    END
  RETURNING hits`;

/** Execute one atomic fixed-window hit update using explicitly typed SQL parameters. */
export async function consumeRateLimitWithDatabase(database, key, limit, windowSeconds, cleanupDue = false) {
  if (cleanupDue) await database.query(RATE_LIMIT_CLEANUP_SQL);
  const result = await database.query(RATE_LIMIT_UPSERT_SQL, [key, windowSeconds]);
  return Number(result.rows[0].hits) <= limit;
}

/** @param {string} configuredOrigin @param {string | null} origin @param {string | null} referer @param {string | null} fetchSite */
export function isSameOriginRequest(configuredOrigin, origin, referer, fetchSite) {
  if (fetchSite === "cross-site") return false;
  let expectedOrigin;
  try {
    const expected = new URL(configuredOrigin);
    if ((expected.protocol !== "https:" && expected.protocol !== "http:") || expected.username || expected.password) return false;
    expectedOrigin = expected.origin;
  } catch { return false; }
  const candidate = origin || referer;
  if (!candidate) return false;
  try { return new URL(candidate).origin === expectedOrigin; } catch { return false; }
}
