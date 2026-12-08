import { createHash, randomUUID } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { assertStagingS3Config } from "../src/lib/staging-config-core.mjs";

const STAGING_BUCKET = "two-test-integration";
const PRODUCTION_BUCKET = "two-photos";
const STAGES = [
  "Staging configuration",
  "Staging bucket access",
  "Production bucket denial",
  "Bucket listing scope",
  "Synthetic object upload",
  "Synthetic object read",
  "Content integrity",
  "Synthetic object deletion",
  "Deletion confirmation",
];

function safeRows(output) {
  const rows = STAGES.map((stage) => ({ stage, status: "SKIPPED", detail: "Not attempted because an earlier prerequisite did not pass." }));
  return {
    rows,
    set(index, status, detail) { rows[index] = { stage: STAGES[index], status, detail }; },
    emit() { for (const row of rows) output(`${row.status.padEnd(7)} ${row.stage}: ${row.detail}`); },
  };
}

function statusCode(error) {
  const status = safeRead(error, "$metadata")?.httpStatusCode ?? safeRead(safeRead(error, "$response"), "statusCode") ?? safeRead(error, "statusCode");
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
}

const SAFE_ERROR_CODES = new Map([
  ["ENOTFOUND", "dns"], ["EAI_AGAIN", "dns"], ["ENODATA", "dns"], ["EAI_FAIL", "dns"],
  ["ECONNREFUSED", "tcp"], ["ECONNRESET", "tcp"], ["EHOSTUNREACH", "tcp"], ["ENETUNREACH", "tcp"], ["EPIPE", "tcp"],
  ["ETIMEDOUT", "timeout"], ["ESOCKETTIMEDOUT", "timeout"], ["TIMEOUT", "timeout"], ["TIMEOUTERROR", "timeout"],
  ["ERR_TLS_CERT_ALTNAME_INVALID", "tls"], ["ERR_TLS_CERT_SIGNATURE_ALGORITHM_UNSUPPORTED", "tls"],
  ["ERR_SSL_WRONG_VERSION_NUMBER", "tls"], ["ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE", "tls"],
  ["CERT_HAS_EXPIRED", "tls"], ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "tls"],
  ["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "tls"], ["SELF_SIGNED_CERT_IN_CHAIN", "tls"], ["DEPTH_ZERO_SELF_SIGNED_CERT", "tls"],
  ["INVALIDACCESSKEYID", "authentication"], ["INVALIDTOKEN", "authentication"], ["EXPIREDTOKEN", "authentication"],
  ["INVALIDCLIENTTOKENID", "authentication"], ["NOCREDENTIALSPROVIDERS", "authentication"], ["CREDENTIALSPROVIDERERROR", "authentication"],
  ["ACCESSDENIED", "authorization"], ["ALLACCESSDISABLED", "authorization"], ["ACCOUNTPROBLEM", "authorization"],
  ["SIGNATUREDOESNOTMATCH", "signature"], ["INVALIDSIGNATURE", "signature"], ["AUTHORIZATIONQUERYPARAMETERSERROR", "signature"],
  ["AUTHORIZATIONHEADERMALFORMED", "region"], ["PERMANENTREDIRECT", "region"], ["INCORRECTENDPOINT", "region"],
  ["NOSUCHBUCKET", "endpoint"], ["INVALIDENDPOINT", "endpoint"], ["INVALIDBUCKETNAME", "endpoint"],
  ["INVALIDURI", "endpoint"], ["ERR_INVALID_URL", "endpoint"], ["BADREQUEST", "unknown"], ["INVALIDREQUEST", "unknown"],
]);
const CANONICAL_S3_CODES = new Map([
  ["INVALIDACCESSKEYID", "InvalidAccessKeyId"], ["INVALIDTOKEN", "InvalidToken"], ["EXPIREDTOKEN", "ExpiredToken"],
  ["INVALIDCLIENTTOKENID", "InvalidClientTokenId"], ["NOCREDENTIALSPROVIDERS", "NoCredentialProviders"],
  ["CREDENTIALSPROVIDERERROR", "CredentialsProviderError"], ["ACCESSDENIED", "AccessDenied"],
  ["ALLACCESSDISABLED", "AllAccessDisabled"], ["ACCOUNTPROBLEM", "AccountProblem"],
  ["SIGNATUREDOESNOTMATCH", "SignatureDoesNotMatch"], ["INVALIDSIGNATURE", "InvalidSignature"],
  ["AUTHORIZATIONQUERYPARAMETERSERROR", "AuthorizationQueryParametersError"],
  ["AUTHORIZATIONHEADERMALFORMED", "AuthorizationHeaderMalformed"], ["PERMANENTREDIRECT", "PermanentRedirect"],
  ["INCORRECTENDPOINT", "IncorrectEndpoint"], ["NOSUCHBUCKET", "NoSuchBucket"], ["INVALIDENDPOINT", "InvalidEndpoint"],
  ["INVALIDBUCKETNAME", "InvalidBucketName"], ["INVALIDURI", "InvalidURI"], ["BADREQUEST", "BadRequest"],
  ["INVALIDREQUEST", "InvalidRequest"],
]);

