import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const storage = await readFile(new URL("../src/lib/object-storage.ts", import.meta.url), "utf8");

test("presigned upload is short-lived, key-bound, size-bounded, and content-type constrained", () => {
  assert.match(storage, /Expires: MAX_UPLOAD_SECONDS/u);
  assert.match(storage, /const MAX_UPLOAD_SECONDS = 300/u);
  assert.match(storage, /\["content-length-range", 1, maxBytes\]/u);
  assert.match(storage, /\["eq", "\$Content-Type", contentType\]/u);
  assert.match(storage, /\["eq", "\$key", key\]/u);
  assert.doesNotMatch(storage, /ACL:\s*["']public-read/u);
});

test("caller-specific image upload ceilings are applied both to presigned forms and server validation", async () => {
  const avatar = await readFile(new URL("../src/app/api/profile/avatar/route.ts", import.meta.url), "utf8");
  const wishlist = await readFile(new URL("../src/app/api/profile/wishlist/image/route.ts", import.meta.url), "utf8");
  assert.match(avatar, /createImageUpload\(key, input\.contentType, MAX_IMAGE_BYTES\)/u);
  assert.match(avatar, /validateAndPromoteImage\(pendingKey, objectKey, MAX_IMAGE_BYTES\)/u);
  assert.match(wishlist, /createImageUpload\(`pending\/wishlists\/\$\{user\.id\}\/\$\{id\}`, input\.contentType, MAX_IMAGE_BYTES\)/u);
  assert.match(wishlist, /validateAndPromoteImage\(pendingKey, objectKey, MAX_IMAGE_BYTES\)/u);
});

test("server validates a bounded ETag-pinned image and stores only re-encoded private bytes", () => {
  assert.match(storage, /HeadObjectCommand/u);
  assert.match(storage, /IfMatch: etag/u);
  assert.match(storage, /Range: `bytes=0-/u);
  assert.match(storage, /readCappedBody\(object\.Body[\s\S]*maxBytes/u);
  assert.match(storage, /normalizeImageBuffer\(input, contentType\)/u);
  assert.match(storage, /Body: normalized\.body/u);
  assert.match(storage, /CacheControl: "private, no-store"/u);
});

test("storage endpoints and bucket settings are fixed and private URLs are short-lived", () => {
  assert.match(storage, /endpoint\.protocol === "https:" && endpoint\.hostname === "s3\.twcstorage\.ru"/u);
  assert.match(storage, /endpoint\.port === "" \|\| endpoint\.port === "443"/u);
  assert.match(storage, /region === "ru-1"/u);
  assert.match(storage, /getSignedUrl\(s3, new GetObjectCommand/u);
  assert.match(storage, /expiresIn = 60/u);
});
