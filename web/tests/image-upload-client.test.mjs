import assert from "node:assert/strict";
import test from "node:test";
import { imageContentType } from "../src/lib/image-upload-client.mjs";

test("image upload selects supported MIME types and falls back to iPhone filename extensions", () => {
  assert.equal(imageContentType({ type: "image/jpeg", name: "photo.jpg" }), "image/jpeg");
  assert.equal(imageContentType({ type: "", name: "IMG_001.HEIC" }), "image/heic");
  assert.equal(imageContentType({ type: "application/octet-stream", name: "IMG_002.heif" }), "image/heif");
  assert.equal(imageContentType({ type: "", name: "photo.jpeg" }), "image/jpeg");
  assert.equal(imageContentType({ type: "", name: "photo.svg" }), null);
});
