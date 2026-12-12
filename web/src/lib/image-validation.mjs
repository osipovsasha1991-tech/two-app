import sharp from "sharp";
import exifr from "exifr";
import heifModule from "libheif-js/wasm-bundle.js";

export const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
export const MAX_NORMALIZED_IMAGE_BYTES = 40 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 50_000_000;
export const MAX_IMAGE_DIMENSION = 10_000;

const rasterFormats = new Map([
  ["image/jpeg", "jpeg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);
const heifTypes = new Set(["image/heic", "image/heif"]);
const heifBrands = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);
const heifLogPrefixes = new Set(["Could not create HEIF context", "Could not parse HEIF file", "Error loading image ids", "No images found", "Could not get image data for id", "Decoding image failed"]);
const heif = heifModule.default ?? heifModule;

// libheif-js can allocate a large RGBA surface. Serialize HEIF work per process so
// several 48 MP uploads cannot multiply that peak memory use at once.
let heifQueue = Promise.resolve();
function serializeHeif(task) {
  const pending = heifQueue.then(task, task);
  heifQueue = pending.then(() => undefined, () => undefined);
  return pending;
}

function hasHeifFileType(input) {
  if (input.length < 16 || input.toString("ascii", 4, 8) !== "ftyp") return false;
  const declaredBoxSize = input.readUInt32BE(0);
  const boxSize = Math.min(input.length, declaredBoxSize >= 16 ? declaredBoxSize : input.length);
  for (let offset = 8; offset + 4 <= boxSize; offset += 4) {
    if (heifBrands.has(input.toString("ascii", offset, offset + 4))) return true;
  }
  return false;
}

function validDimensions(width, height) {
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0
    && width <= MAX_IMAGE_DIMENSION && height <= MAX_IMAGE_DIMENSION
    && width * height <= MAX_IMAGE_PIXELS;
}

async function extractCaptureDate(exif) {
  if (!exif || exif.length < 6) return null;
  try {
    const header = exif.subarray(0, 6).toString("binary");
    const payload = header === "Exif\0\0" ? exif.subarray(6) : exif;
    // Explicitly pick only capture-date tags. GPS and other EXIF values are never read.
    const tags = await exifr.parse(payload, {
      pick: ["DateTimeOriginal", "CreateDate", "OffsetTimeOriginal"],
      translateValues: false,
    });
    const value = tags?.DateTimeOriginal ?? tags?.CreateDate;
    if (value instanceof Date && Number.isFinite(value.getTime())) {
      // EXIF DateTimeOriginal is a wall-clock value. Some exifr/Node combinations
      // materialize it in the process timezone, so rebuild it from local parts
      // before applying the file's explicit offset. The result is host-TZ stable.
      const date = new Date(Date.UTC(
        value.getFullYear(), value.getMonth(), value.getDate(),
        value.getHours(), value.getMinutes(), value.getSeconds(), value.getMilliseconds(),
      ));
      const offset = typeof tags.OffsetTimeOriginal === "string" ? /^([+-])(\d{2}):(\d{2})$/u.exec(tags.OffsetTimeOriginal) : null;
      if (offset) {
        const signedMinutes = (offset[1] === "+" ? 1 : -1) * (Number(offset[2]) * 60 + Number(offset[3]));
        date.setUTCMinutes(date.getUTCMinutes() - signedMinutes);
      }
      return date.toISOString();
    }
    if (typeof value === "string") {
      const match = /^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/u.exec(value.trim());
      if (!match) return null;
      const [, year, month, day, hour, minute, second, fraction = "0"] = match;
      const millis = Number(`0.${fraction}`) * 1000;
      const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second), Math.floor(millis)));
      const offset = typeof tags.OffsetTimeOriginal === "string" ? /^([+-])(\d{2}):(\d{2})$/u.exec(tags.OffsetTimeOriginal) : null;
      if (offset) {
        const signedMinutes = (offset[1] === "+" ? 1 : -1) * (Number(offset[2]) * 60 + Number(offset[3]));
        date.setUTCMinutes(date.getUTCMinutes() - signedMinutes);
      }
      return Number.isFinite(date.getTime()) ? date.toISOString() : null;
    }
  } catch {
    // Invalid/unsupported EXIF does not invalidate a successfully decoded image.
  }
  return null;
}

function decodeHeifWithoutVendorLogs(input) {
  // libheif-js logs parse failures with internal handles and decoder messages.
  // Its decode() call is synchronous; filter only its known log prefixes during
  // that call so unrelated application logs are left untouched.
  const originalLog = console.log;
  console.log = (...args) => {
    if (typeof args[0] === "string" && heifLogPrefixes.has(args[0])) return;
    originalLog(...args);
  };
  const decoder = new heif.HeifDecoder();
  try { return { decoder, images: decoder.decode(input) }; }
  finally { console.log = originalLog; }
}

