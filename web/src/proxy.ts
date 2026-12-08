import { NextResponse, type NextRequest } from "next/server";
import { isStagingBasicAuthorizationAllowed, isStagingCleanupRequestAuthorized, isStagingHealthCheckRequest } from "@/lib/staging-config-core.mjs";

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
  if (!publicHealthCheck && !authorizedCleanup && !isStagingBasicAuthorizationAllowed(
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

export const config = { matcher: ["/:path*"] };
