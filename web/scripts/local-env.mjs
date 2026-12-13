import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, open, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const webpush = require("web-push");

const ENV_FILE = path.resolve(".env.integration.local");
const CONFIRMATION = "I_UNDERSTAND_THIS_IS_LOCAL_ONLY";

function randomSecret(bytes = 36) {
  return randomBytes(bytes).toString("base64url");
}

export async function createLocalIntegrationEnv() {
  await mkdir(path.dirname(ENV_FILE), { recursive: true });
  try {
    await stat(ENV_FILE);
    throw new Error(".env.integration.local already exists; it was not read or overwritten.");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  const vapid = webpush.generateVAPIDKeys();
  const values = [
    `TWO_LOCAL_INTEGRATION_CONFIRM=${CONFIRMATION}`,
    `TWO_LOCAL_CHAT_KEK=${randomSecret(32)}`,
    `POSTGRES_PASSWORD=${randomSecret()}`,
    `TWO_LOCAL_DB_MIGRATOR_PASSWORD=${randomSecret()}`,
    `TWO_LOCAL_DB_RUNTIME_PASSWORD=${randomSecret()}`,
    `TWO_LOCAL_S3_ACCESS_KEY_ID=${randomBytes(18).toString("hex")}`,
    `TWO_LOCAL_S3_SECRET_ACCESS_KEY=${randomSecret()}`,
    `TWO_LOCAL_SMTP_PASSWORD=${randomSecret(18)}`,
    `NOTIFICATION_WORKER_SECRET=${randomSecret()}`,
    `NOTIFICATION_SUBSCRIPTION_SECRET=${randomBytes(32).toString("base64url")}`,
    `WEB_PUSH_VAPID_PUBLIC_KEY=${vapid.publicKey}`,
    `WEB_PUSH_VAPID_PRIVATE_KEY=${vapid.privateKey}`,
    `STORAGE_CLEANUP_SECRET=${randomSecret()}`,
    `SERVICE_DIAGNOSTICS_SECRET=${randomSecret()}`,
    `PRODUCTION_DB_TARGETS='[{"host":"b2ab9b1dbde9d9c638ae785a.twc1.net","port":5432,"database":"default_db"},{"host":"104.171.139.181","port":5432,"database":"default_db"}]'`,
    "",
  ].join("\n");

  let handle;
  try {
    handle = await open(ENV_FILE, "wx", 0o600);
    await handle.writeFile(values, { encoding: "utf8" });
    await handle.sync();
  } catch (error) {
    if (error?.code === "EEXIST") throw new Error(".env.integration.local already exists; it was not read or overwritten.");
    throw error;
  } finally {
    await handle?.close();
  }
  console.info("Created ignored local integration environment with synthetic credentials; values were not displayed.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { await createLocalIntegrationEnv(); }
  catch (error) {
    console.error(error instanceof Error ? error.message : "Unable to create local integration environment.");
    process.exitCode = 1;
  }
}
