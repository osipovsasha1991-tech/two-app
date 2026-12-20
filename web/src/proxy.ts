import { betaRouteAllowed } from "@/lib/staging-beta-core.mjs";
import { NextResponse, type NextRequest } from "next/server";

export function proxy(request: NextRequest) {
  if (process.env.TWO_DEPLOYMENT_ENV !== "staging") return NextResponse.next();

  const headers = new Headers({
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
    "Referrer-Policy": "no-referrer",
  });
  const beta = betaRouteAllowed(process.env, request.headers, request.method, request.nextUrl.pathname);
  if (!beta && request.headers.has("x-two-beta")) {
    return Response.json({ error: "Этот запрос недоступен в бета-версии." }, { status: 403, headers });
  }
  const response = NextResponse.next();
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

// Proxy truncates multipart at 10 MiB. The attachment route checks the session and bounds the body itself.
export const config = { matcher: ["/((?!api/couples/trips/bookings/[0-9a-fA-F-]{36}/attachments/?$).*)"] };
