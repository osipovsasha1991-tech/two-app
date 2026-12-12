import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { cookies } from "next/headers";
import { Pool, type PoolClient } from "pg";
import { initializeDatabaseContext } from "@/lib/db-context-core.mjs";
import { wrapTransactionClient } from "@/lib/db-client-core.mjs";
import { assertStagingApplicationConfig } from "@/lib/staging-config-core.mjs";
import { assertLocalIntegrationAppConfig, LOCAL_INTEGRATION_PG_CA_FILE } from "@/lib/local-integration-config-core.mjs";

if (process.env.TWO_DEPLOYMENT_ENV === "staging") assertStagingApplicationConfig(process.env);
const localIntegration = process.env.TWO_DEPLOYMENT_ENV === "local-integration";
if (localIntegration) assertLocalIntegrationAppConfig(process.env);

const requiredEnv = ["DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD"];
for (const name of requiredEnv) {
  if (!process.env[name]) throw new Error(`${name} is not configured`);
}

const certificatePath = (() => {
  if (localIntegration) return LOCAL_INTEGRATION_PG_CA_FILE;
  if (process.env.TWO_DEPLOYMENT_ENV !== "staging") return path.join(process.cwd(), "certs", "root.crt");
  const configuredPath = (process.env.STAGING_DB_CA_FILE || "").replaceAll("\\", "/");
  const match = /^certs\/([^/]+)$/u.exec(configuredPath);
  if (!match || match[1] === "." || match[1] === "..") throw new Error("Staging PostgreSQL CA file must be inside the certs directory.");
  return path.join(process.cwd(), "certs", match[1]);
})();
const certificate = readFileSync(certificatePath, "utf8");

const globalForDb = globalThis as unknown as { dbPool: Pool | undefined };
const pool = globalForDb.dbPool ?? new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  ssl: { ca: certificate, rejectUnauthorized: true },
  max: 10,
});

async function setTransactionContext(client: PoolClient): Promise<void> {
  let tokenHash = "";
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get("two_session")?.value;
    if (token) tokenHash = createHash("sha256").update(token).digest("hex");
  } catch {
    // Background jobs and non-request server work have no request cookie.
  }

  await initializeDatabaseContext(client, tokenHash);
}

function wrapClient(client: PoolClient) {
  return wrapTransactionClient(client, () => setTransactionContext(client)) as PoolClient;
}

const managedPool = new Proxy(pool, {
  get(target, property, receiver) {
    if (property === "connect") {
      return async () => wrapClient(await target.connect());
    }
    if (property === "query") {
      return async (...args: unknown[]) => {
        const client = wrapClient(await target.connect());
        let destroy = false;
        try {
          await client.query("BEGIN");
          const result = await (client.query as (...queryArgs: unknown[]) => Promise<unknown>)(...args);
          await client.query("COMMIT");
          return result;
        } catch (error) {
          try { await client.query("ROLLBACK"); } catch { destroy = true; }
          throw error;
        } finally {
          client.release(destroy);
        }
      };
    }
    const value = Reflect.get(target, property, receiver) as unknown;
    return typeof value === "function" ? value.bind(target) : value;
  },
}) as Pool;

if (process.env.NODE_ENV !== "production") globalForDb.dbPool = pool;

export const db = managedPool;
