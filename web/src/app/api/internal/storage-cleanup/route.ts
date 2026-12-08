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

export async function POST(request: Request) {
  if (!hasValidBearer(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  const declaredLength = request.headers.get("content-length");
  if (request.body || (declaredLength && declaredLength !== "0")) return NextResponse.json({ error: "Тело запроса не поддерживается." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  try {
    const result = await processObjectDeletionQueue(10);
    if (result.unavailable) return NextResponse.json({ error: "Хранилище недоступно." }, { status: 503, headers: { "Cache-Control": "no-store" } });
    return NextResponse.json({ success: true, deleted: result.deleted, retrying: result.failed }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Object storage cleanup batch failed.");
    return NextResponse.json({ error: "Не удалось обработать очередь очистки." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
