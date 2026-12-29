import {uploadIdentity,uploadReceipt,recordUpload} from "@/lib/offline-server";
import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { db } from "@/lib/offline-db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { isUuid } from "@/lib/image-upload";
import { detectTripAttachmentType, MAX_TRIP_ATTACHMENT_BYTES, sanitizeTripAttachmentName } from "@/lib/trip-attachment-core.mjs";
import { putPrivateTripAttachment } from "@/lib/object-storage";
import { normalizeImageBuffer } from "@/lib/image-validation.mjs";
import { enqueueObjectDeletions } from "@/lib/storage-cleanup";
import { isStagingBasicAuthorizationAllowed } from "@/lib/staging-config-core.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", Vary: "Cookie", "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet" };

function stagingChallenge(request: Request) {
  if (process.env.TWO_DEPLOYMENT_ENV !== "staging") return;
  if (!isStagingBasicAuthorizationAllowed(request.headers.get("authorization") ?? "",
    process.env.STAGING_ACCESS_USER ?? "", process.env.STAGING_ACCESS_PASSWORD ?? "")) {
    return new Response("Staging access required.", { status: 401,
      headers: { ...noStore, "WWW-Authenticate": 'Basic realm="TWO staging", charset="UTF-8"' } });
  }
}

export function OPTIONS(request: Request) {
  return stagingChallenge(request) ?? new Response(null, {status:204, headers:{...noStore, Allow:"GET, HEAD, POST, OPTIONS"}});
}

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

export async function GET(request: Request, { params }: { params: Promise<{ bookingId: string }> }) {
  const challenge = stagingChallenge(request);
  if (challenge) return challenge;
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
  const challenge = stagingChallenge(request);
  if (challenge) return challenge;
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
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

    const pdf = contentType === "application/pdf";
    if (pdf && (!/^%PDF-\d\.\d/.test(bytes.subarray(0,8).toString("ascii")) ||
        !/%%EOF\s*$/.test(bytes.subarray(-1024).toString("latin1")))) {
      return NextResponse.json({error:"Файл PDF повреждён."}, {status:415,headers:noStore});
    }
    const stored = pdf ? {body:bytes,contentType} : await normalizeImageBuffer(bytes,contentType);
    if (!stored || stored.body.length > MAX_TRIP_ATTACHMENT_BYTES) {
      return NextResponse.json({error:"Не удалось обработать изображение. Проверьте формат и размер."}, {status:415,headers:noStore});
    }
    const name = sanitizeTripAttachmentName(file.name);
    const fileName = stored.contentType === contentType ? name : name.replace(/\.hei[cf]$/i,"").slice(0,236)+".jpg";
    const scoped=request.headers.has("X-Two-Operation")||request.headers.has("X-Two-Scope");
    const hash=createHash("sha256").update(JSON.stringify(["booking",bookingId,fileName,contentType,
      request.headers.get("X-Two-Membership")])).update(bytes).digest("hex");
    const id = randomUUID();
    const uploadedKey = `trips/${auth.coupleId}/bookings/${bookingId}/${id}`;
    client = await db.connect();
    // Reserve cleanup before writing S3. A crash or rollback leaves the job committed.
    await client.query("BEGIN");
    if (!(await client.query("SELECT 1 FROM trip_bookings WHERE id=$1 AND couple_id=$2", [bookingId,auth.coupleId])).rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({error:"Бронирование не найдено."},{status:404,headers:noStore});
    }
    await enqueueObjectDeletions(client,[uploadedKey],600);
    await client.query("COMMIT");
    await client.query("BEGIN");
    const actor=scoped?await uploadIdentity(client,request,auth.user.id):null;
    if(scoped&&!actor) {
      await client.query("ROLLBACK");
      return NextResponse.json({locked:true,error:"Изменился состав пары."},{status:403,headers:noStore});
    }
    if(actor) {
      const receipt=await uploadReceipt(client,actor,hash);
      if(receipt) {
        await client.query("ROLLBACK");
        return NextResponse.json(receipt,{status:receipt.error?409:200,headers:noStore});
      }
    }
    const booking = await client.query("SELECT trip_id FROM trip_bookings WHERE id=$1 AND couple_id=$2 FOR KEY SHARE", [bookingId, auth.coupleId]);
    if (!booking.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Бронирование не найдено." }, { status: 404, headers: noStore }); }
    // Lock just this server-generated reservation until metadata commits.
    await client.query("SELECT set_config('app.storage_worker','1',true)");
    const reservation = await client.query("DELETE FROM object_storage_deletions WHERE object_key=$1",[uploadedKey]);
    await client.query("SELECT set_config('app.storage_worker','0',true)");
    if (reservation.rowCount !== 1 || request.signal.aborted) throw new Error("Upload cancelled");
    await putPrivateTripAttachment(uploadedKey, stored.body, stored.contentType);
    if (request.signal.aborted) throw new Error("Upload cancelled");
    const saved = await client.query(`INSERT INTO trip_booking_attachments
      (id,couple_id,trip_id,booking_id,file_name,content_type,byte_size,object_key,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      RETURNING id,file_name AS "fileName",content_type AS "contentType",byte_size::text AS "byteSize",created_at AS "createdAt"`,
    [id,auth.coupleId,booking.rows[0].trip_id,bookingId,fileName,stored.contentType,stored.body.length,uploadedKey,auth.user.id]);
    const version=actor?await recordUpload(client,actor,hash,"attachments",id):undefined;
    await client.query("COMMIT");
    return NextResponse.json({ attachment: saved.rows[0], ...(actor?{id,version}:{}) }, { status: 201, headers: noStore });
  } catch {
    if (client) {
      try { await client.query("ROLLBACK"); } catch { destroy = true; }
    }
    console.error("Trip booking attachment upload failed.");
    return NextResponse.json({ error: "Не удалось сохранить файл. Попробуйте ещё раз." }, { status: 500, headers: noStore });
  } finally {
    client?.release(destroy);
  }
}
