function parseHost(value) {
  if (typeof value !== "string" || !value || value !== value.trim() || /[\s/\\\0]/u.test(value)) {
    throw new Error("Database target contains an invalid host.");
  }
  return value;
}

function parseDatabase(value) {
  if (typeof value !== "string" || !value || value !== value.trim() || /[\s/\\\0]/u.test(value)) {
    throw new Error("Database target contains an invalid database name.");
  }
  return value;
}

function parsePort(value, label) {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || !/^[1-9]\d{0,4}$/u.test(text)) {
    throw new Error(`${label} must be a canonical port number from 1 to 65535.`);
  }
  const port = Number(text);
  if (port > 65535) throw new Error(`${label} must be a canonical port number from 1 to 65535.`);
  return port;
}

function actualTarget(env) {
  return {
    host: parseHost(env.DB_HOST),
    port: parsePort(env.DB_PORT, "DB_PORT"),
    database: parseDatabase(env.DB_NAME),
  };
}

function parseTargets(raw, name, allowEmpty = false) {
  if (typeof raw !== "string" || !raw) throw new Error(`${name} must be configured before this database operation.`);
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new Error(`${name} must be a JSON array of {"host","port","database"} entries.`); }
  if (!Array.isArray(parsed) || (!allowEmpty && parsed.length === 0)) {
    throw new Error(`${name} must be a non-empty JSON array of {"host","port","database"} entries.`);
  }
  return parsed.map((entry) => {
    if (!entry || typeof entry !== "object") throw new Error(`${name} contains an invalid database target.`);
    return {
      host: parseHost(entry.host),
      port: parsePort(entry.port, `${name} target port`),
      database: parseDatabase(entry.database),
    };
  });
}

function sameTarget(left, right) {
  return left.host === right.host && left.port === right.port && left.database === right.database;
}

/** Fail closed unless the exact database target is explicitly allowlisted and not production. */
export function assertNonProductionDbTarget(env, operation) {
  if (!new Set(["migrate", "check", "baseline"]).has(operation)) throw new Error("Unknown database operation.");
  if (env.NODE_ENV === "production") throw new Error("Database operation blocked from a production application environment.");
  if (env.APP_URL) {
    let appHost;
    try { appHost = new URL(env.APP_URL).hostname.toLowerCase(); } catch { throw new Error("APP_URL is invalid; refusing database operation."); }
    if (appHost === "only-two.ru" || appHost.endsWith(".only-two.ru")) {
      throw new Error("Database operation blocked for the production application origin.");
    }
  }
  const target = actualTarget(env);

  const productionTargets = parseTargets(env.PRODUCTION_DB_TARGETS, "PRODUCTION_DB_TARGETS");
  if (productionTargets.some((candidate) => sameTarget(candidate, target))) {
    throw new Error("Database operation blocked: target matches a configured production database.");
  }

  const allowedTargets = parseTargets(env.NONPRODUCTION_DB_ALLOWLIST, "NONPRODUCTION_DB_ALLOWLIST");
  if (allowedTargets.some((candidate) => productionTargets.some((production) => sameTarget(candidate, production)))) {
    throw new Error("Database operation blocked: a production target is present in the non-production allowlist.");
  }
  if (!allowedTargets.some((candidate) => sameTarget(candidate, target))) {
    throw new Error("Database operation blocked: DB_HOST/DB_PORT/DB_NAME are not in NONPRODUCTION_DB_ALLOWLIST.");
  }

  const requiredFlag = operation === "migrate"
    ? "ALLOW_NONPRODUCTION_DB_MIGRATIONS"
    : operation === "check"
      ? "ALLOW_NONPRODUCTION_DB_CHECK"
      : "ALLOW_NONPRODUCTION_DB_SCHEMA";
  if (env[requiredFlag] !== "1") throw new Error(`Set ${requiredFlag}=1 after confirming the allowlisted non-production database target.`);
  return target;
}

/** A narrowly scoped exception for a single, separately authorized production migration. */
export function assertExplicitProductionMigrationTarget(env) {
  if (env.ALLOW_PRODUCTION_MIGRATION_ONCE !== "1") {
    throw new Error("Production migration refused: ALLOW_PRODUCTION_MIGRATION_ONCE=1 is required.");
  }

  const target = actualTarget(env);
  const approvedTarget = {
    host: parseHost(env.ONE_TIME_PRODUCTION_DB_HOST),
    port: parsePort(env.ONE_TIME_PRODUCTION_DB_PORT, "ONE_TIME_PRODUCTION_DB_PORT"),
    database: parseDatabase(env.ONE_TIME_PRODUCTION_DB_NAME),
  };
  if (!sameTarget(target, approvedTarget)) {
    throw new Error("Production migration refused: DB_HOST/DB_PORT/DB_NAME do not match the one-time production target.");
  }

  const productionTargets = parseTargets(env.PRODUCTION_DB_TARGETS, "PRODUCTION_DB_TARGETS");
  if (!productionTargets.some((candidate) => sameTarget(candidate, target))) {
    throw new Error("Production migration refused: target does not match PRODUCTION_DB_TARGETS.");
  }

  const allowedTargets = parseTargets(env.NONPRODUCTION_DB_ALLOWLIST, "NONPRODUCTION_DB_ALLOWLIST");
  if (allowedTargets.some((candidate) => sameTarget(candidate, target))) {
    throw new Error("Production migration refused: production target is present in NONPRODUCTION_DB_ALLOWLIST.");
  }
  if (allowedTargets.some((candidate) => productionTargets.some((production) => sameTarget(candidate, production)))) {
    throw new Error("Production migration refused: a production target is present in NONPRODUCTION_DB_ALLOWLIST.");
  }

  return target;
}

