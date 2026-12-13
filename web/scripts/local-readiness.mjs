import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { LOCAL_INTEGRATION_APP_URL, assertLocalIntegrationTestTarget } from "../src/lib/local-integration-config-core.mjs";

const transportCodes = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]);

export async function waitForLocalApp({ request = fetch, timeout = 60_000, pause = delay, now = () => performance.now() } = {}) {
  const deadline = now() + timeout;
  let last = "no response";
  let attempts = 0;
  while (now() < deadline) {
    attempts++;
    try {
      const response = await request(`${LOCAL_INTEGRATION_APP_URL}/api/health`, {
        redirect: "error", cache: "no-store",
        signal: AbortSignal.timeout(Math.max(1, Math.ceil(Math.min(3000, deadline - now())))),
      });
      if (response.status === 204) return;
      last = `HTTP ${response.status}`;
      await response.body?.cancel();
    } catch (error) {
      const code = error?.cause?.code;
      last = transportCodes.has(code) ? code : error?.name === "TimeoutError" ? "timeout" : "transport failure";
    }
    if (now() < deadline) await pause(Math.min(1000, deadline - now()));
  }
  throw new Error(`HTTPS Caddy -> app /api/health expected 204 within ${timeout}ms, attempts=${attempts}, last=${last}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assertLocalIntegrationTestTarget(process.env);
  if (process.env.TWO_TEST_APP_URL !== LOCAL_INTEGRATION_APP_URL || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    throw new Error("Expected fixed local HTTPS target with TLS verification.");
  }
  await waitForLocalApp();
  console.info("[LOCAL_READINESS] PASS HTTPS Caddy -> app /api/health HTTP 204");
}
