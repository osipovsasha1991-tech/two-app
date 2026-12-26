import assert from "node:assert/strict";
import test from "node:test";
import { imageContentType, photoBatches } from "../src/lib/image-upload-client.mjs";

test("gallery keeps picker order and bounds each batch, not the selection", () => {
  const mb = 1024 * 1024;
  for (const count of [0, 1, 5, 6, 12, 150, 501]) {
    const files = Array.from({ length: count }, (_, id) => ({ id, size: mb }));
    const groups = photoBatches(files);
    assert.equal(groups.length, Math.ceil(count / 5));
    assert.deepEqual(groups.flat(), files);
    assert.ok(groups.every(batch => batch.length <= 5 && batch.length > 0));
  }
  const large = [40, 40, 40, 1, 40, 40, 40].map(size => ({ size: size * mb }));
  const batches = photoBatches(large);
  assert.deepEqual(batches.map(batch => batch.length), [3, 3, 1]);
  assert.deepEqual(batches.flat(), large);
});

test("image upload selects supported MIME types and falls back to iPhone filename extensions", () => {
  assert.equal(imageContentType({ type: "image/jpeg", name: "photo.jpg" }), "image/jpeg");
  assert.equal(imageContentType({ type: "", name: "IMG_001.HEIC" }), "image/heic");
  assert.equal(imageContentType({ type: "application/octet-stream", name: "IMG_002.heif" }), "image/heif");
  assert.equal(imageContentType({ type: "", name: "photo.jpeg" }), "image/jpeg");
  assert.equal(imageContentType({ type: "", name: "photo.svg" }), null);
});
