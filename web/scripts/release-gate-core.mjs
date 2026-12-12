function parseTargets(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const normalized = [];
    for (const item of parsed) {
      if (!item || typeof item.host !== "string" || !item.host || item.host !== item.host.trim() ||
          typeof item.database !== "string" || !item.database || item.database !== item.database.trim() ||
          !/^[1-9]\d{0,4}$/u.test(String(item.port)) || Number(item.port) > 65535) return null;
      normalized.push({ host: item.host, port: Number(item.port), database: item.database });
    }
    return normalized;
  } catch {
    return null;
  }
}

function parseLocalOrigin(raw) {
  try {
    const url = new URL(raw ?? "");
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function matchesTarget(left, right) {
  return left.host === right.host && left.port === right.port && left.database === right.database;
}

export function validateFullReleaseGate(env) {
  const problems = [];
  const requireValue = (name) => { if (!env[name]) problems.push(`${name} is required`); };
  if (env.TWO_RELEASE_GATE_FULL !== "1") problems.push("TWO_RELEASE_GATE_FULL must explicitly equal 1");

  for (const name of ["TWO_ENABLE_PG_INTEGRATION_TESTS", "TWO_ENABLE_S3_INTEGRATION_TESTS", "TWO_ENABLE_API_SMOKE_TESTS"]) {
    if (env[name] !== "1") problems.push(`${name} must explicitly equal 1`);
  }
  if (env.TWO_TEST_DB_DISPOSABLE !== "I_UNDERSTAND_THIS_DATABASE_IS_FOR_TESTS_ONLY") {
    problems.push("TWO_TEST_DB_DISPOSABLE must confirm a disposable database");
  }
  for (const name of [
    "TWO_TEST_DB_HOST", "TWO_TEST_DB_PORT", "TWO_TEST_DB_NAME", "TWO_TEST_DB_USER", "TWO_TEST_DB_PASSWORD",
    "TWO_TEST_DB_RUNTIME_USER", "TWO_TEST_DB_RUNTIME_PASSWORD", "TWO_TEST_DB_RUNTIME_ROLE",
    "TWO_TEST_DB_ALLOWLIST", "PRODUCTION_DB_TARGETS", "TWO_TEST_S3_ENDPOINT", "TWO_TEST_S3_REGION",
    "TWO_TEST_S3_BUCKET", "TWO_TEST_S3_ACCESS_KEY_ID", "TWO_TEST_S3_SECRET_ACCESS_KEY", "TWO_TEST_S3_ALLOWLIST",
    "TWO_TEST_APP_URL", "TWO_E2E_APP_URL",
  ]) requireValue(name);

  const dbTarget = env.TWO_TEST_DB_HOST && env.TWO_TEST_DB_PORT && env.TWO_TEST_DB_NAME
    ? { host: env.TWO_TEST_DB_HOST, port: Number(env.TWO_TEST_DB_PORT), database: env.TWO_TEST_DB_NAME }
    : null;
  const dbAllowlist = parseTargets(env.TWO_TEST_DB_ALLOWLIST);
  const productionTargets = parseTargets(env.PRODUCTION_DB_TARGETS);
  if (env.TWO_TEST_DB_ALLOWLIST && !dbAllowlist) problems.push("TWO_TEST_DB_ALLOWLIST has an invalid exact-target format");
  if (env.PRODUCTION_DB_TARGETS && !productionTargets) problems.push("PRODUCTION_DB_TARGETS has an invalid exact-target format");
  if (!dbAllowlist || !productionTargets) problems.push("both PostgreSQL exact-target lists must be non-empty JSON arrays");
  if (dbTarget && dbAllowlist && !dbAllowlist.some((item) => matchesTarget(item, dbTarget))) problems.push("PostgreSQL test target is not allowlisted");
  if (dbTarget && productionTargets?.some((item) => matchesTarget(item, dbTarget))) problems.push("PostgreSQL test target overlaps a production target");
  if (dbTarget && (dbTarget.host !== dbTarget.host.trim() || dbTarget.database !== dbTarget.database.trim() ||
      !/^[1-9]\d{0,4}$/u.test(env.TWO_TEST_DB_PORT) || dbTarget.port > 65535)) problems.push("PostgreSQL test target is ambiguous");
  if (env.TWO_TEST_DB_USER && env.TWO_TEST_DB_RUNTIME_USER &&
      (env.TWO_TEST_DB_USER === env.TWO_TEST_DB_RUNTIME_USER || env.TWO_TEST_DB_RUNTIME_USER !== env.TWO_TEST_DB_RUNTIME_ROLE)) {
    problems.push("PostgreSQL runtime and migrator roles must be distinct and canonical");
  }
  if (env.TWO_TEST_DB_SSL !== undefined && !["0", "1"].includes(env.TWO_TEST_DB_SSL)) problems.push("TWO_TEST_DB_SSL must equal 0 or 1");
  if (env.TWO_TEST_DB_SSL === "1") requireValue("TWO_TEST_DB_CA_FILE");

  let s3Allowlist = null;
  if (env.TWO_TEST_S3_ALLOWLIST) {
    try { s3Allowlist = JSON.parse(env.TWO_TEST_S3_ALLOWLIST); } catch { /* Reported below. */ }
  }
  let s3Target = null;
  try {
    const endpoint = new URL(env.TWO_TEST_S3_ENDPOINT ?? "");
    if (endpoint.protocol === "https:" && endpoint.origin === "https://s3.twcstorage.ru" && !endpoint.username && !endpoint.password &&
        ["", "/"].includes(endpoint.pathname) && !endpoint.search && !endpoint.hash && env.TWO_TEST_S3_REGION === "ru-1" &&
        /^two-test-[a-z0-9](?:[a-z0-9.-]{1,61}[a-z0-9])$/u.test(env.TWO_TEST_S3_BUCKET ?? "")) {
      s3Target = { endpoint: endpoint.origin, region: env.TWO_TEST_S3_REGION, bucket: env.TWO_TEST_S3_BUCKET };
    }
  } catch { /* Reported below. */ }
  if (!s3Target) problems.push("S3 integration target must be an allowlisted HTTPS two-test Timeweb bucket in ru-1");
  if (!Array.isArray(s3Allowlist) || !s3Allowlist.some((item) => item?.endpoint === s3Target?.endpoint && item?.region === s3Target?.region && item?.bucket === s3Target?.bucket)) {
    problems.push("TWO_TEST_S3_ALLOWLIST must exactly contain the test bucket target");
  }
  if (s3Target?.bucket === env.S3_BUCKET) problems.push("S3 test bucket must not match the application bucket");
  const apiOrigin = parseLocalOrigin(env.TWO_TEST_APP_URL);
  const e2eOrigin = parseLocalOrigin(env.TWO_E2E_APP_URL);
  if (!apiOrigin) problems.push("TWO_TEST_APP_URL must be an HTTP origin on 127.0.0.1");
  if (!e2eOrigin) problems.push("TWO_E2E_APP_URL must be an HTTP origin on 127.0.0.1");

  return { ok: problems.length === 0, problems };
}
