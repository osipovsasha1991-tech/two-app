import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { isUuid } from "@/lib/image-upload";
import { detectTripAttachmentType, MAX_TRIP_ATTACHMENT_BYTES, sanitizeTripAttachmentName } from "@/lib/trip-attachment-core.mjs";
import { putPrivateTripAttachment, deleteStoredImage } from "@/lib/object-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", Vary: "Cookie" };

async function readBoundedBody(request: Request, limit: number): Promise<Buffer | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) { await reader.cancel(); return null; }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return total ? Buffer.concat(chunks,total) : null;
}

async function getContext() {
  const user = await getCurrentUser();
  if (!user) return { response: NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore }) };
  const member = await db.query("SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1", [user.id]);
  if (!member.rowCount) return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore }) };
  if (!(await consumeRateLimit(`trip-attachments:${user.id}`, 60, 3600))) return { response: jsonTooManyRequests() };
  return { user, coupleId: String(member.rows[0].couple_id) };
}

export async function GET(_request: Request, { params }: { params: Promise<{ bookingId: string }> }) {
  try {
    const auth = await getContext();
    if ("response" in auth) return auth.response;
    const { bookingId } = await params;
    if (!isUuid(bookingId)) return NextResponse.json({ error: "Бронирование не найдено." }, { status: 404, headers: noStore });
    const result = await db.query(`SELECT id,file_name AS "fileName",content_type AS "contentType",byte_size::text AS "byteSize",created_at AS "createdAt"
      FROM trip_booking_attachments WHERE couple_id=$1 AND booking_id=$2 ORDER BY created_at,id`, [auth.coupleId, bookingId]);
    return NextResponse.json({ attachments: result.rows }, { headers: noStore });
  } catch {
    console.error("Trip booking attachments could not be listed.");
    return NextResponse.json({ error: "Не удалось загрузить список файлов." }, { status: 500, headers: noStore });
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ bookingId: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  let uploadedKey = "";
  let client: PoolClient | null = null;
  let destroy = false;
  try {
    const auth = await getContext();
    if ("response" in auth) return auth.response;
    const { bookingId } = await params;
    if (!isUuid(bookingId)) return NextResponse.json({ error: "Бронирование не найдено." }, { status: 404, headers: noStore });
    const contentLength = Number(request.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_TRIP_ATTACHMENT_BYTES + 128 * 1024) {
      return NextResponse.json({ error: "Размер файла превышает 20 МБ." }, { status: 413, headers: noStore });
    }
    const body = await readBoundedBody(request, MAX_TRIP_ATTACHMENT_BYTES + 128 * 1024);
    if (!body) return NextResponse.json({ error: "Файл пустой или запрос слишком большой." }, { status: 413, headers: noStore });
    const bufferedRequest = new Request(request.url, { method: "POST", headers: request.headers, body: new Blob([new Uint8Array(body)]) });
    let form: FormData;
    try { form = await bufferedRequest.formData(); }
    catch { return NextResponse.json({ error: "Не удалось прочитать файл. Выберите его ещё раз." }, { status: 400, headers: noStore }); }
    const file = form.get("file");
    if (!(file instanceof File) || file.size < 1 || file.size > MAX_TRIP_ATTACHMENT_BYTES) {
      return NextResponse.json({ error: "Выберите файл размером до 20 МБ." }, { status: 400, headers: noStore });
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const contentType = detectTripAttachmentType(bytes, file.type);
    if (!contentType) return NextResponse.json({ error: "Поддерживаются PDF, JPEG, PNG, WebP и HEIC/HEIF." }, { status: 415, headers: noStore });

    client = await db.connect();
    await client.query("BEGIN");
    const booking = await client.query("SELECT trip_id FROM trip_bookings WHERE id=$1 AND couple_id=$2 FOR KEY SHARE", [bookingId, auth.coupleId]);
    if (!booking.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Бронирование не найдено." }, { status: 404, headers: noStore }); }
    const id = randomUUID();
    uploadedKey = `trips/${auth.coupleId}/bookings/${bookingId}/${id}`;
    await putPrivateTripAttachment(uploadedKey, bytes, contentType);
    const saved = await client.query(`INSERT INTO trip_booking_attachments
      (id,couple_id,trip_id,booking_id,file_name,content_type,byte_size,object_key,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      RETURNING id,file_name AS "fileName",content_type AS "contentType",byte_size::text AS "byteSize",created_at AS "createdAt"`,
    [id,auth.coupleId,booking.rows[0].trip_id,bookingId,sanitizeTripAttachmentName(file.name),contentType,bytes.length,uploadedKey,auth.user.id]);
    await client.query("COMMIT");
    return NextResponse.json({ attachment: saved.rows[0] }, { status: 201, headers: noStore });
  } catch {
    if (client) {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
    }
    if (uploadedKey) {
      try { await deleteStoredImage(uploadedKey); }
      catch {
        try { await db.query("INSERT INTO object_storage_deletions(object_key) VALUES ($1) ON CONFLICT (object_key) DO NOTHING", [uploadedKey]); }
        catch { console.error("Unattached trip file cleanup could not be queued."); }
      }
    }
    console.error("Trip booking attachment upload failed.");
    return NextResponse.json({ error: "Не удалось сохранить файл. Попробуйте ещё раз." }, { status: 500, headers: noStore });
  } finally {
    client?.release(destroy);
  }
}
