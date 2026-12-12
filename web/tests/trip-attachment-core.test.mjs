import test from "node:test";
import assert from "node:assert/strict";
import { detectTripAttachmentType, MAX_TRIP_ATTACHMENT_BYTES, sanitizeTripAttachmentName } from "../src/lib/trip-attachment-core.mjs";

test("booking attachments are accepted by inspected file signature, not filename alone", () => {
  assert.equal(detectTripAttachmentType(Buffer.from("%PDF-1.7\n..."), "application/pdf"), "application/pdf");
  assert.equal(detectTripAttachmentType(Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00]), "image/jpeg"), "image/jpeg");
  assert.equal(detectTripAttachmentType(Buffer.from([137,80,78,71,13,10,26,10]), "image/png"), "image/png");
  assert.equal(detectTripAttachmentType(Buffer.from("not a pdf document"), "application/pdf"), null);
  assert.equal(detectTripAttachmentType(Buffer.from("%PDF-1.7\n..."), "image/png"), null);
  assert.equal(MAX_TRIP_ATTACHMENT_BYTES, 20 * 1024 * 1024);
});

test("booking attachment filenames are reduced to a safe display name", () => {
  assert.equal(sanitizeTripAttachmentName("C:\\Users\\me\\билет.pdf"), "билет.pdf");
  assert.equal(sanitizeTripAttachmentName("\r\n"), "Вложение");
});