function safeRead(value, key) {
  try { return value && typeof value === "object" ? value[key] : undefined; } catch { return undefined; }
}

function errorNodes(root) {
  const pending = [root];
  const seen = new Set();
  const result = [];
  while (pending.length && result.length < 32) {
    const node = pending.shift();
    if (!node || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);
    result.push(node);
    const cause = safeRead(node, "cause");
    if (cause && typeof cause === "object") pending.push(cause);
    const nested = safeRead(node, "errors");
    if (Array.isArray(nested)) pending.push(...nested.slice(0, 16));
  }
  return result;
}

function normalizedCode(error, status) {
  for (const node of errorNodes(error)) {
    for (const key of ["Code", "code", "name"]) {
      const candidate = safeRead(node, key);
      if (typeof candidate !== "string") continue;
      const normalized = candidate.toUpperCase();
      const category = SAFE_ERROR_CODES.get(normalized);
      if (category) return { code: CANONICAL_S3_CODES.get(normalized) ?? normalized, category };
    }
  }
  return { code: "UNKNOWN", category: status === 403 ? "authorization" : status === 404 ? "endpoint" : "unknown" };
}

export function diagnoseS3Error(error) {
  let status = null;
  for (const node of errorNodes(error)) {
    status = statusCode(node);
    if (status !== null) break;
  }
  const normalized = normalizedCode(error, status);
  return { httpStatusCode: status, code: normalized.code, category: normalized.category };
}

export function createStagingS3Client(config) {
  return new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    signingRegion: config.region,
    forcePathStyle: true,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
}

function diagnosticText(error) {
  const diagnostic = diagnoseS3Error(error);
  const http = diagnostic.httpStatusCode === null ? "unavailable" : String(diagnostic.httpStatusCode);
  return `HTTP ${http}; code ${diagnostic.code}; category ${diagnostic.category}`;
}

function isNotFound(error) {
  return statusCode(error) === 404;
}

function deniedStatusMessage(status) {
  return status === null
    ? "No HTTP denial response was received; a network failure is not proof of isolation."
    : `The request returned HTTP ${status}; only HTTP 403 confirms the expected production-bucket denial.`;
}

async function confirmDeleted(client, bucket, key) {
  try {
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return false;
  } catch (error) {
    return isNotFound(error);
  }
}

async function cleanupOwnObject(client, bucket, key) {
  try {
    const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    if (!head) return { deleted: false, confirmed: false };
  } catch (error) {
    if (isNotFound(error)) return { deleted: false, confirmed: true };
    // The key was generated by this run and is unique; only that key in the fixed staging bucket is removed.
  }
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  let confirmed = await confirmDeleted(client, bucket, key);
  if (!confirmed) {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    confirmed = await confirmDeleted(client, bucket, key);
  }
  return { deleted: true, confirmed };
}

