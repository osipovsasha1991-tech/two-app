import { readFile } from "node:fs/promises";
import path from "node:path";
import { assertStagingApplicationConfig } from "@/lib/staging-config-core.mjs";

function getStagingCaPath(): string {
  const configuredPath = process.env.STAGING_DB_CA_FILE ?? "";
  const normalizedPath = configuredPath.replaceAll("\\", "/");
  const match = /^certs\/([^/]+)$/u.exec(normalizedPath);
  if (!match || match[1] === "." || match[1] === "..") {
    throw new Error("Staging PostgreSQL CA file must be inside the tracked certs directory.");
  }
  return path.join(process.cwd(), "certs", match[1]);
}

export async function registerNodeInstrumentation(): Promise<void> {
  if (process.env.TWO_DEPLOYMENT_ENV !== "staging" || process.env.NEXT_PHASE === "phase-production-build") return;
  assertStagingApplicationConfig(process.env);
  await readFile(getStagingCaPath(), "utf8");
  const { startPriceChecks } = await import("./lib/ozon-worker");
  startPriceChecks();
}
