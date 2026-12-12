import { HeadBucketCommand, CreateBucketCommand, PutBucketCorsCommand, S3Client } from "@aws-sdk/client-s3";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { assertLocalIntegrationTestTarget, LOCAL_INTEGRATION_S3 } from "../src/lib/local-integration-config-core.mjs";

const SAFE_CODES = new Set([
  "AccessDenied", "NoSuchBucket", "NotFound", "InvalidAccessKeyId", "SignatureDoesNotMatch",
  "AuthorizationHeaderMalformed", "PermanentRedirect", "InvalidRequest", "InvalidArgument",
  "BadDigest", "InternalError", "SlowDown", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN",
  "ENOTFOUND", "ECONNRESET", "CERT_HAS_EXPIRED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_SSL_WRONG_VERSION_NUMBER", "ERR_SOCKET_CONNECTION_TIMEOUT", "ENETUNREACH", "EHOSTUNREACH",
  "CredentialsProviderError", "TimeoutError", "NetworkingError",
]);

function safeS3Diagnostic(error) {
  const pending = [error];
  const seen = new Set();
  let status;
  let code;
  let errorType;
  while (pending.length && seen.size < 8) {
    const item = pending.shift();
    if (!item || (typeof item !== "object" && typeof item !== "function") || seen.has(item)) continue;
    seen.add(item);
    if (errorType === undefined && ["Error", "TypeError", "TimeoutError", "NetworkingError", "CredentialsProviderError"].includes(item.name)) errorType = item.name;
    const candidateStatus = item.$metadata?.httpStatusCode ?? item.statusCode ?? item.status;
    if (status === undefined && Number.isInteger(candidateStatus) && candidateStatus >= 100 && candidateStatus <= 599) status = candidateStatus;
    for (const candidate of [item.Code, item.code, item.name]) {
      if (typeof candidate === "string" && SAFE_CODES.has(candidate)) { code ??= candidate; break; }
    }
    pending.push(item.cause, item.originalError, ...(Array.isArray(item.errors) ? item.errors.slice(0, 4) : []));
  }
  let category = "unknown";
  if (["ENOTFOUND", "EAI_AGAIN"].includes(code)) category = "dns";
  else if (["ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH"].includes(code)) category = "tcp";
  else if (["ETIMEDOUT", "ERR_SOCKET_CONNECTION_TIMEOUT", "TimeoutError"].includes(code ?? errorType)) category = "timeout";
  else if (["CERT_HAS_EXPIRED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "ERR_TLS_CERT_ALTNAME_INVALID", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_SSL_WRONG_VERSION_NUMBER"].includes(code)) category = "tls";
  else if (["InvalidAccessKeyId", "CredentialsProviderError"].includes(code ?? errorType) || status === 401) category = "authentication";
  else if (["AccessDenied"].includes(code) || status === 403) category = "authorization";
  else if (["SignatureDoesNotMatch"].includes(code)) category = "signature";
  else if (["AuthorizationHeaderMalformed", "PermanentRedirect"].includes(code)) category = "region";
  else if (["NoSuchBucket", "NotFound"].includes(code) || status === 404) category = "endpoint";
  const fields = [`category=${category}`];
  if (status !== undefined) fields.push(`http=${status}`);
  if (code) fields.push(`code=${code}`);
  if (!code && errorType) fields.push(`type=${errorType}`);
  return fields.join(" ");
}

async function initializeLocalS3(env = process.env) {
  assertLocalIntegrationTestTarget(env);
  const client = new S3Client({
    endpoint: env.TWO_TEST_S3_ENDPOINT,
    region: env.TWO_TEST_S3_REGION,
    forcePathStyle: true,
    credentials: { accessKeyId: env.TWO_TEST_S3_ACCESS_KEY_ID, secretAccessKey: env.TWO_TEST_S3_SECRET_ACCESS_KEY },
  });
  let stage = "head_bucket";
  try {
    let exists = false;
    try { await client.send(new HeadBucketCommand({ Bucket: LOCAL_INTEGRATION_S3.bucket })); exists = true; }
    catch (error) {
      const status = error?.$metadata?.httpStatusCode;
      const code = error?.Code ?? error?.name;
      if (status !== 404 && code !== "NotFound" && code !== "NoSuchBucket") throw error;
    }
    if (!exists) {
      stage = "create_bucket";
      await client.send(new CreateBucketCommand({ Bucket: LOCAL_INTEGRATION_S3.bucket }));
    }
    stage = "configure_cors";
    await client.send(new PutBucketCorsCommand({
      Bucket: LOCAL_INTEGRATION_S3.bucket,
      CORSConfiguration: { CORSRules: [{
        AllowedOrigins: ["https://two.test:13443"],
        AllowedMethods: ["POST", "GET", "PUT", "HEAD"],
        AllowedHeaders: ["*"],
        ExposeHeaders: ["ETag"],
        MaxAgeSeconds: 300,
      }] },
    }));
    console.info(`[LOCAL_S3_INIT] PASS bucket=${LOCAL_INTEGRATION_S3.bucket} cors=local-app-origin`);
  } catch (error) {
    console.error(`[LOCAL_S3_INIT] FAIL stage=${stage} ${safeS3Diagnostic(error)}; provider details suppressed.`);
    throw new Error("Local S3 test bucket setup failed.");
  } finally { client.destroy(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { await initializeLocalS3(); }
  catch { process.exitCode = 1; }
}

export { initializeLocalS3 };