export async function runStagingS3Preflight({ mode, env = process.env, output = console.log, createClient } = {}) {
  const report = safeRows(output);
  let client;
  try {
    if (mode !== "isolation" && mode !== "roundtrip") throw new Error("Invalid fixed S3 preflight mode.");
    if (env.TWO_DEPLOYMENT_ENV !== "staging" || env.ALLOW_STAGING_S3_PREFLIGHT !== "1" ||
        env.STAGING_S3_PREFLIGHT_CONFIRM !== "I_UNDERSTAND_THIS_IS_STAGING_ONLY" ||
        env.STAGING_S3_BUCKET_SCOPE_CONFIRM !== "I_CONFIRMED_NO_READ_WRITE_ON_OTHER_BUCKETS") {
      throw new Error("Staging S3 operator confirmation is required.");
    }
    const config = assertStagingS3Config(env);
    if (config.bucket !== STAGING_BUCKET || config.endpoint !== "https://s3.twcstorage.ru" || config.region !== "ru-1") {
      throw new Error("Staging S3 target does not match the fixed test resource.");
    }
    if (mode === "roundtrip" && (env.ALLOW_STAGING_S3_WRITE !== "1" ||
        env.STAGING_S3_WRITE_CONFIRM !== "I_CONFIRM_ONE_SYNTHETIC_OBJECT_IN_TWO_TEST_INTEGRATION")) {
      throw new Error("A separate explicit staging test-object write confirmation is required.");
    }
    client = createClient ? createClient(config) : createStagingS3Client(config);
    report.set(0, "PASS", "Fixed private staging bucket, endpoint, region, and explicit credentials validated; values suppressed.");
  } catch {
    report.set(0, "FAIL", "Staging S3 configuration, fixed-target guard, or explicit confirmation failed.");
    report.emit();
    client?.destroy();
    return { ok: false, stages: report.rows };
  }

  let isolationPassed = true;
  try {
    await client.send(new HeadBucketCommand({ Bucket: STAGING_BUCKET }));
    report.set(1, "PASS", "HeadBucket succeeded for the fixed staging bucket.");
  } catch (error) {
    report.set(1, "FAIL", `Staging bucket HeadBucket failed (${diagnosticText(error)}); credentials, endpoint, or bucket access must be checked.`);
    isolationPassed = false;
  }

  if (isolationPassed) {
    try {
      await client.send(new HeadBucketCommand({ Bucket: PRODUCTION_BUCKET }));
      report.set(2, "FAIL", "Production bucket responded to HeadBucket; credential isolation is not confirmed.");
      isolationPassed = false;
    } catch (error) {
      const status = statusCode(error);
      if (status === 403) report.set(2, "PASS", "Production HeadBucket returned the required HTTP 403; this is not proof of full object isolation.");
      else {
        report.set(2, "FAIL", `${deniedStatusMessage(status)} (${diagnosticText(error)})`);
        isolationPassed = false;
      }
    }
  }

  if (isolationPassed) {
    try {
      const listing = await client.send(new ListBucketsCommand({}));
      const names = Array.isArray(listing?.Buckets) ? listing.Buckets.map((bucket) => bucket?.Name).filter((name) => typeof name === "string") : [];
      if (names.some((name) => name !== STAGING_BUCKET)) {
      report.set(3, "WARN", "ListBuckets exposes other bucket names. Operator confirmed in Timeweb that this user has no read/write access to other buckets; names suppressed. Production HeadBucket 403 is not proof of complete object isolation.");
      } else {
        report.set(3, "PASS", "ListBuckets returned no non-staging bucket names; names were suppressed.");
      }
    } catch (error) {
      const status = statusCode(error);
      if (status === 403 || status === 501) report.set(3, "SKIPPED", "Bucket listing is unavailable to this user/API; no bucket names were requested again.");
      else {
        report.set(3, "FAIL", status === null
          ? `Bucket-listing request failed without an HTTP response; network failure is not treated as isolation. (${diagnosticText(error)})`
          : `Bucket-listing request returned HTTP ${status}; isolation could not be confirmed. (${diagnosticText(error)})`);
        isolationPassed = false;
      }
    }
  }

  if (!isolationPassed) {
    report.emit();
    client.destroy();
    return { ok: false, stages: report.rows };
  }

  if (mode === "isolation") {
    report.set(4, "SKIPPED", "No write was requested in isolation-only mode.");
    report.emit();
    client.destroy();
    return { ok: true, stages: report.rows };
  }

  const key = `operator-preflight/${randomUUID()}.txt`;
  const body = Buffer.from(`TWO staging S3 synthetic preflight ${randomUUID()}`, "utf8");
  const expectedDigest = createHash("sha256").update(body).digest("hex");
  let putAttempted = false;
  let objectCreated = false;
  let writeStage = 4;

  try {
    putAttempted = true;
    await client.send(new PutObjectCommand({ Bucket: STAGING_BUCKET, Key: key, Body: body, ContentType: "text/plain", CacheControl: "private, no-store" }));
    objectCreated = true;
    report.set(4, "PASS", "One unique synthetic object was uploaded to the fixed staging bucket.");

    writeStage = 5;
    const response = await client.send(new GetObjectCommand({ Bucket: STAGING_BUCKET, Key: key }));
    const bytes = await response.Body?.transformToByteArray();
    if (!bytes) throw new Error("Empty synthetic object response.");
    report.set(5, "PASS", "The synthetic staging object was read.");

    writeStage = 6;
    const returned = Buffer.from(bytes);
    if (!returned.equals(body) || createHash("sha256").update(returned).digest("hex") !== expectedDigest) {
      throw new Error("Synthetic object content mismatch.");
    }
    report.set(6, "PASS", "SHA-256 and exact byte comparison matched the generated content.");
  } catch (error) {
    report.set(writeStage, "FAIL", `Synthetic upload/read/verification failed (${diagnosticText(error)}); provider details and object key were suppressed.`);
    for (let index = 4; index <= 6; index += 1) {
      if (index !== writeStage && report.rows[index].status === "SKIPPED") report.set(index, "SKIPPED", "Not attempted after the synthetic-object operation failed.");
    }
  }

  const preDeleteRowsPassed = [4, 5, 6].every((index) => report.rows[index].status === "PASS");
  if (preDeleteRowsPassed || (putAttempted && (objectCreated || report.rows[4].status === "FAIL"))) {
    try {
      const cleanup = await cleanupOwnObject(client, STAGING_BUCKET, key);
      report.set(7, "PASS", cleanup.deleted ? "Only the unique synthetic staging object was deleted." : "No synthetic object existed; no delete was issued.");
      report.set(8, cleanup.confirmed ? "PASS" : "FAIL", cleanup.confirmed
        ? "HeadObject confirmed the synthetic staging object is absent."
        : "Deletion could not be confirmed; only the generated staging key may need cleanup.");
    } catch (error) {
      const diagnostic = diagnosticText(error);
      report.set(7, "FAIL", `Cleanup of the generated staging test object failed (${diagnostic}); provider details and object key were suppressed.`);
      report.set(8, "FAIL", `Deletion could not be confirmed (${diagnostic}); inspect only the staging test bucket for the run's synthetic object.`);
    }
  } else {
    report.set(7, "SKIPPED", "No object upload was attempted; no delete was issued.");
    report.set(8, "SKIPPED", "No object upload was attempted.");
  }

  report.emit();
  client.destroy();
  return { ok: report.rows.every(({ status }) => status === "PASS" || status === "WARN" || status === "SKIPPED"), stages: report.rows };
}
