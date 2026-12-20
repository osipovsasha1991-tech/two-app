import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { getCurrentUser } from "@/lib/session";
import { calendarTransaction, uuid } from "@/lib/calendar-transaction";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { detectTripAttachmentType, sanitizeTripAttachmentName, MAX_TRIP_ATTACHMENT_BYTES as limit } from "@/lib/trip-attachment-core.mjs";
import { normalizeImageBuffer } from "@/lib/image-validation.mjs";
import { getPrivateTripAttachment, putPrivateTripAttachment } from "@/lib/object-storage";
import { enqueueObjectDeletions } from "@/lib/storage-cleanup";

const headers = { "Cache-Control":"private, no-store", Vary:"Cookie", "X-Content-Type-Options":"nosniff" };
const error = (message: string, status = 400) => Response.json({ error: message }, { status, headers });
const missing = () => error("Файл недоступен.", 404);

async function bytes(request: Request) {
  if (!request.body || Number(request.headers.get("content-length")) > limit) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > limit) { await reader.cancel(); return null; }
      chunks.push(part.value);
    }
    return size ? Buffer.concat(chunks) : null;
  } finally { reader.releaseLock(); }
}

async function change(request: Request) {
  if (request.method !== "GET" && !isSameOriginRequest(request)) return error("Запрос отклонён.",403);
  const user = await getCurrentUser();
  if (!user) return error("Сначала войдите в аккаунт.",401);
  const params = new URL(request.url).searchParams;
  const id = params.get("id") ?? "";
  if (!uuid.test(id)) return missing();
  if (!await consumeRateLimit("vehicle-file:" + request.method + user.id, request.method === "GET" ? 600 : 90,3600))
    return jsonTooManyRequests();
  if (request.method === "GET") {
    const file = await calendarTransaction(async client => (await client.query(
      "SELECT object_key,kind,file_name,byte_size FROM vehicle_files WHERE id=$1",[id])).rows[0]);
    if (!file) return missing();
    const stored = await getPrivateTripAttachment(file.object_key);
    if (!stored || stored.size !== file.byte_size) return missing();
    const photo = file.kind === "photo" && stored.contentType === "image/webp";
    return new Response(new Uint8Array(stored.body), { headers: {
      ...headers, "Content-Type": photo ? "image/webp" : "application/octet-stream",
      "Content-Disposition": photo ? "inline" : "attachment; filename*=UTF-8''" + encodeURIComponent(file.file_name).replaceAll("'", "%27"),
      "Content-Security-Policy": "default-src 'none'; sandbox",
    }});
  }
  const revision = Number(params.get("revision"));
  const kind = params.get("kind") ?? "";
  const vehicle = id;
  if (!Number.isSafeInteger(revision) || revision < 1) return missing();
  const current = async () => calendarTransaction(async client =>
    (await client.query("SELECT 1 FROM vehicles WHERE id=$1 AND revision=$2",[vehicle,revision])).rowCount);
  if (!await current()) return error("Автомобиль изменён. Обновите список.",409);
  const requestId = request.headers.get("x-upload-id") ?? "";
  if (!uuid.test(requestId)) return error("Не удалось определить загрузку.");
  if (!["osago","kasko","document","photo"].includes(kind)) return missing();
  let body = await bytes(request);
  if (!body) return error("Выберите непустой файл до 20 МБ.",413);
  const photo = kind === "photo";
  if (photo) {
    const type = detectTripAttachmentType(body);
    const image = type && type !== "application/pdf" && await normalizeImageBuffer(body,type);
    if (!image) return error("Выберите фото JPEG, PNG, WebP или HEIC.",415);
    body = await sharp(image.body).rotate().resize(1440,1080,{ fit:"inside", withoutEnlargement:true }).webp({quality:86}).toBuffer();
  }
  const fileId = randomUUID();
  const key = "vehicles/" + vehicle + "/" + fileId;
  const name = photo ? "Автомобиль.webp" : sanitizeTripAttachmentName(decodeURIComponent(request.headers.get("x-file-name") ?? ""));
  try {
    await putPrivateTripAttachment(key,body,photo ? "image/webp" : "application/octet-stream");
    const size = body.length;
    return await calendarTransaction(async client => {
      const locked = await client.query("SELECT osago,kasko FROM vehicles WHERE id=$1 AND revision=$2 FOR UPDATE",[vehicle,revision]);
      const row = locked.rows[0];
      if (!row || ((kind === "osago" || kind === "kasko") && !row[kind])) throw new RangeError();
      const existing = (await client.query("SELECT id FROM vehicle_files WHERE vehicle_id=$1 AND request_id=$2",[vehicle,requestId])).rows[0];
      if (existing) {
        await enqueueObjectDeletions(client,[key]);
        return Response.json({id:existing.id,kind,name},{headers});
      }
      if (photo) await client.query("DELETE FROM vehicle_files WHERE vehicle_id=$1 AND kind='photo'",[vehicle]);
      else if ((await client.query("SELECT 1 FROM vehicle_files WHERE vehicle_id=$1 AND kind<>'photo' OFFSET 29 LIMIT 1",[vehicle])).rowCount)
        throw new RangeError();
      await client.query("INSERT INTO vehicle_files(id,vehicle_id,kind,file_name,byte_size,request_id) VALUES($1,$2,$3,$4,$5,$6)",[fileId,vehicle,kind,name,size,requestId]);
      return Response.json({id:fileId,kind,name},{status:201,headers});
    });
  } catch (reason) {
    // A lost COMMIT response must never cause deletion of an attached object.
    await calendarTransaction(async client => {
      if (!(await client.query("SELECT 1 FROM vehicle_files WHERE id=$1",[fileId])).rowCount)
        await enqueueObjectDeletions(client,[key]);
    });
    if (reason instanceof RangeError) return error("Проверьте полис и лимит в 30 документов на автомобиль.",409);
    throw reason;
  }
}

async function handle(request: Request) {
  try { return await change(request); }
  catch { return error("Не удалось обработать файл. Попробуйте ещё раз.",503); }
}
export { handle as GET, handle as POST };
