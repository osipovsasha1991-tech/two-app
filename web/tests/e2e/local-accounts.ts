import { randomUUID } from "node:crypto";
import {expect, type BrowserContext} from "@playwright/test";
const appOrigin = process.env.TWO_E2E_APP_URL;
const mailpitOrigin = process.env.TWO_E2E_MAILPIT_URL;
type JsonRecord = Record<string,unknown>;

export async function api(
  context: BrowserContext,
  method: string,
  path: string,
  body?: unknown,
  expectedStatus = 200,
  extraHeaders: Record<string, string> = {},
) {
  const response = await context.request.fetch(`${appOrigin}${path}`, {
    method,
    ...(body === undefined ? {} : { data: body }),
    headers: { origin: appOrigin as string, ...extraHeaders },
    timeout: 20_000,
  });
  expect(response.status(), `${method} ${path}`).toBe(expectedStatus);
  const contentType = response.headers()["content-type"] ?? "";
  const data = contentType.includes("application/json") ? await response.json() as JsonRecord : {};
  return { response, data };
}

export async function waitForMailToken(email: string): Promise<string> {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const listResponse = await fetch(`${mailpitOrigin}/api/v1/messages?limit=100`, { signal: AbortSignal.timeout(3000) });
    if (listResponse.ok) {
      const payload = await listResponse.json() as { messages?: JsonRecord[] };
      const summary = (payload.messages ?? []).find((message) => JSON.stringify(message).includes(email));
      const id = summary?.ID ?? summary?.Id ?? summary?.id;
      if (typeof id === "string") {
        const detailResponse = await fetch(`${mailpitOrigin}/api/v1/message/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(3000) });
        if (detailResponse.ok) {
          const serialized = JSON.stringify(await detailResponse.json());
          const token = serialized.match(/token=([a-f0-9]{64})/u)?.[1];
          if (token) return token;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Mailpit did not capture the expected local auth email before the timeout.");
}

export async function registerAndVerify(context: BrowserContext, displayName: string) {
  const email = `two-e2e-${randomUUID()}@example.invalid`;
  const password = "E2e!test-pass-123";
  const checked = await api(context, "POST", "/api/auth/check-email", { email }, 200);
  expect(checked.data.accountExists).toBe(false);
  await api(context, "POST", "/api/auth/register", { email, password, displayName }, 202);
  await api(context, "POST", "/api/auth/resend-verification", { email }, 200);
  const token = await waitForMailToken(email);
  await api(context, "POST", "/api/auth/verify-email", { token }, 200);
  const me = await api(context, "GET", "/api/auth/me", undefined, 200);
  expect(Boolean(me.data.user ?? me.data.id)).toBe(true);
  return { email, password };
}
