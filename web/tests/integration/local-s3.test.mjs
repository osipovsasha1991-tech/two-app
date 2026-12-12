import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand,
  PutObjectCommand, S3Client,
} from "@aws-sdk/client-s3";
import sharp from "sharp";
import { normalizeImageBuffer } from "../../src/lib/image-validation.mjs";
import { assertLocalIntegrationTestTarget, LOCAL_INTEGRATION_S3 } from "../../src/lib/local-integration-config-core.mjs";

const enabled = process.env.TWO_ENABLE_LOCAL_S3_INTEGRATION_TESTS === "1";

async function bytes(body) { return Buffer.concat(await Array.fromAsync(body)); }

test("local S3 integration: Node 22 image formats, thumbnails source bytes, PDF, access and outage", {
  skip: !enabled && "Run only in the isolated Docker Compose local S3 environment.",
}, async () => {
  assertLocalIntegrationTestTarget(process.env);
  assert.equal(process.env.TWO_TEST_S3_BUCKET, LOCAL_INTEGRATION_S3.bucket);
  const client = new S3Client({ endpoint: LOCAL_INTEGRATION_S3.endpoint, region: LOCAL_INTEGRATION_S3.region,
    forcePathStyle: true, requestChecksumCalculation: "WHEN_REQUIRED",
    credentials: { accessKeyId: process.env.TWO_TEST_S3_ACCESS_KEY_ID, secretAccessKey: process.env.TWO_TEST_S3_SECRET_ACCESS_KEY } });
  const createdKeys = new Set();
  const putGetDelete = async (body, contentType, label) => {
    const key = `integration/${randomUUID()}-${label}`;
    try {
      await client.send(new PutObjectCommand({ Bucket: LOCAL_INTEGRATION_S3.bucket, Key: key, Body: body, ContentType: contentType, CacheControl: "private, no-store" }));
      createdKeys.add(key);
      const read = await client.send(new GetObjectCommand({ Bucket: LOCAL_INTEGRATION_S3.bucket, Key: key }));
      assert.equal(read.ContentType, contentType);
      assert.deepEqual(await bytes(read.Body), body);
      const replacement = Buffer.concat([body, Buffer.from("\nTWO synthetic replacement", "ascii")]);
      await client.send(new PutObjectCommand({ Bucket: LOCAL_INTEGRATION_S3.bucket, Key: key, Body: replacement, ContentType: contentType, CacheControl: "private, no-store" }));
      const replaced = await client.send(new GetObjectCommand({ Bucket: LOCAL_INTEGRATION_S3.bucket, Key: key }));
      assert.equal(replaced.ContentType, contentType);
      assert.deepEqual(await bytes(replaced.Body), replacement);
      const anonymous = await fetch(`${LOCAL_INTEGRATION_S3.endpoint}/${LOCAL_INTEGRATION_S3.bucket}/${key}`, { redirect: "manual" });
      assert.ok([401, 403, 404].includes(anonymous.status), "objects must remain private without credentials");
      await client.send(new DeleteObjectCommand({ Bucket: LOCAL_INTEGRATION_S3.bucket, Key: key }));
      createdKeys.delete(key);
      await assert.rejects(client.send(new HeadObjectCommand({ Bucket: LOCAL_INTEGRATION_S3.bucket, Key: key })));
    } catch (error) {
      if (error instanceof assert.AssertionError) throw error;
      throw new Error(`Local S3 ${label} lifecycle failed; provider details suppressed.`);
    }
  };

  try {
    await client.send(new HeadBucketCommand({ Bucket: LOCAL_INTEGRATION_S3.bucket }));
    const generated = [
      [await sharp({ create: { width: 40, height: 24, channels: 3, background: "#456" } }).jpeg().toBuffer(), "image/jpeg"],
      [await sharp({ create: { width: 40, height: 24, channels: 3, background: "#456" } }).png().toBuffer(), "image/png"],
      [await sharp({ create: { width: 40, height: 24, channels: 3, background: "#456" } }).webp().toBuffer(), "image/webp"],
    ];
    const samples = [
      ["basic-8bit-srgb.heic", "image/heic"],
      ["generic-mif1-brand.heif", "image/heif"],
      ["orientation-6.heic", "image/heic"],
    ];
    for (const [source, declaredType] of generated) {
      const normalized = await normalizeImageBuffer(source, declaredType);
      assert.ok(normalized?.body.length, `${declaredType} should decode in Linux Node.js 22`);
      await putGetDelete(normalized.body, normalized.contentType, declaredType.slice(6));
      const thumb = await sharp(normalized.body).resize(320, 320, { fit: "inside", withoutEnlargement: true }).webp().toBuffer();
      assert.ok((await sharp(thumb).metadata()).width <= 320);
    }
    for (const [file, declaredType] of samples) {
      const original = await readFile(new URL(`../fixtures/heic/${file}`, import.meta.url));
      const normalized = await normalizeImageBuffer(original, declaredType);
      assert.ok(normalized?.body.length, `${file} should decode in Linux Node.js 22`);
      assert.equal(normalized.contentType, "image/jpeg");
      await putGetDelete(normalized.body, normalized.contentType, file);
    }
    const pdf = Buffer.from("%PDF-1.4\n% TWO local synthetic attachment\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n", "ascii");
    await putGetDelete(pdf, "application/pdf", "synthetic.pdf");

    const unavailable = new S3Client({ endpoint: "http://127.0.0.1:1", region: "us-east-1", forcePathStyle: true,
      credentials: { accessKeyId: "local-test-key-00000000", secretAccessKey: "local-test-secret-not-a-credential" }, requestHandler: undefined });
    try { await assert.rejects(unavailable.send(new HeadBucketCommand({ Bucket: "unreachable" }))); }
    finally { unavailable.destroy(); }
  } finally {
    for (const key of createdKeys) {
      try { await client.send(new DeleteObjectCommand({ Bucket: LOCAL_INTEGRATION_S3.bucket, Key: key })); } catch { /* local disposable volume only */ }
    }
    client.destroy();
  }
});
