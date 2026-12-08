import { db } from "@/lib/db";
import { buildRateLimitKeys, getPublicOrigin, getTrustedOrigins, isSameOriginRequest as compareOrigins, parseTrustedClientIp } from "@/lib/security-core.mjs";
export { isValidEmail, isValidPassword, normalizeEmail, safeInternalPath } from "@/lib/security-core.mjs";

export function getApplicationOrigin(): string {
  return getPublicOrigin(process.env.APP_URL || "", process.env.NODE_ENV);
}

/** Enforce same-origin browser requests when a browser supplies Fetch Metadata. */
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  try {
    return getTrustedOrigins(process.env.APP_URL || "", process.env.NODE_ENV)
      .some((allowedOrigin) => compareOrigins(allowedOrigin, origin, request.headers.get("referer"), fetchSite));
  } catch {
    return false;
  }
}

/** Use an IP only when the explicitly configured proxy header contains one valid address. */
export function getTrustedClientIp(request: Request): string | null {
  return parseTrustedClientIp(request.headers.get("x-real-ip"), process.env.TRUST_PROXY_IP_HEADER);
}

/** A distributed, fixed-window limiter. Keys must be derived from trusted inputs. */
export async function consumeRateLimit(
  key: string,
  limit: number,
  windowSeconds: number
): Promise<boolean> {
  if (Math.random() < 0.01) {
    await db.query("DELETE FROM rate_limits WHERE window_started_at < NOW() - INTERVAL '2 days'");
  }
  const result = await db.query(
    `INSERT INTO rate_limits (key_hash, window_started_at, hits)
     VALUES (encode(digest($1, 'sha256'), 'hex'), date_trunc('second', NOW()), 1)
     ON CONFLICT (key_hash) DO UPDATE SET
       hits = CASE
         WHEN rate_limits.window_started_at <= NOW() - ($3 * INTERVAL '1 second') THEN 1
         ELSE rate_limits.hits + 1
       END,
       window_started_at = CASE
         WHEN rate_limits.window_started_at <= NOW() - ($3 * INTERVAL '1 second') THEN date_trunc('second', NOW())
         ELSE rate_limits.window_started_at
       END
     RETURNING hits`,
    [key, limit, windowSeconds]
  );
  return Number(result.rows[0].hits) <= limit;
}

/** Shared and per-client limits; identities are never rate-limited without a trusted client IP. */
export async function consumeRequestRateLimit(
  request: Request,
  scope: string,
  options: { globalLimit: number; ipLimit: number; identity?: string; identityLimit?: number; windowSeconds: number }
): Promise<boolean> {
  const keys = buildRateLimitKeys(scope, getTrustedClientIp(request), options.identity);
  if (!(await consumeRateLimit(keys[0], options.globalLimit, options.windowSeconds))) return false;
  if (keys[1] && !(await consumeRateLimit(keys[1], options.ipLimit, options.windowSeconds))) return false;
  if (keys[2] && options.identityLimit !== undefined && !(await consumeRateLimit(keys[2], options.identityLimit, options.windowSeconds))) return false;
  return true;
}

export function jsonTooManyRequests() {
  return Response.json(
    { error: "Слишком много запросов. Попробуйте позже." },
    { status: 429, headers: { "Retry-After": "60", "Cache-Control": "no-store" } }
  );
}

\n