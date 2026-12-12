export const MAX_TRIP_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const TRIP_ATTACHMENT_TYPES = new Set([
  "application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif",
]);

const heifBrands = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);

export function detectTripAttachmentType(bytes, declaredType = "") {
  if (!Buffer.isBuffer(bytes) || bytes.length < 8) return null;
  let detected = null;
  if (bytes.subarray(0, 5).toString("ascii") === "%PDF-") detected = "application/pdf";
  else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) detected = "image/jpeg";
  else if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) detected = "image/png";
  else if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") detected = "image/webp";
  else if (bytes.subarray(4, 8).toString("ascii") === "ftyp") {
    const boxSize = Math.min(bytes.length, Math.max(16, bytes.readUInt32BE(0)));
    for (let offset = 8; offset + 4 <= boxSize; offset += 4) {
      if (heifBrands.has(bytes.subarray(offset, offset + 4).toString("ascii"))) {
        detected = ["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"].includes(bytes.subarray(offset, offset + 4).toString("ascii")) ? "image/heic" : "image/heif";
        break;
      }
    }
  }
  if (!detected || !TRIP_ATTACHMENT_TYPES.has(detected)) return null;
  const declared = declaredType === "image/jpg" ? "image/jpeg" : declaredType.toLowerCase();
  if (declared && declared !== "application/octet-stream" && declared !== detected) return null;
  return detected;
}

export function sanitizeTripAttachmentName(value) {
  if (typeof value !== "string") return "Вложение";
  const base = value.replaceAll("\\", "/").split("/").at(-1) ?? "";
  const clean = base.normalize("NFC").replace(/[\u0000-\u001f\u007f]/gu, "").replace(/[<>:"|?*]/gu, "_").trim().slice(0, 240);
  return clean || "Вложение";
}
