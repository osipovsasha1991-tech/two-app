import { betaRouteAllowed } from "@/lib/staging-beta-core.mjs";
import { NextResponse, type NextRequest } from "next/server";
import { isNotificationWorkerRequestAuthorized, isStagingBasicAuthorizationAllowed, isStagingCleanupRequestAuthorized, isStagingHealthCheckRequest } from "@/lib/staging-config-core.mjs";

export function proxy(request: NextRequest) {
  if (process.env.TWO_DEPLOYMENT_ENV !== "staging") return NextResponse.next();

  const headers = new Headers({
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
    "Referrer-Policy": "no-referrer",
  });
  const authorization = request.headers.get("authorization") ?? "";
  const publicHealthCheck = isStagingHealthCheckRequest(request.method, request.nextUrl.pathname);
  const authorizedCleanup = isStagingCleanupRequestAuthorized(request.method, request.nextUrl.pathname, authorization, process.env.STORAGE_CLEANUP_SECRET ?? "");
  const authorizedNotificationWorker = isNotificationWorkerRequestAuthorized(request.method, request.nextUrl.pathname, authorization, process.env.NOTIFICATION_WORKER_SECRET ?? "");
  const beta = betaRouteAllowed(process.env, request.headers, request.method, request.nextUrl.pathname);
  if (!beta && request.headers.has("x-two-beta") && !authorization) {
    return Response.json({ error: "Этот запрос недоступен в бета-версии." }, { status: 403, headers });
  }
  if (!beta && !publicHealthCheck && !authorizedCleanup && !authorizedNotificationWorker && !isStagingBasicAuthorizationAllowed(
    authorization,
    process.env.STAGING_ACCESS_USER ?? "",
    process.env.STAGING_ACCESS_PASSWORD ?? ""
  )) {
    headers.set("WWW-Authenticate", 'Basic realm="TWO staging", charset="UTF-8"');
    return new Response("Staging access required.", { status: 401, headers });
  }

  const response = NextResponse.next();
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

// Proxy truncates multipart at 10 MiB. This exact route runs the staging
// challenge itself before reading a bounded body. All other paths stay here.
export const config = { matcher: ["/((?!api/couples/trips/bookings/[0-9a-fA-F-]{36}/attachments/?$).*)"] };
