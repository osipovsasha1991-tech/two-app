import sharp from "sharp";

export const MAX_IMAGE_PIXELS = 24_000_000;
export const MAX_IMAGE_DIMENSION = 8_000;

const formats = new Map([
  ["image/jpeg", "jpeg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);

/**
 * Fully decode and re-encode uploaded image bytes, stripping metadata and
 * rejecting MIME spoofing, animated files, and decompression bombs.
 * @param {Buffer} input
 * @param {string} declaredType
 * @returns {Promise<{ body: Buffer, contentType: "image/jpeg" | "image/png" | "image/webp" } | null>}
 */
export async function normalizeImageBuffer(input, declaredType) {
  const expectedFormat = formats.get(declaredType);
  if (!expectedFormat || input.length === 0 || input.length > 10 * 1024 * 1024) return null;

  let metadata;
  try {
    metadata = await sharp(input, { failOn: "error", limitInputPixels: MAX_IMAGE_PIXELS, sequentialRead: true }).metadata();
  } catch {
    return null;
  }
  if (metadata.format !== expectedFormat || !metadata.width || !metadata.height ||
      metadata.width > MAX_IMAGE_DIMENSION || metadata.height > MAX_IMAGE_DIMENSION ||
      metadata.width * metadata.height > MAX_IMAGE_PIXELS || (metadata.pages ?? 1) > 1) return null;

  try {
    const image = sharp(input, { failOn: "error", limitInputPixels: MAX_IMAGE_PIXELS, sequentialRead: true }).rotate();
    const body = expectedFormat === "jpeg"
      ? await image.jpeg({ quality: 85, mozjpeg: true }).toBuffer()
      : expectedFormat === "png"
        ? await image.png({ compressionLevel: 9 }).toBuffer()
        : await image.webp({ quality: 85, effort: 4 }).toBuffer();
    if (body.length < 1 || body.length > 10 * 1024 * 1024) return null;
    return { body, contentType: /** @type {"image/jpeg" | "image/png" | "image/webp"} */ (declaredType) };
  } catch {
    return null;
  }
}
