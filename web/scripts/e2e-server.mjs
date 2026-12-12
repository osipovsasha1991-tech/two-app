import { spawn } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function getE2eServerConfig(env) {
  let url;
  try { url = new URL(env.TWO_E2E_APP_URL ?? ""); } catch { throw new Error("TWO_E2E_APP_URL must be a local HTTP origin."); }
  if (url.hostname !== "127.0.0.1" || url.protocol !== "http:" || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) throw new Error("The E2E server is restricted to the 127.0.0.1 origin.");
  const port = url.port ? Number(url.port) : 3000;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("TWO_E2E_APP_URL contains an invalid local port.");
  return { origin: url.origin, port };
}

export function createIsolatedE2eEnvironment(origin, sourceEnv = process.env) {
  const env = {
    PATH: sourceEnv.PATH ?? "",
    NODE_ENV: "production",
    TWO_DEPLOYMENT_ENV: "local-e2e",
    NEXT_TELEMETRY_DISABLED: "1",
    PORT: String(new URL(origin).port || 3000),
    APP_URL: origin,
    TRUST_PROXY_IP_HEADER: "",
    DB_HOST: "127.0.0.1",
    DB_PORT: "1",
    DB_NAME: "two_e2e_unavailable",
    DB_USER: "two_e2e_unavailable",
    DB_PASSWORD: "local-e2e-placeholder-not-a-credential",
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: "1",
    SMTP_USER: "two-e2e-local-sink",
    SMTP_PASSWORD: "local-e2e-placeholder-not-a-credential",
    S3_ENDPOINT: "https://127.0.0.1:1",
    S3_REGION: "local-e2e-disabled",
    S3_BUCKET: "two-e2e-disabled",
    S3_ACCESS_KEY_ID: "local-e2e-unused",
    S3_SECRET_ACCESS_KEY: "local-e2e-placeholder-not-a-credential",
    STORAGE_CLEANUP_SECRET: "local-e2e-placeholder-not-a-credential-32bytes",
    NOTIFICATION_WORKER_SECRET: "local-e2e-placeholder-not-a-credential-32bytes",
    SERVICE_DIAGNOSTICS_SECRET: "local-e2e-placeholder-not-a-credential-32bytes",
  };
  for (const key of ["SYSTEMROOT", "WINDIR", "TEMP", "TMP", "USERPROFILE"]) {
    if (sourceEnv[key]) env[key] = sourceEnv[key];
  }
  return env;
}

async function main() {
  let config;
  try { config = getE2eServerConfig(process.env); }
  catch (error) { console.error(error.message); process.exitCode = 1; return; }
  const nextCli = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, [nextCli, "start", "--hostname", "127.0.0.1", "--port", String(config.port)], {
    cwd: process.cwd(),
    env: createIsolatedE2eEnvironment(config.origin),
    stdio: "inherit",
  });
  const stop = (signal) => { if (!child.killed) child.kill(signal); };
  process.once("SIGINT", () => stop("SIGINT"));
  process.once("SIGTERM", () => stop("SIGTERM"));
  child.once("error", () => { console.error("The isolated local E2E app process could not start."); process.exitCode = 1; });
  child.once("exit", (code) => { process.exitCode = Number.isInteger(code) ? code : 1; });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
