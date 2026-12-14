import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { isNotificationWorkerRequestAuthorized } from "@/lib/staging-config-core.mjs";
import { createSingleFlight } from "@/lib/single-flight-core.mjs";
import { runNotificationWorker } from "@/lib/notification-worker";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const headers = { "Cache-Control": "no-store, private", "X-Robots-Tag": "noindex, nofollow" };
const startWorker = createSingleFlight(runNotificationWorker);

export async function POST(request: Request) {
  if (!isNotificationWorkerRequestAuthorized(
    request.method,
    new URL(request.url).pathname,
    request.headers.get("authorization") ?? "",
    process.env.NOTIFICATION_WORKER_SECRET ?? ""
  )) {
    return NextResponse.json({ error: "Недоступно." }, { status: 401, headers });
  }
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > 0) return NextResponse.json({ error: "Тело запроса не поддерживается." }, { status: 400, headers });
  const run = startWorker(new Date(),request.headers.get("x-two-fast")==="1");
  if (!run.started) return NextResponse.json({ error: "Обработчик уже выполняется." }, { status: 409, headers });

  const requestId = randomUUID();
  try {
    const result = await run.promise;
    return NextResponse.json({ ok: true, ...result }, { headers });
  } catch {
    console.error("Notification delivery worker failed.", { requestId, stage: "batch" });
    return NextResponse.json({ error: "Не удалось обработать очередь уведомлений.", requestId }, { status: 503, headers });
  }
}
