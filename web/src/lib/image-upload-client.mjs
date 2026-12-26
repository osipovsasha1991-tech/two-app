const MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
const EXTENSION_TYPES = new Map([
  ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["png", "image/png"],
  ["webp", "image/webp"], ["heic", "image/heic"], ["heif", "image/heif"],
]);

/** Use the browser MIME when known, then the filename for iOS files with an empty MIME. */
export function imageContentType(file) {
  if (!file || typeof file !== "object") return null;
  if (MIME_TYPES.has(file.type)) return file.type;
  const extension = typeof file.name === "string" ? file.name.split(".").at(-1)?.toLowerCase() : "";
  return EXTENSION_TYPES.get(extension) ?? null;
}

// Keep previews bounded. File references are cheap, decoded originals aren't.
export const PHOTO_BATCH_SIZE = 5;
const PHOTO_BATCH_BYTES = 120 * 1024 * 1024;
/** @param {File[]} files */
export function photoBatches(files) {
  /** @type {File[][]} */
  const batches = [];
  let bytes = 0;
  for (const file of files) {
    if (!batches.length || batches.at(-1).length >= PHOTO_BATCH_SIZE || bytes + file.size > PHOTO_BATCH_BYTES) {
      batches.push([]);
      bytes = 0;
    }
    batches.at(-1).push(file);
    bytes += file.size;
  }
  return batches;
}

/** @typedef {{ onProgress?: (percent: number) => void, onXhr?: (xhr: XMLHttpRequest) => void, timeoutMs?: number }} ImageUploadOptions */

/** Upload directly to the signed object-storage form without exposing errors or signed URLs. */
/** @param {string} url @param {Record<string, string>} fields @param {File} file @param {ImageUploadOptions} [options] */
export function uploadPresignedImage(url, fields, file, options = {}) {
  const { onProgress, onXhr, timeoutMs = 240000 } = options;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    body.append("file", file);
    xhr.open("POST", url);
    xhr.timeout = timeoutMs;
    onXhr?.(xhr);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.max(0, Math.min(100, Math.round(event.loaded / event.total * 100))));
    };
    xhr.onload = () => xhr.status >= 200 && xhr.status < 300
      ? resolve()
      : reject(new Error("Хранилище не приняло файл. Проверьте соединение и повторите попытку."));
    xhr.onerror = () => reject(new Error("Не удалось передать фотографию. Проверьте соединение и повторите попытку."));
    xhr.ontimeout = () => reject(new Error("Загрузка заняла слишком много времени. Проверьте соединение и повторите попытку."));
    xhr.onabort = () => reject(new Error("Загрузка отменена."));
    xhr.send(body);
  });
}
