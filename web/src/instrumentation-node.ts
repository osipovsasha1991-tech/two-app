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
  if (
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build" &&
    !["staging", "local-integration", "test"].includes(process.env.TWO_DEPLOYMENT_ENV ?? "") &&
    process.env.APP_URL?.replace(/\/$/, "") === "https://only-two.ru" &&
    process.env.TRACKER_SCHEDULER_DISABLED !== "1"
  ) {
    const { start } = await import("./app/tasks/scheduler");
    start();
  }
  if (process.env.TWO_DEPLOYMENT_ENV !== "staging" || process.env.NEXT_PHASE === "phase-production-build") return;
  assertStagingApplicationConfig(process.env);
  await readFile(getStagingCaPath(), "utf8");
}
