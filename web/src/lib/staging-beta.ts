import { headers } from "next/headers";
import { betaRequest, betaTokenInput, isBetaEnabled } from "@/lib/staging-beta-core.mjs";
import { hashToken } from "@/lib/auth";

// Same derivation for PostgreSQL RLS context, session lookup and revocation.
// A browser/operator cookie and a beta cookie cannot authenticate one another.
export async function sessionDigest(token: string): Promise<string> {
  if (isBetaEnabled(process.env) && betaRequest(process.env, await headers())) {
    const scoped = betaTokenInput("session", token);
    return scoped ? hashToken(scoped) : "";
  }
  return hashToken(token);
}

export function linkDigest(beta: boolean, kind: "reset" | "verify", token: string): string {
  if (!beta) return hashToken(token);
  const input = betaTokenInput(kind, token);
  if (!input) throw new Error("Invalid beta token");
  return hashToken(input);
}
