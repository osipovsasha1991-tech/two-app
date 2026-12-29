import { NextResponse } from "next/server";
import { db } from "@/lib/offline-db";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { isUuid } from "@/lib/image-upload";
import { getPrivateTripAttachment } from "@/lib/object-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, private", Vary: "Cookie" };

async function getContext() {
  const user = await getCurrentUser();
  if (!user) return { response: NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers: noStore }) };
  const member = await db.query("SELECT couple_id FROM couple_members WHERE user_id=$1 LIMIT 1", [user.id]);
  if (!member.rowCount) return { response: NextResponse.json({ error: "Сначала создайте общее пространство." }, { status: 403, headers: noStore }) };
  if (!(await consumeRateLimit(`trip-attachments:${user.id}`, 120, 3600))) return { response: jsonTooManyRequests() };
  return { user, coupleId: String(member.rows[0].couple_id) };
}

export async function GET(request: Request, { params }: { params: Promise<{ attachmentId: string }> }) {
  try {
    const auth = await getContext();
    if ("response" in auth) return auth.response;
    const { attachmentId } = await params;
    if (!isUuid(attachmentId)) return NextResponse.json({ error: "Файл не найден." }, { status: 404, headers: noStore });
    const result = await db.query("SELECT file_name AS \"fileName\",content_type AS \"contentType\",object_key AS \"objectKey\" FROM trip_booking_attachments WHERE id=$1 AND couple_id=$2", [attachmentId,auth.coupleId]);
    if (!result.rowCount) return NextResponse.json({ error: "Файл не найден." }, { status: 404, headers: noStore });
    const stored = await getPrivateTripAttachment(result.rows[0].objectKey);
    if (!stored || stored.contentType !== result.rows[0].contentType) return NextResponse.json({ error: "Файл временно недоступен." }, { status: 404, headers: noStore });
    const name = String(result.rows[0].fileName);
    const disposition = new URL(request.url).searchParams.get("download") === "1" ? "attachment" : "inline";
    return new Response(new Uint8Array(stored.body), { status: 200, headers: {
      ...noStore,
      "Content-Type": stored.contentType,
      "Content-Length": String(stored.size),
      "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "Cross-Origin-Resource-Policy": "same-origin",
    } });
  } catch {
    console.error("Trip booking attachment could not be read.");
    return NextResponse.json({ error: "Не удалось открыть файл." }, { status: 500, headers: noStore });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ attachmentId: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers: noStore });
  try {
    const auth = await getContext();
    if ("response" in auth) return auth.response;
    const { attachmentId } = await params;
    if (!isUuid(attachmentId)) return NextResponse.json({ error: "Файл не найден." }, { status: 404, headers: noStore });
    const result = await db.query("DELETE FROM trip_booking_attachments WHERE id=$1 AND couple_id=$2 RETURNING id", [attachmentId,auth.coupleId]);
    if (!result.rowCount) return NextResponse.json({ error: "Файл не найден." }, { status: 404, headers: noStore });
    return NextResponse.json({ success: true }, { headers: noStore });
  } catch {
    console.error("Trip booking attachment could not be removed.");
    return NextResponse.json({ error: "Не удалось удалить файл." }, { status: 500, headers: noStore });
  }
}