function releaseHeifDecode({ decoder, images }) {
  if (Array.isArray(images)) for (const image of images) image?.free?.();
  if (decoder?.decoder) {
    heif.heif_context_free(decoder.decoder);
    decoder.decoder = null;
  }
}

function displayHeif(image, width, height) {
  const result = heif.heif_js_decode_image2(
    image.handle, heif.heif_colorspace.heif_colorspace_RGB, heif.heif_chroma.heif_chroma_interleaved_RGBA,
  );
  if (!result) throw new Error("HEIF decode failed");
  if (result.code || !Array.isArray(result.channels)) {
    if (result.image) heif.heif_image_release(result.image);
    throw new Error("HEIF decode failed");
  }
  const channel = result.channels.find((item) => item.id === heif.heif_channel.heif_channel_interleaved);
  if (!channel || channel.width !== width || channel.height !== height || !channel.data || channel.stride < width * 4) {
    if (result.image) heif.heif_image_release(result.image);
    throw new Error("HEIF decode failed");
  }
  const data = new Uint8Array(width * height * 4);
  try {
    if (channel.stride === width * 4) data.set(channel.data);
    else for (let row = 0; row < height; row += 1) data.set(channel.data.subarray(row * channel.stride, row * channel.stride + width * 4), row * width * 4);
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  } finally {
    if (result.image) heif.heif_image_release(result.image);
  }
}

async function normalizeHeif(input, metadata) {
  if (!hasHeifFileType(input) || metadata.format !== "heif" || !validDimensions(metadata.width, metadata.height) || (metadata.pages ?? 1) !== 1) return null;
  const decoded = decodeHeifWithoutVendorLogs(input);
  try {
    const images = decoded.images;
    if (!Array.isArray(images) || images.length !== 1) return null;
    const image = images[0];
    const width = image.get_width();
    const height = image.get_height();
    if (!validDimensions(width, height)) return null;
    const pixels = displayHeif(image, width, height);
    const body = await sharp(pixels, { raw: { width, height, channels: 4 }, limitInputPixels: MAX_IMAGE_PIXELS, sequentialRead: true })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer();
    if (body.length < 1 || body.length > MAX_NORMALIZED_IMAGE_BYTES) return null;
    return { body, contentType: "image/jpeg", takenAt: await extractCaptureDate(metadata.exif) };
  } finally { releaseHeifDecode(decoded); }
}

/**
 * Fully decode and re-encode uploaded image bytes, stripping metadata and
 * rejecting MIME spoofing, animated files, and decompression bombs.
 * HEIC/HEIF inputs are decoded by libheif-js and stored as normalized JPEG.
 * @param {Buffer} input
 * @param {string} declaredType
 * @returns {Promise<{ body: Buffer, contentType: "image/jpeg" | "image/png" | "image/webp", takenAt: string | null } | null>}
 */
export async function normalizeImageBuffer(input, declaredType) {
  const expectedFormat = rasterFormats.get(declaredType);
  const isHeif = heifTypes.has(declaredType);
  if ((!expectedFormat && !isHeif) || !Buffer.isBuffer(input) || input.length === 0 || input.length > MAX_IMAGE_BYTES) return null;

  let metadata;
  try {
    metadata = await sharp(input, { failOn: "error", limitInputPixels: MAX_IMAGE_PIXELS, sequentialRead: true }).metadata();
  } catch {
    return null;
  }
  if (!metadata.width || !metadata.height || !validDimensions(metadata.width, metadata.height) || (metadata.pages ?? 1) > 1) return null;
  if (isHeif) {
    try { return await serializeHeif(() => normalizeHeif(input, metadata)); } catch { return null; }
  }
  if (metadata.format !== expectedFormat) return null;

  try {
    const image = sharp(input, { failOn: "error", limitInputPixels: MAX_IMAGE_PIXELS, sequentialRead: true }).rotate();
    const body = expectedFormat === "jpeg"
      ? await image.jpeg({ quality: 85, mozjpeg: true }).toBuffer()
      : expectedFormat === "png"
        ? await image.png({ compressionLevel: 9 }).toBuffer()
        : await image.webp({ quality: 85, effort: 4 }).toBuffer();
    if (body.length < 1 || body.length > MAX_NORMALIZED_IMAGE_BYTES) return null;
    return { body, contentType: /** @type {"image/jpeg" | "image/png" | "image/webp"} */ (declaredType), takenAt: await extractCaptureDate(metadata.exif) };
  } catch {
    return null;
  }
}
