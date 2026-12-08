import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import {
  appendDatabasePreflight,
  appendEmptyDatabasePreflight,
  appendBaselineOnlyPreflight,
  buildStagingPreflight,
  classifyStagingDatabaseState,
  compareMigrationLedger,
  renderStagingPreflight,
  stagingPreflightExitCode,
} from "./staging-preflight-core.mjs";
import { assertStagingTarget } from "../src/lib/staging-config-core.mjs";
import { checkStagingRls, checkStagingSchema } from "./staging-db-core.mjs";

if (process.argv.length > 2) throw new Error("staging:preflight accepts no arguments.");

const env = process.env;
const migrationsDirectory = path.resolve(process.cwd(), "database", "migrations");
const migrationFiles = (await readdir(migrationsDirectory)).filter((name) => name.endsWith(".sql")).sort();
const caRoot = path.resolve(process.cwd(), "certs") + path.sep;
const caPath = path.resolve(process.cwd(), env.STAGING_DB_CA_FILE || "");
let caContent = "";
let caFileExists = false;
try {
  if (caPath.startsWith(caRoot)) {
    await access(caPath);
    caContent = await readFile(caPath, "utf8");
    caFileExists = caContent.length > 0;
  }
} catch { /* Reported as FAIL without exposing a local path. */ }

const appEnv = { ...env, TWO_STAGING_PREFLIGHT_DB_READONLY: undefined };
let staticSafety = { pwa: false, csrf: false, proxy: false, health: false };
try {
  const [serviceWorker, securityCore, proxySource, healthSource] = await Promise.all([
    readFile(path.resolve(process.cwd(), "public", "sw.js"), "utf8"),
    readFile(path.resolve(process.cwd(), "src", "lib", "security-core.mjs"), "utf8"),
    readFile(path.resolve(process.cwd(), "src", "proxy.ts"), "utf8"),
    readFile(path.resolve(process.cwd(), "src", "app", "api", "health", "route.ts"), "utf8"),
  ]);
  staticSafety = {
    pwa: serviceWorker.includes("url.pathname.startsWith(\"/api/\")") && serviceWorker.includes("request.mode === \"navigate\"") && serviceWorker.includes("OFFLINE_URL"),
    csrf: securityCore.includes("export function getTrustedOrigins") && securityCore.includes("export function isSameOriginRequest") && !/x-forwarded-for|forwarded|x-forwarded-host/iu.test(securityCore),
    proxy: proxySource.includes("isStagingBasicAuthorizationAllowed") && proxySource.includes("isStagingCleanupRequestAuthorized") && proxySource.includes("Cache-Control\", \"no-store\"") && proxySource.includes("X-Robots-Tag"),
    health: healthSource.includes("status: 204") && !/process\.env|current_database|current_user/iu.test(healthSource),
  };
} catch { /* Missing static artifacts are reported as FAIL. */ }
let checks = buildStagingPreflight(appEnv, { caFileExists, migrationFiles, staticSafety });
const configCanConnect = checks.filter(({ status }) => status !== "BLOCKED").every(({ status }) => status === "PASS");

if (env.TWO_STAGING_PREFLIGHT_DB_READONLY === "1" && configCanConnect) {
  let pool;
  let client;
  let destroy = false;
  try {
    const targetEnv = { ...env, STAGING_DATABASE_CONFIRM: "I_UNDERSTAND_THIS_IS_STAGING_ONLY", STAGING_DB_SSL: "verify-full" };
    const target = assertStagingTarget(targetEnv);
    pool = new Pool({
      host: target.host,
      port: target.port,
      database: target.database,
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      ssl: { ca: caContent, rejectUnauthorized: true },
      options: "-c default_transaction_read_only=on",
      max: 1,
      connectionTimeoutMillis: 5000,
      statement_timeout: 8000,
    });
    client = await pool.connect();
    await client.query("BEGIN READ ONLY");
    const identity = await client.query("SELECT current_database() AS database, current_user AS role, 1 AS one");
    if (identity.rows[0]?.database !== target.database || identity.rows[0]?.role !== env.STAGING_DB_RUNTIME_ROLE || identity.rows[0]?.one !== 1) {
      throw new Error("Staging database identity did not match the reviewed configuration.");
    }
    const stateResult = await client.query(`
      SELECT
        EXISTS (
          SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S','f')
        ) AS has_public_objects,
        EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'schema_migrations' AND table_type = 'BASE TABLE'
        ) AS has_journal,
        EXISTS (
          SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'two_staging_meta' AND c.relname = 'baseline_install' AND c.relkind IN ('r','p')
        ) AS has_baseline_marker
    `);
    const state = classifyStagingDatabaseState(stateResult.rows[0]);
    if (state.kind === "inconsistent") throw new Error("Staging schema objects, journal, and baseline marker are inconsistent.");

    if (state.kind === "empty") {
      await checkStagingPermissions(client, target, env.STAGING_DB_RUNTIME_ROLE, env.STAGING_DB_MIGRATOR_ROLE);
    } else {
      await checkStagingSchema(client, target, env.STAGING_DB_RUNTIME_ROLE, env.STAGING_DB_MIGRATOR_ROLE);
      await checkStagingRls(client, target, env.STAGING_DB_RUNTIME_ROLE, env.STAGING_DB_MIGRATOR_ROLE);
    }

    let ledger;
    if (state.kind === "initialized") {
      const registered = await client.query("SELECT version FROM schema_migrations ORDER BY version");
      ledger = compareMigrationLedger(migrationFiles, registered.rows.map(({ version }) => version));
    }
    await client.query("ROLLBACK");
    checks = checks.filter(({ name }) => !["Состояние PostgreSQL, ledger и RLS"].includes(name));
    if (state.kind === "empty") appendEmptyDatabasePreflight(checks, { connection: { database: target.database } });
    else if (state.kind === "baseline-only") appendBaselineOnlyPreflight(checks, { connection: { database: target.database } });
    else appendDatabasePreflight(checks, { connection: { database: target.database }, ledger });
  } catch {
    if (client) {
      try { await client.query("ROLLBACK"); }
      catch { destroy = true; }
    }
    checks = checks.filter(({ name }) => name !== "Состояние PostgreSQL, ledger и RLS");
    checks.push({ name: "Staging PostgreSQL read-only", status: "FAIL", detail: "Подключение или проверка схемы не прошли; детали соединения скрыты, изменения не выполнялись." });
  } finally {
    client?.release(destroy);
    await pool?.end();
  }
} else if (env.TWO_STAGING_PREFLIGHT_DB_READONLY === "1") {
  checks = checks.map((check) => check.name === "Состояние PostgreSQL, ledger и RLS"
    ? { ...check, detail: "Read-only подключение не выполнялось: обязательные локальные проверки конфигурации не прошли." }
    : check);
}

const passCount = checks.filter(({ status }) => status === "PASS").length;
const failCount = checks.filter(({ status }) => status === "FAIL").length;
const blockedCount = checks.filter(({ status }) => status === "BLOCKED").length;
console.log("TWO staging preflight (no migrations, no writes, no SMTP/S3 requests)");
console.log(renderStagingPreflight(checks));
console.log(`Итого: PASS=${passCount} FAIL=${failCount} BLOCKED=${blockedCount}`);
process.exitCode = stagingPreflightExitCode(checks);
