import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import sharp from "sharp";

const enabled = process.env.TWO_ENABLE_S3_INTEGRATION_TESTS === "1";

function parseAllowlist(raw) {
  if (!raw) throw new Error("TWO_TEST_S3_ALLOWLIST must explicitly list the dedicated test bucket.");
  let list;
  try { list = JSON.parse(raw); } catch { throw new Error("TWO_TEST_S3_ALLOWLIST must be valid JSON."); }
  if (!Array.isArray(list) || list.length === 0 || list.some((item) => !item || typeof item.endpoint !== "string" || typeof item.region !== "string" || typeof item.bucket !== "string")) throw new Error("TWO_TEST_S3_ALLOWLIST has an invalid format.");
  return list;
}

test("Timeweb S3 integration: private image lifecycle and idempotent deletion", {
  skip: !enabled && "Set TWO_ENABLE_S3_INTEGRATION_TESTS=1 with an allowlisted, private two-test bucket to run this test.",
}, async () => {
  const endpointText = process.env.TWO_TEST_S3_ENDPOINT;
  const region = process.env.TWO_TEST_S3_REGION;
  const bucket = process.env.TWO_TEST_S3_BUCKET;
  const accessKeyId = process.env.TWO_TEST_S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.TWO_TEST_S3_SECRET_ACCESS_KEY;
  if (!endpointText || !region || !bucket || !accessKeyId || !secretAccessKey) throw new Error("All TWO_TEST_S3_* credentials and target settings are required.");
  let endpoint;
  try { endpoint = new URL(endpointText); } catch { throw new Error("TWO_TEST_S3_ENDPOINT must be a URL."); }
  if (endpoint.protocol !== "https:" || endpoint.origin !== "https://s3.twcstorage.ru" || endpoint.username || endpoint.password || (endpoint.pathname !== "/" && endpoint.pathname !== "") || endpoint.search || endpoint.hash || region !== "ru-1") throw new Error("S3 integration tests only accept the approved HTTPS Timeweb endpoint and region.");
  if (!/^two-test-[a-z0-9](?:[a-z0-9.-]{1,61}[a-z0-9])$/u.test(bucket)) throw new Error("TWO_TEST_S3_BUCKET must be a dedicated two-test-* bucket.");
  if (process.env.S3_BUCKET && bucket === process.env.S3_BUCKET) throw new Error("The test bucket must not match the configured application bucket.");
  const allowlist = parseAllowlist(process.env.TWO_TEST_S3_ALLOWLIST);
  if (!allowlist.some((item) => item.endpoint === endpoint.origin && item.region === region && item.bucket === bucket)) throw new Error("The exact S3 test target is not in TWO_TEST_S3_ALLOWLIST.");

  const client = new S3Client({ endpoint: endpoint.origin, region, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey } });
  const key = `integration/${randomUUID()}.png`;
  const imageA = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#345" } }).png().toBuffer();
  const imageB = await sharp({ create: { width: 3, height: 2, channels: 3, background: "#678" } }).png().toBuffer();
  let uploaded = false;
  try {
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: imageA, ContentType: "image/png", CacheControl: "private, no-store" }));
    uploaded = true;
    const first = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    assert.equal(first.ContentType, "image/png");
    const firstBytes = Buffer.concat(await Array.fromAsync(first.Body));
    assert.deepEqual(firstBytes, imageA);

    await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: imageB, ContentType: "image/png", CacheControl: "private, no-store" }));
    const replaced = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    assert.deepEqual(Buffer.concat(await Array.fromAsync(replaced.Body)), imageB);

    const anonymous = await fetch(new URL(`/${encodeURIComponent(bucket)}/${key.split("/").map(encodeURIComponent).join("/")}`, endpoint.origin), { redirect: "manual" });
    assert.ok(anonymous.status === 401 || anonymous.status === 403 || anonymous.status === 404, "the object must not be anonymously readable from the bucket");

    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    uploaded = false;
    await assert.rejects(client.send(new HeadObjectCommand({ Bucket: bucket, Key: key })));
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    throw new Error("The S3 integration operation failed; inspect the provider result in the secured test environment.");
  } finally {
    if (uploaded) {
      try { await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })); } catch { /* Cleanup can be retried after the test without exposing provider details. */ }
    }
    client.destroy();
  }
});
