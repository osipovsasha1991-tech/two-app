import { timingSafeEqual } from "node:crypto";

const MAX_TIMEOUT_MS = 10_000;

function read(object, key) {
  try { return object?.[key]; } catch { return undefined; }
}

function safeErrorCategory(error) {
  const pending = [error];
  const seen = new Set();
  for (let depth = 0; pending.length && depth < 8; depth += 1) {
    const current = pending.shift();
    if (!current || (typeof current !== "object" && typeof current !== "function") || seen.has(current)) continue;
    seen.add(current);
    const code = read(current, "code");
    const name = read(current, "name");
    const status = read(read(current, "$metadata"), "httpStatusCode") ?? read(current, "statusCode");
    if (name === "AbortError" || name === "TimeoutError" || ["ETIMEDOUT", "ESOCKETTIMEDOUT", "ECONNABORTED"].includes(code)) return "timeout";
    if (["42501", "28000", "28P01", "AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch"].includes(code) || status === 401 || status === 403) return "authorization";
    if (["ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "EAI_AGAIN"].includes(code)) return "unavailable";
    if (["ConfigurationError", "ERR_INVALID_ARG_VALUE", "ERR_INVALID_URL"].includes(code) || name === "ConfigurationError") return "configuration";
    pending.push(read(current, "cause"));
    const errors = read(current, "errors");
    if (Array.isArray(errors)) pending.push(...errors);
  }
  return "unknown";
}

export function isDiagnosticsBearerValid(header, expected) {
  if (typeof expected !== "string" || Buffer.byteLength(expected, "utf8") < 32 ||
      typeof header !== "string" || header.length > 512) return false;
  const match = /^Bearer ([^\s]+)$/u.exec(header);
  if (!match) return false;
  const provided = Buffer.from(match[1], "utf8");
  const secret = Buffer.from(expected, "utf8");
  return provided.length === secret.length && timingSafeEqual(provided, secret);
}

export async function runSafeServiceProbe(probe, {
  timeoutMs = 3_500,
  failureStatus = "DEGRADED",
  now = Date.now,
} = {}) {
  if (typeof probe !== "function" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS ||
      !["DEGRADED", "FAIL"].includes(failureStatus)) {
    return { status: "NOT_CONFIGURED", durationMs: 0, category: "configuration" };
  }
  const started = now();
  const controller = new AbortController();
  let timedOut = false;
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(Object.assign(new Error("timeout"), { name: "TimeoutError" }));
      }, timeoutMs);
      timer.unref?.();
    });
    await Promise.race([Promise.resolve().then(() => probe(controller.signal)), timeout]);
    return { status: "PASS", durationMs: Math.max(0, Math.min(300_000, now() - started)) };
  } catch (error) {
    return {
      status: failureStatus,
      durationMs: Math.max(0, Math.min(300_000, now() - started)),
      category: timedOut ? "timeout" : safeErrorCategory(error),
    };
  } finally {
    clearTimeout(timer);
    if (!controller.signal.aborted) controller.abort();
  }
}

export function buildServiceDiagnostics(checks, checkedAt = new Date().toISOString()) {
  const database = checks?.database?.status;
  const optionalFailure = ["DEGRADED", "NOT_CONFIGURED"].some((status) =>
    [checks?.storage?.status, checks?.smtp?.status].includes(status));
  const status = database !== "PASS" ? "FAIL" : optionalFailure ? "DEGRADED" : "PASS";
  return { status, checkedAt, checks };
}
