import { betaConfirmPage } from "@/lib/beta-confirm-page.mjs";
import { isBetaEnabled } from "@/lib/staging-beta-core.mjs";

// Links may be opened by email scanners. GET never consumes a token.
export function GET() {
  if (!isBetaEnabled(process.env)) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  return betaConfirmPage();
}
