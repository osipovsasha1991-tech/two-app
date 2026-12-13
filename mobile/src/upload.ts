import type { DeviceActions } from "@/components/device-actions";
import type { api } from "./api";

const chunkBytes = 512 * 1024;
async function base64(chunk: Blob) {
  const bytes = new Uint8Array(await chunk.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(text);
}

// Keep each JS/Swift message bounded. The server verifies/promotes the final S3 object.
export const createImageUploader = (bridge: Pick<typeof api, "transfer" | "addListener">): DeviceActions["uploadImage"] => async (target, fields, file, options) => {
  const url = new URL(target);
  if (url.origin !== "https://s3.twcstorage.ru" || url.username || url.password || url.search || url.hash
      || !file.size || file.size > 40 * 1024 * 1024) throw new Error("Проверьте параметры фотографии.");
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  form.append("file", file);
  const multipart = new Response(form);
  const type = multipart.headers.get("Content-Type");
  if (!type) throw new Error("Не удалось подготовить фотографию.");
  const body = await multipart.blob();
  const id = crypto.randomUUID();
  let cancelled = false;
  const cancel = () => bridge.transfer({ id, action: "cancel" }).catch(() => undefined);
  const subscription = await bridge.addListener("transferProgress", update => {
    if (update.id === id && !cancelled) options.onProgress(update.percent);
  });
  options.onXhr?.({ abort: () => { cancelled = true; void cancel(); } });
  try {
    await bridge.transfer({ id, action: "start", url: target, type, size: body.size });
    for (let offset = 0; offset < body.size; offset += chunkBytes) {
      if (cancelled) throw new Error();
      const data = await base64(body.slice(offset, offset + chunkBytes));
      await bridge.transfer({ id, action: "append", data });
    }
    if (cancelled) throw new Error();
    await bridge.transfer({ id, action: "send" });
  } catch {
    await cancel();
    throw new Error(cancelled ? "Загрузка отменена." : "Не удалось передать фотографию. Проверьте подключение к сети.");
  } finally { await subscription.remove(); }
};
