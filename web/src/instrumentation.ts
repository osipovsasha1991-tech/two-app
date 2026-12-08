import { readFile } from "node:fs/promises";
import path from "node:path";
import { assertStagingApplicationConfig } from "@/lib/staging-config-core.mjs";

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.TWO_DEPLOYMENT_ENV !== "staging" || process.env.NEXT_PHASE === "phase-production-build") return;
  assertStagingApplicationConfig(process.env);
  const caPath = path.resolve(process.cwd(), process.env.STAGING_DB_CA_FILE ?? "");
  const certDirectory = path.resolve(process.cwd(), "certs") + path.sep;
  if (!caPath.startsWith(certDirectory)) throw new Error("Staging PostgreSQL CA file must be inside the tracked certs directory.");
  await readFile(caPath, "utf8");
}
