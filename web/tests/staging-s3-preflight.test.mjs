import assert from "node:assert/strict";
import { test } from "node:test";
import { DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand, ListBucketsCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { createStagingS3Client, diagnoseS3Error, runStagingS3Preflight } from "../scripts/staging-s3-preflight-core.mjs";

const secretAccessKey = "staging-secret-must-never-be-printed";
function env(overrides = {}) {
  return {
    TWO_DEPLOYMENT_ENV: "staging",
    ALLOW_STAGING_S3_PREFLIGHT: "1",
    STAGING_S3_PREFLIGHT_CONFIRM: "I_UNDERSTAND_THIS_IS_STAGING_ONLY",
    STAGING_S3_BUCKET_SCOPE_CONFIRM: "I_CONFIRMED_NO_READ_WRITE_ON_OTHER_BUCKETS",
    STAGING_S3_ENDPOINT: "https://s3.twcstorage.ru",
    STAGING_S3_REGION: "ru-1",
    STAGING_S3_BUCKET: "two-test-integration",
    STAGING_S3_ACCESS_KEY_ID: "test-key-id",
    STAGING_S3_SECRET_ACCESS_KEY: secretAccessKey,
    ...overrides,
  };
}

function fakeClient({ stagingError, productionStatus = 403, listingStatus = 403, getError, putError, buckets = [] } = {}) {
  const calls = [];
  let body;
  let exists = false;
  return {
    calls,
    async send(command) {
      calls.push(command);
      if (command instanceof HeadBucketCommand) {
        if (command.input.Bucket === "two-test-integration") {
          if (stagingError) throw stagingError;
          return {};
        }
        if (productionStatus === 200) return {};
        throw Object.assign(new Error("private provider endpoint and credentials"), { $metadata: { httpStatusCode: productionStatus } });
      }
      if (command instanceof ListBucketsCommand) {
        if (listingStatus !== 200) throw Object.assign(new Error("hidden list failure"), { $metadata: { httpStatusCode: listingStatus } });
        return { Buckets: buckets.map((Name) => ({ Name })) };
      }
      if (command instanceof PutObjectCommand) {
        assert.equal(command.input.Bucket, "two-test-integration");
        body = Buffer.from(command.input.Body);
        exists = true;
        if (putError) throw new Error("synthetic upload lost response; private detail");
        return {};
      }
      if (command instanceof GetObjectCommand) {
        if (getError) throw new Error("read failure with sensitive detail");
        return { Body: { async transformToByteArray() { return Uint8Array.from(body); } } };
      }
      if (command instanceof HeadObjectCommand) {
        if (exists) return { ContentLength: body.length };
        throw Object.assign(new Error("missing key"), { $metadata: { httpStatusCode: 404 } });
      }
      if (command instanceof DeleteObjectCommand) {
        assert.equal(command.input.Bucket, "two-test-integration");
        exists = false;
        return {};
      }
      throw new Error("Unexpected command");
    },
    destroy() {},
  };
}

test("S3 diagnostics expose only HTTP status, allowlisted normalized codes, and safe categories", () => {
  const cases = [
    ["HTTP 400", Object.assign(new Error("secret body and URL"), { $metadata: { httpStatusCode: 400 } }), { httpStatusCode: 400, code: "UNKNOWN", category: "unknown" }],
    ["HTTP 403", Object.assign(new Error("private response"), { $metadata: { httpStatusCode: 403 } }), { httpStatusCode: 403, code: "UNKNOWN", category: "authorization" }],
    ["HTTP 404", Object.assign(new Error("private response"), { $metadata: { httpStatusCode: 404 } }), { httpStatusCode: 404, code: "UNKNOWN", category: "endpoint" }],
    ["TLS", Object.assign(new Error("secret certificate details"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" }), { httpStatusCode: null, code: "ERR_TLS_CERT_ALTNAME_INVALID", category: "tls" }],
    ["DNS", Object.assign(new Error("key and signed URL"), { code: "ENOTFOUND" }), { httpStatusCode: null, code: "ENOTFOUND", category: "dns" }],
    ["timeout", Object.assign(new Error("private timeout detail"), { code: "ETIMEDOUT" }), { httpStatusCode: null, code: "ETIMEDOUT", category: "timeout" }],
    ["InvalidAccessKeyId", Object.assign(new Error("sensitive response"), { name: "InvalidAccessKeyId", $metadata: { httpStatusCode: 403 } }), { httpStatusCode: 403, code: "InvalidAccessKeyId", category: "authentication" }],
    ["SignatureDoesNotMatch", Object.assign(new Error("sensitive response"), { Code: "SignatureDoesNotMatch", $metadata: { httpStatusCode: 403 } }), { httpStatusCode: 403, code: "SignatureDoesNotMatch", category: "signature" }],
  ];
  for (const [label, error, expected] of cases) assert.deepEqual(diagnoseS3Error(error), expected, label);
  const nested = new AggregateError([Object.assign(new Error("hidden nested credential"), { cause: Object.assign(new Error("secret endpoint"), { code: "ENOTFOUND" }) })], "access key in aggregate message");
  assert.deepEqual(diagnoseS3Error(nested), { httpStatusCode: null, code: "ENOTFOUND", category: "dns" });
  assert.doesNotMatch(JSON.stringify(diagnoseS3Error(nested)), /hidden|secret|credential|access key|endpoint/iu);
  const taintedCode = Object.assign(new Error("signed URL and secret"), { code: "SecretAccessKey=signed-url-token", $metadata: { httpStatusCode: 400 } });
  assert.deepEqual(diagnoseS3Error(taintedCode), { httpStatusCode: 400, code: "UNKNOWN", category: "unknown" });
});

test("Timeweb client pins endpoint, path-style addressing, and SigV4 signing region", async () => {
  const client = createStagingS3Client({ endpoint: "https://s3.twcstorage.ru", region: "ru-1", accessKeyId: "test-key", secretAccessKey: secretAccessKey });
  try {
    const endpoint = await client.config.endpoint();
    assert.equal(await client.config.region(), "ru-1");
    assert.equal(client.config.signingRegion, "ru-1");
    assert.equal(client.config.forcePathStyle, true);
    assert.equal(endpoint.protocol, "https:");
    assert.equal(endpoint.hostname, "s3.twcstorage.ru");
    assert.ok(client.config.httpAuthSchemes.some(({ schemeId }) => schemeId === "aws.auth#sigv4"));
  } finally {
    client.destroy();
  }
});

test("staging HeadBucket failure prints safe diagnosis and skips all later operations", async () => {
  const cases = [
    [Object.assign(new Error("private HTTP response"), { $metadata: { httpStatusCode: 400 } }), "HTTP 400; code UNKNOWN; category unknown"],
    [Object.assign(new Error("private HTTP response"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } }), "HTTP 403; code AccessDenied; category authorization"],
    [Object.assign(new Error("private HTTP response"), { name: "NoSuchBucket", $metadata: { httpStatusCode: 404 } }), "HTTP 404; code NoSuchBucket; category endpoint"],
    [Object.assign(new Error("private TLS detail"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" }), "HTTP unavailable; code ERR_TLS_CERT_ALTNAME_INVALID; category tls"],
    [new AggregateError([Object.assign(new Error("secret network detail"), { code: "ENOTFOUND" })], "secret aggregate"), "HTTP unavailable; code ENOTFOUND; category dns"],
    [Object.assign(new Error("secret timeout detail"), { code: "ETIMEDOUT" }), "HTTP unavailable; code ETIMEDOUT; category timeout"],
    [Object.assign(new Error("secret authentication detail"), { name: "InvalidAccessKeyId", $metadata: { httpStatusCode: 403 } }), "HTTP 403; code InvalidAccessKeyId; category authentication"],
    [Object.assign(new Error("secret signature detail"), { name: "SignatureDoesNotMatch", $metadata: { httpStatusCode: 403 } }), "HTTP 403; code SignatureDoesNotMatch; category signature"],
  ];
  for (const [stagingError, expected] of cases) {
    const client = fakeClient({ stagingError });
    const { result, output } = await run("isolation", client);
    assert.equal(result.stages[1].status, "FAIL");
    assert.ok(output.some((line) => line.includes(expected)));
    assert.ok(result.stages.slice(2).every(({ status }) => status === "SKIPPED"));
    assert.doesNotMatch(output.join("\n"), /private HTTP response|private TLS|secret|access key|signed URL/iu);
  }
});

async function run(mode, client, settings = {}) {
  const output = [];
  const result = await runStagingS3Preflight({
    mode,
    env: env(settings),
    output: (line) => output.push(line),
    createClient: () => client,
  });
  return { result, output, client };
}

test("read-only isolation accepts only explicit HTTP 403 for two-photos and skips denied listing", async () => {
  const client = fakeClient();
  const { result, output } = await run("isolation", client);
  assert.equal(result.ok, true);
  assert.deepEqual(result.stages.map(({ status }) => status), ["PASS", "PASS", "PASS", "SKIPPED", "SKIPPED", "SKIPPED", "SKIPPED", "SKIPPED", "SKIPPED"]);
  assert.ok(client.calls.every((command) => command instanceof HeadBucketCommand || command instanceof ListBucketsCommand));
  assert.ok(!output.join("\n").includes(secretAccessKey));
});

test("network errors and 404 do not count as proof of production-bucket denial", async () => {
  for (const productionStatus of [null, 404]) {
    const client = fakeClient({ productionStatus });
    const { result } = await run("roundtrip", client, { ALLOW_STAGING_S3_WRITE: "1", STAGING_S3_WRITE_CONFIRM: "I_CONFIRM_ONE_SYNTHETIC_OBJECT_IN_TWO_TEST_INTEGRATION" });
    assert.equal(result.ok, false);
    assert.equal(result.stages[2].status, "FAIL");
    assert.equal(client.calls.some((command) => command instanceof PutObjectCommand), false);
  }
});

test("a successful response from two-photos blocks writes; visible names warn after panel confirmation", async () => {
  const accessibleProduction = fakeClient({ productionStatus: 200 });
  const first = await run("roundtrip", accessibleProduction, { ALLOW_STAGING_S3_WRITE: "1", STAGING_S3_WRITE_CONFIRM: "I_CONFIRM_ONE_SYNTHETIC_OBJECT_IN_TWO_TEST_INTEGRATION" });
  assert.equal(first.result.stages[2].status, "FAIL");
  assert.equal(accessibleProduction.calls.some((command) => command instanceof PutObjectCommand), false);

  const broadListing = fakeClient({ productionStatus: 403, listingStatus: 200, buckets: ["two-test-integration", "two-photos"] });
  const second = await run("roundtrip", broadListing, { ALLOW_STAGING_S3_WRITE: "1", STAGING_S3_WRITE_CONFIRM: "I_CONFIRM_ONE_SYNTHETIC_OBJECT_IN_TWO_TEST_INTEGRATION" });
  assert.equal(second.result.stages[3].status, "WARN");
  assert.equal(second.result.ok, true);
  assert.equal(broadListing.calls.some((command) => command instanceof PutObjectCommand), true);
  assert.ok(broadListing.calls.filter((command) => command instanceof PutObjectCommand || command instanceof GetObjectCommand || command instanceof DeleteObjectCommand).every((command) => command.input.Bucket === "two-test-integration"));
  assert.doesNotMatch(second.output.join("\n"), /two-photos|two-test-integration/iu);
});

test("visible bucket names cannot be downgraded without the explicit Timeweb permission confirmation", async () => {
  const client = fakeClient({ productionStatus: 403, listingStatus: 200, buckets: ["two-test-integration", "other-private-bucket"] });
  const { result } = await run("roundtrip", client, {
    STAGING_S3_BUCKET_SCOPE_CONFIRM: "",
    ALLOW_STAGING_S3_WRITE: "1",
    STAGING_S3_WRITE_CONFIRM: "I_CONFIRM_ONE_SYNTHETIC_OBJECT_IN_TWO_TEST_INTEGRATION",
  });
  assert.equal(result.stages[0].status, "FAIL");
  assert.equal(client.calls.length, 0);
});

test("synthetic roundtrip writes, reads, hashes, deletes and verifies only in staging", async () => {
  const client = fakeClient();
  const settings = { ALLOW_STAGING_S3_WRITE: "1", STAGING_S3_WRITE_CONFIRM: "I_CONFIRM_ONE_SYNTHETIC_OBJECT_IN_TWO_TEST_INTEGRATION" };
  const { result, output } = await run("roundtrip", client, settings);
  assert.equal(result.ok, true);
  assert.deepEqual(result.stages.map(({ status }) => status), ["PASS", "PASS", "PASS", "SKIPPED", "PASS", "PASS", "PASS", "PASS", "PASS"]);
  const writes = client.calls.filter((command) => command instanceof PutObjectCommand || command instanceof DeleteObjectCommand || command instanceof GetObjectCommand);
  assert.ok(writes.length > 0);
  assert.ok(writes.every((command) => command.input.Bucket === "two-test-integration"));
  assert.ok(client.calls.filter((command) => command instanceof HeadBucketCommand).some((command) => command.input.Bucket === "two-photos"));
  assert.ok(client.calls.every((command) => !("Key" in command.input) || command.input.Bucket === "two-test-integration"));
  assert.doesNotMatch(output.join("\n"), /staging-secret|operator-preflight\/|private provider|hidden list/iu);
});

test("ambiguous failed upload cleans only its unique staging key and verifies absence", async () => {
  const client = fakeClient({ putError: true });
  const settings = { ALLOW_STAGING_S3_WRITE: "1", STAGING_S3_WRITE_CONFIRM: "I_CONFIRM_ONE_SYNTHETIC_OBJECT_IN_TWO_TEST_INTEGRATION" };
  const { result, output } = await run("roundtrip", client, settings);
  assert.equal(result.ok, false);
  assert.equal(result.stages[4].status, "FAIL");
  assert.equal(result.stages[7].status, "PASS");
  assert.equal(result.stages[8].status, "PASS");
  const deletes = client.calls.filter((command) => command instanceof DeleteObjectCommand);
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].input.Bucket, "two-test-integration");
  assert.doesNotMatch(output.join("\n"), /operator-preflight\//u);
});

test("write mode requires a second exact confirmation and generic production S3 settings are rejected before calls", async () => {
  const client = fakeClient();
  const missingWriteConsent = await run("roundtrip", client);
  assert.equal(missingWriteConsent.result.stages[0].status, "FAIL");
  assert.equal(client.calls.length, 0);

  const missingScopeConfirmation = await run("isolation", client, { STAGING_S3_BUCKET_SCOPE_CONFIRM: "" });
  assert.equal(missingScopeConfirmation.result.stages[0].status, "FAIL");
  assert.equal(client.calls.length, 0);

  const genericConfig = await run("isolation", client, { S3_BUCKET: "two-photos" });
  assert.equal(genericConfig.result.stages[0].status, "FAIL");
  assert.equal(client.calls.length, 0);
});

test("operator PowerShell script secures credentials, requires both confirmations, and restores process variables", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../scripts/check-staging-s3.ps1", import.meta.url), "utf8");
  assert.match(source, /Read-Host \$Prompt -AsSecureString/u);
  assert.match(source, /Set-SecretEnvironmentFromPrompt 'STAGING_S3_ACCESS_KEY_ID' 'Access Key for two-stage-storage'/u);
  assert.match(source, /Set-SecretEnvironmentFromPrompt 'STAGING_S3_SECRET_ACCESS_KEY' 'Secret Key for two-stage-storage'/u);
  assert.match(source, /CONFIRM_TWO_STAGE_STORAGE_USER_ONLY_NOT_PRODUCTION_OR_ADMIN/u);
  assert.match(source, /I_CONFIRMED_NO_READ_WRITE_ON_OTHER_BUCKETS/u);
  assert.match(source, /storage:staging:isolation/u);
  assert.match(source, /WRITE_ONE_SYNTHETIC_OBJECT_TO_TWO_TEST_INTEGRATION/u);
  assert.match(source, /storage:staging:preflight/u);
  assert.match(source, /Set-ProcessEnvironmentValue 'STAGING_S3_BUCKET' 'two-test-integration'/u);
  assert.match(source, /finally\s*\{[\s\S]*originalProcessEnvironment/u);
  assert.doesNotMatch(source, /STAGING_S3_BUCKET' 'two-photos|\.env\.local|Read-Host ['"].*(?:Access|Secret) Key/iu);
});
