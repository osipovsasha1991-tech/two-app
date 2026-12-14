import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { processObjectDeletionQueue } from "@/lib/storage-cleanup";

export const dynamic = "force-dynamic";

function hasValidBearer(request: Request) {
  const expected = process.env.STORAGE_CLEANUP_SECRET;
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer ([^\s]+)$/u.exec(header);
  if (!expected || Buffer.byteLength(expected, "utf8") < 32 || !match) return false;
  const receivedBytes = Buffer.from(match[1], "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes);
}

async function emptyBody(request: Request) {
  const length = request.headers.get("content-length");
  if (length !== null && length !== "0") return false;
  // Next.js can supply an empty stream even for a bodyless POST.
  if (!request.body) return true;
  const reader = request.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return true;
      if (value.byteLength) {
        void reader.cancel().catch(() => {});
        return false;
      }
    }
  } catch {
    return false;
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: Request) {
  if (!hasValidBearer(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  if (!await emptyBody(request)) return NextResponse.json({ error: "Тело запроса не поддерживается." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  try {
    const result = await processObjectDeletionQueue(10);
    if (result.busy) return NextResponse.json({ success: false }, { status: 409, headers: { "Cache-Control": "no-store" } });
    if (result.unavailable) return NextResponse.json({ error: "Хранилище недоступно." }, { status: 503, headers: { "Cache-Control": "no-store" } });
    return NextResponse.json({ success: true, deleted: result.deleted, retrying: result.failed }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Object storage cleanup batch failed.");
    return NextResponse.json({ error: "Не удалось обработать очередь очистки." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
