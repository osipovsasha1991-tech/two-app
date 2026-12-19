import { isValidEmail, normalizeEmail } from "./security-core.mjs";

export const STAGING_ORIGIN = "https://stage.only-two.ru";
export const STAGING_DB_NAME = "two_stage";
export const STAGING_S3_BUCKET = "two-test-integration";
export const STAGING_S3_ENDPOINT = "https://s3.twcstorage.ru";
export const STAGING_S3_REGION = "ru-1";

function parseTargetList(raw, name) {
  if (typeof raw !== "string" || !raw) throw new Error(`${name} is required in staging.`);
  let items;
  try { items = JSON.parse(raw); } catch { throw new Error(`${name} must be a JSON array.`); }
  if (!Array.isArray(items) || items.length === 0) throw new Error(`${name} must be a non-empty JSON array.`);
  return items.map((item) => {
    if (!item || typeof item.host !== "string" || !item.host || item.host !== item.host.trim() || /[\s/\\]/u.test(item.host)) {
      throw new Error(`${name} contains an invalid host.`);
    }
    const portText = String(item.port);
    if (!/^[1-9]\d{0,4}$/u.test(portText) || Number(portText) > 65535) throw new Error(`${name} contains an invalid port.`);
    if (typeof item.database !== "string" || !item.database || item.database !== item.database.trim() || /[\s/\\]/u.test(item.database)) {
      throw new Error(`${name} contains an invalid database name.`);
    }
    return { host: item.host, port: Number(portText), database: item.database };
  });
}

export function parseStagingEmailAllowlist(raw) {
  if (typeof raw !== "string" || !raw) throw new Error("STAGING_SMTP_ALLOWED_RECIPIENTS is required.");
  let addresses;
  try { addresses = JSON.parse(raw); } catch { throw new Error("STAGING_SMTP_ALLOWED_RECIPIENTS must be a JSON array."); }
  if (!Array.isArray(addresses) || addresses.length === 0) throw new Error("STAGING_SMTP_ALLOWED_RECIPIENTS must be a non-empty JSON array.");
  if (addresses.length === 1 && addresses[0] === "*") return new Set(["*"]);
  if (addresses.includes("*")) throw new Error("The staging email wildcard must be the only allowlist entry.");
  const normalized = addresses.map((address) => {
    if (typeof address !== "string") throw new Error("Staging email allowlist entries must be email strings.");
    const email = normalizeEmail(address);
    if (email !== address || !isValidEmail(email)) throw new Error("Staging email allowlist contains an invalid or non-normalized address.");
    return email;
  });
  if (new Set(normalized).size !== normalized.length) throw new Error("Staging email allowlist contains duplicates.");
  return new Set(normalized);
}

export function isStagingRecipientAllowed(address, allowlist) {
  const normalized = typeof address === "string" ? normalizeEmail(address) : "";
  return allowlist instanceof Set && (allowlist.has(normalized) || (allowlist.has("*") && isValidEmail(normalized)));
}

