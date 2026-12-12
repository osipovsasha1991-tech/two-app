import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import type { QueryConfig } from "pg";
import { db } from "@/lib/db";
import { verifyEmailTransport } from "@/lib/mailer";
import { isObjectStorageConfigured, verifyObjectStorageAccess } from "@/lib/object-storage";
import { buildServiceDiagnostics, isDiagnosticsBearerValid, runSafeServiceProbe } from "@/lib/service-diagnostics-core.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const headers = { "Cache-Control": "no-store, private", "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet" };

function notConfigured() {
  return { status: "NOT_CONFIGURED", durationMs: 0, category: "configuration" } as const;
}

export async function POST(request: Request) {
  if (!isDiagnosticsBearerValid(request.headers.get("authorization") ?? "", process.env.SERVICE_DIAGNOSTICS_SECRET ?? "")) {
    return NextResponse.json({ error: "Недоступно." }, { status: 401, headers });
  }
  if (request.body || (request.headers.get("content-length") && request.headers.get("content-length") !== "0")) {
    return NextResponse.json({ error: "Тело запроса не поддерживается." }, { status: 400, headers });
  }

  const requestId = randomUUID();
  const checks = await Promise.all([
    runSafeServiceProbe(async () => {
      const probe = { text: "SELECT 1", query_timeout: 3000 } as unknown as QueryConfig;
      await db.query(probe);
    }, { failureStatus: "FAIL" }),
    Promise.resolve().then(() => isObjectStorageConfigured()
      ? runSafeServiceProbe((signal: AbortSignal) => verifyObjectStorageAccess(signal))
      : notConfigured()).catch(() => ({ status: "DEGRADED", durationMs: 0, category: "configuration" })),
    Promise.resolve().then(() => process.env.TWO_DEPLOYMENT_ENV === "staging"
      ? runSafeServiceProbe(async () => verifyEmailTransport())
      : process.env.SMTP_HOST
        ? runSafeServiceProbe(async () => verifyEmailTransport())
        : notConfigured()).catch(() => ({ status: "DEGRADED", durationMs: 0, category: "configuration" })),
  ]);

  const diagnostics = buildServiceDiagnostics({
    database: checks[0],
    storage: checks[1],
    smtp: checks[2],
    // The supervisor and external cleanup scheduler are separate processes/services.
    // Their status is reported as SKIP; consult their bounded operational logs.
    notificationScheduler: { status: "SKIP", durationMs: 0, category: "separate_process" },
    storageCleanup: process.env.STORAGE_CLEANUP_SECRET
      ? { status: "SKIP", durationMs: 0, category: "external_scheduler" }
      : notConfigured(),
  });

  return NextResponse.json({ requestId, ...diagnostics }, { headers });
}
