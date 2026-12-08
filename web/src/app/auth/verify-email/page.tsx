import VerifyEmailForm from "./verify-email-form";
import { safeInternalPath } from "@/lib/security-core.mjs";

export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ token?: string | string[]; next?: string | string[] }> }) {
  const params = await searchParams;
  const token = typeof params.token === "string" && /^[a-f0-9]{64}$/.test(params.token) ? params.token : "";
  const next = safeInternalPath(params.next, "/setup");
  return <VerifyEmailForm initialToken={token} initialNext={next} />;
}