export function assertStagingS3Config(env) {
  if (["S3_BUCKET", "S3_ENDPOINT", "S3_REGION", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"].some((name) => env[name])) throw new Error("Generic S3 settings are forbidden in staging; use STAGING_S3_* only.");
  if (env.STAGING_S3_BUCKET !== STAGING_S3_BUCKET || env.STAGING_S3_ENDPOINT !== STAGING_S3_ENDPOINT || env.STAGING_S3_REGION !== STAGING_S3_REGION) {
    throw new Error("Staging S3 must use the fixed private test bucket, endpoint, and region.");
  }
  if (!env.STAGING_S3_ACCESS_KEY_ID || !env.STAGING_S3_SECRET_ACCESS_KEY) throw new Error("Dedicated staging S3 credentials are required.");
  return {
    endpoint: STAGING_S3_ENDPOINT,
    region: STAGING_S3_REGION,
    bucket: STAGING_S3_BUCKET,
    accessKeyId: env.STAGING_S3_ACCESS_KEY_ID,
    secretAccessKey: env.STAGING_S3_SECRET_ACCESS_KEY,
  };
}

export function assertStagingSmtpConfig(env) {
  if (["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD"].some((name) => env[name])) throw new Error("Generic SMTP settings are forbidden in staging; use STAGING_SMTP_* only.");
  const port = Number(env.STAGING_SMTP_PORT || 465);
  if (!env.STAGING_SMTP_HOST || !env.STAGING_SMTP_USER || !env.STAGING_SMTP_PASSWORD || !Number.isInteger(port) || port < 1 || port > 65535 || env.STAGING_SMTP_SANDBOX !== "1") {
    throw new Error("A dedicated staging SMTP sandbox configuration is required.");
  }
  const recipients = parseStagingEmailAllowlist(env.STAGING_SMTP_ALLOWED_RECIPIENTS);
  if (recipients.has("*") && env.STAGING_SMTP_HOST !== "sandbox.smtp.mailtrap.io") {
    throw new Error("The staging email wildcard is permitted only with sandbox.smtp.mailtrap.io.");
  }
  return { host: env.STAGING_SMTP_HOST, port, user: env.STAGING_SMTP_USER, recipients };
}

export function assertStagingTarget(env, { requireOperation = false } = {}) {
  if (env.TWO_DEPLOYMENT_ENV !== "staging") throw new Error("Staging environment marker is required.");
  if (requireOperation && env.ALLOW_STAGING_DATABASE_OPERATION !== "1") throw new Error("Explicit staging database operation flag is required.");
  if (env.STAGING_DATABASE_CONFIRM !== "I_UNDERSTAND_THIS_IS_STAGING_ONLY") throw new Error("Explicit staging database confirmation is required.");
  if (env.STAGING_DB_SSL !== "verify-full" || !env.STAGING_DB_CA_FILE) throw new Error("Staging PostgreSQL requires STAGING_DB_SSL=verify-full and a CA file.");

  const host = env.STAGING_DB_HOST;
  const portText = env.STAGING_DB_PORT;
  const database = env.STAGING_DB_NAME;
  if (typeof host !== "string" || !host || host !== host.trim() || /[\s/\\]/u.test(host) ||
      !/^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/u.test(host)) {
    throw new Error("STAGING_DB_HOST must be a DNS hostname, not an IP address, URL, or host:port value.");
  }
  if (!/^[1-9]\d{0,4}$/u.test(portText ?? "") || Number(portText) > 65535) throw new Error("STAGING_DB_PORT is invalid.");
  if (database !== STAGING_DB_NAME) throw new Error("Staging database name must be exactly two_stage.");
  if (/^(?:localhost|127\.0\.0\.1|::1)$/iu.test(host)) throw new Error("Staging target must be an explicitly provisioned remote staging cluster.");

  const target = { host, port: Number(portText), database };
  const stagingTargets = parseTargetList(env.STAGING_DB_TARGETS, "STAGING_DB_TARGETS");
  if (stagingTargets.length !== 1 || !sameTarget(stagingTargets[0], target)) throw new Error("STAGING_DB_TARGETS must contain only the exact staging target.");
  const productionTargets = parseTargetList(env.PRODUCTION_DB_TARGETS, "PRODUCTION_DB_TARGETS");
  if (productionTargets.some((item) => item.host.toLowerCase() === target.host.toLowerCase() || item.database === target.database)) {
    throw new Error("Staging target conflicts with a known production host or database.");
  }
  return target;
}

function sameTarget(a, b) { return a.host === b.host && a.port === b.port && a.database === b.database; }

export function assertStagingApplicationConfig(env) {
  if (env.TWO_DEPLOYMENT_ENV !== "staging") return true;
  if (["ALLOW_STAGING_DATABASE_OPERATION", "STAGING_DATABASE_CONFIRM", "ALLOW_STAGING_S3_PREFLIGHT", "STAGING_S3_PREFLIGHT_CONFIRM", "STAGING_S3_BUCKET_SCOPE_CONFIRM", "ALLOW_STAGING_S3_WRITE", "STAGING_S3_WRITE_CONFIRM", "TWO_STAGING_PREFLIGHT_DB_READONLY", "TWO_ENABLE_PG_INTEGRATION_TESTS", "TWO_ENABLE_S3_INTEGRATION_TESTS", "ALLOW_PRODUCTION_MIGRATION_ONCE", "ALLOW_PRODUCTION_MIGRATIONS"].some((name) => env[name])) {
    throw new Error("One-time staging operator and integration-test flags must not be present in the running app.");
  }
  if (env.APP_URL !== STAGING_ORIGIN) throw new Error("Staging APP_URL must be the exact stage.only-two.ru origin.");
  if (!env.DB_HOST || !env.DB_PORT || env.DB_HOST !== env.STAGING_DB_HOST || String(env.DB_PORT) !== env.STAGING_DB_PORT || env.DB_NAME !== STAGING_DB_NAME) {
    throw new Error("Application PostgreSQL target does not match the explicitly approved staging target.");
  }
  const targetEnv = { ...env, STAGING_DATABASE_CONFIRM: "I_UNDERSTAND_THIS_IS_STAGING_ONLY", STAGING_DB_SSL: "verify-full" };
  assertStagingTarget(targetEnv);
  if (!env.DB_USER || !env.DB_PASSWORD) throw new Error("Staging runtime database credentials are required.");
  if (!env.STAGING_DB_RUNTIME_ROLE || env.DB_USER !== env.STAGING_DB_RUNTIME_ROLE) throw new Error("DB_USER must be the dedicated staging runtime role.");
  if (!env.STAGING_DB_MIGRATOR_ROLE || env.DB_USER === env.STAGING_DB_MIGRATOR_ROLE) throw new Error("Staging application cannot use the migration role.");
  if (env.STAGING_DB_ADMIN_PASSWORD || env.STAGING_DB_MIGRATOR_PASSWORD || env.STAGING_DB_RUNTIME_PASSWORD) throw new Error("Provisioning and role-setup credentials must not be present in the running staging app.");

  assertStagingS3Config(env);
  assertStagingSmtpConfig(env);
  if (!env.STAGING_ACCESS_USER || !env.STAGING_ACCESS_PASSWORD || new TextEncoder().encode(env.STAGING_ACCESS_PASSWORD).length < 24) {
    throw new Error("Staging access protection requires a user and a password of at least 24 bytes.");
  }
  if (typeof env.STORAGE_CLEANUP_SECRET !== "string" || new TextEncoder().encode(env.STORAGE_CLEANUP_SECRET).length < 32) {
    throw new Error("STORAGE_CLEANUP_SECRET must contain at least 32 bytes in the staging app environment.");
  }
  const pushVariables = ["WEB_PUSH_VAPID_PUBLIC_KEY", "WEB_PUSH_VAPID_PRIVATE_KEY", "WEB_PUSH_CONTACT", "NOTIFICATION_WORKER_SECRET", "NOTIFICATION_SUBSCRIPTION_SECRET"];
  const pushConfigured = pushVariables.some((name) => Boolean(env[name]));
  if (pushConfigured) {
    if (pushVariables.some((name) => !env[name])) throw new Error("Web Push staging configuration must include all VAPID, worker, and subscription encryption settings.");
    if (!/^[A-Za-z0-9_-]{87}$/u.test(env.WEB_PUSH_VAPID_PUBLIC_KEY) || !/^[A-Za-z0-9_-]{43}$/u.test(env.WEB_PUSH_VAPID_PRIVATE_KEY)
        || !/^[A-Za-z0-9_-]{43}$/u.test(env.NOTIFICATION_SUBSCRIPTION_SECRET)
        || new TextEncoder().encode(env.NOTIFICATION_WORKER_SECRET).length < 32) {
      throw new Error("Web Push staging keys or worker secret have an invalid format.");
    }
    let contact;
    try { contact = new URL(env.WEB_PUSH_CONTACT); } catch { throw new Error("WEB_PUSH_CONTACT must be a valid HTTPS or mailto URI."); }
    if (contact.protocol !== "https:" && contact.protocol !== "mailto:") throw new Error("WEB_PUSH_CONTACT must be a valid HTTPS or mailto URI.");
  }
  if (!/^[A-Za-z0-9._-]{1,64}$/u.test(env.STAGING_ACCESS_USER)) throw new Error("STAGING_ACCESS_USER contains unsupported characters.");
  return true;
}

export function assertAllowedStagingObjectKey(key) {
  if (typeof key !== "string" || key.length > 256 || key.includes("..") || key.includes("\\") || key.startsWith("/")) return false;
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
    return new RegExp(`^(?:(?:pending/)?avatars/${uuid}/${uuid}|(?:pending/)?wishlists/${uuid}/${uuid}|couples/${uuid}/${uuid}|couples/${uuid}/thumbnails/${uuid}\\.webp|pending/couples/${uuid}/${uuid}|vehicles/${uuid}/${uuid}|trips/${uuid}/bookings/${uuid}/${uuid})$`, "iu").test(key);
}

export function isStagingBasicAuthorizationAllowed(header, username, password) {
  if (typeof header !== "string" || header.length > 4096 || !username || !password) return false;
  const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/u.exec(header);
  if (!match) return false;
  let binary;
  try { binary = atob(match[1]); } catch { return false; }
  if (btoa(binary) !== match[1]) return false;
  const decoded = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  try { new TextDecoder("utf-8", { fatal: true }).decode(decoded); } catch { return false; }
  const separator = decoded.indexOf(0x3a);
  if (separator < 0) return false;
  const receivedUser = decoded.slice(0, separator);
  const receivedPassword = decoded.slice(separator + 1);
  const encoder = new TextEncoder();
  const expectedUser = encoder.encode(username);
  const expectedPassword = encoder.encode(password);
  const constantTimeEqual = (left, right) => {
    if (left.length !== right.length) return false;
    let difference = 0;
    for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
    return difference === 0;
  };
  const userMatches = constantTimeEqual(receivedUser, expectedUser);
  const passwordMatches = constantTimeEqual(receivedPassword, expectedPassword);
  return userMatches && passwordMatches;
}

export function isStagingCleanupRequestAuthorized(method, pathname, authorization, secret) {
  if (method !== "POST" || pathname !== "/api/internal/storage-cleanup" || typeof secret !== "string" || new TextEncoder().encode(secret).length < 32) return false;
  if (typeof authorization !== "string") return false;
  const match = /^Bearer ([^\s]+)$/u.exec(authorization);
  if (!match) return false;
  const encoder = new TextEncoder();
  const received = encoder.encode(match[1]);
  const expected = encoder.encode(secret);
  if (received.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < received.length; index += 1) difference |= received[index] ^ expected[index];
  return difference === 0;
}

export function isNotificationWorkerRequestAuthorized(method, pathname, authorization, secret) {
  if (method !== "POST" || pathname !== "/api/internal/notification-delivery" || typeof secret !== "string" || new TextEncoder().encode(secret).length < 32) return false;
  if (typeof authorization !== "string" || authorization.length > 4096) return false;
  const match = /^Bearer ([^\s]+)$/u.exec(authorization);
  if (!match) return false;
  const encoder = new TextEncoder();
  const received = encoder.encode(match[1]);
  const expected = encoder.encode(secret);
  if (received.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < received.length; index += 1) difference |= received[index] ^ expected[index];
  return difference === 0;
}

export function isStagingHealthCheckRequest(method, pathname) {
  return pathname === "/api/health" && (method === "GET" || method === "HEAD");
}