/** A separately approved, full production migration queue. */
export function assertExplicitProductionMigrationsTarget(env) {
  if (env.ALLOW_PRODUCTION_MIGRATIONS !== "1") {
    throw new Error("Production migration queue refused: ALLOW_PRODUCTION_MIGRATIONS=1 is required.");
  }

  const target = actualTarget(env);
  const approvedTarget = {
    host: parseHost(env.PRODUCTION_MIGRATIONS_DB_HOST),
    port: parsePort(env.PRODUCTION_MIGRATIONS_DB_PORT, "PRODUCTION_MIGRATIONS_DB_PORT"),
    database: parseDatabase(env.PRODUCTION_MIGRATIONS_DB_NAME),
  };
  if (!sameTarget(target, approvedTarget)) {
    throw new Error("Production migration queue refused: DB_HOST/DB_PORT/DB_NAME do not match the separately approved target.");
  }

  const productionTargets = parseTargets(env.PRODUCTION_DB_TARGETS, "PRODUCTION_DB_TARGETS");
  if (!productionTargets.some((candidate) => sameTarget(candidate, target))) {
    throw new Error("Production migration queue refused: target does not match PRODUCTION_DB_TARGETS.");
  }

  const allowedTargets = env.NONPRODUCTION_DB_ALLOWLIST === undefined
    ? []
    : parseTargets(env.NONPRODUCTION_DB_ALLOWLIST, "NONPRODUCTION_DB_ALLOWLIST", true);
  if (allowedTargets.some((candidate) => sameTarget(candidate, target))) {
    throw new Error("Production migration queue refused: target is present in NONPRODUCTION_DB_ALLOWLIST.");
  }
  if (allowedTargets.some((candidate) => productionTargets.some((production) => sameTarget(candidate, production)))) {
    throw new Error("Production migration queue refused: a production target is present in NONPRODUCTION_DB_ALLOWLIST.");
  }

  return target;
}

function assertExplicitProductionOperatorTarget(env, flagName, operationLabel) {
  if (env.NODE_ENV !== "production") {
    throw new Error(`${operationLabel} is available only in the production application environment.`);
  }
  if (env[flagName] !== "1") throw new Error(`${operationLabel} requires ${flagName}=1 for this process.`);

  const appUrl = env.APP_URL;
  let parsedAppUrl;
  try { parsedAppUrl = new URL(appUrl); } catch { throw new Error(`${operationLabel} requires a valid production APP_URL.`); }
  if (parsedAppUrl.protocol !== "https:" || parsedAppUrl.username || parsedAppUrl.password ||
      parsedAppUrl.pathname !== "/" || parsedAppUrl.search || parsedAppUrl.hash ||
      !new Set(["only-two.ru", "www.only-two.ru"]).has(parsedAppUrl.hostname.toLowerCase())) {
    throw new Error(`${operationLabel} is restricted to the canonical production application origin.`);
  }

  const target = actualTarget(env);
  if (target.database !== "default_db") throw new Error(`${operationLabel} is restricted to the confirmed default_db database.`);
  const approvedTarget = {
    host: parseHost(env.PRODUCTION_OPERATION_DB_HOST),
    port: parsePort(env.PRODUCTION_OPERATION_DB_PORT, "PRODUCTION_OPERATION_DB_PORT"),
    database: parseDatabase(env.PRODUCTION_OPERATION_DB_NAME),
  };
  if (!sameTarget(target, approvedTarget)) throw new Error(`${operationLabel} refused: active DB target does not exactly match the one-time operator target.`);

  const productionTargets = parseTargets(env.PRODUCTION_DB_TARGETS, "PRODUCTION_DB_TARGETS");
  if (!productionTargets.some((candidate) => sameTarget(candidate, target))) {
    throw new Error(`${operationLabel} refused: active target is not in PRODUCTION_DB_TARGETS.`);
  }
  const nonProductionTargets = env.NONPRODUCTION_DB_ALLOWLIST === undefined
    ? []
    : parseTargets(env.NONPRODUCTION_DB_ALLOWLIST, "NONPRODUCTION_DB_ALLOWLIST", true);
  if (nonProductionTargets.some((candidate) => sameTarget(candidate, target)) ||
      nonProductionTargets.some((candidate) => productionTargets.some((production) => sameTarget(candidate, production)))) {
    throw new Error(`${operationLabel} refused: production and non-production database target lists overlap.`);
  }
  return target;
}

/** Exact, one-process-only gate for a transactionally read-only production preflight. */
export function assertExplicitProductionReadOnlyPreflightTarget(env) {
  return assertExplicitProductionOperatorTarget(env, "ALLOW_PRODUCTION_READONLY_PREFLIGHT", "Production read-only preflight");
}

/** Separate one-process-only gate for the explicitly confirmed production thumbnail backfill. */
export function assertExplicitProductionThumbnailBackfillTarget(env) {
  return assertExplicitProductionOperatorTarget(env, "ALLOW_PRODUCTION_THUMBNAIL_BACKFILL", "Production thumbnail backfill");
}
