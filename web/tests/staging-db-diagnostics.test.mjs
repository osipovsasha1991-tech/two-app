import assert from "node:assert/strict";
import test from "node:test";
import { formatStagingDatabaseDiagnostic } from "../scripts/staging-db-core.mjs";
import { runStagingConnectionDiagnostics } from "../scripts/staging-connection-diagnostics.mjs";

const stageHost = "stage-db.example.invalid";
function diagnosticEnv() {
  return {
    TWO_DEPLOYMENT_ENV: "staging",
    ALLOW_STAGING_DATABASE_OPERATION: "1",
    STAGING_DATABASE_CONFIRM: "I_UNDERSTAND_THIS_IS_STAGING_ONLY",
    STAGING_DB_SSL: "verify-full",
    STAGING_DB_CA_FILE: "certs/timeweb-staging-root.crt",
    STAGING_DB_CA_CONTENT: "test-ca",
    STAGING_DB_HOST: stageHost,
    STAGING_DB_PORT: "5432",
    STAGING_DB_NAME: "two_stage",
    STAGING_DB_TARGETS: JSON.stringify([{ host: stageHost, port: 5432, database: "two_stage" }]),
    PRODUCTION_DB_TARGETS: JSON.stringify([{ host: "wise-dunnock.example.invalid", port: 5432, database: "default_db" }]),
    STAGING_DB_RUNTIME_ROLE: "two_stage_runtime",
    STAGING_DB_RUNTIME_PASSWORD: "do-not-print-test-password",
  };
}

function passingDependencies(overrides = {}) {
  const trace = {};
  const client = {
    released: false,
    async query(sql) {
      if (sql === "SELECT current_database() AS database, current_user AS role, 1 AS one") return { rows: [{ database: "two_stage", role: "two_stage_runtime", one: 1 }] };
      return { rows: [] };
    },
    release() { this.released = true; },
  };
  const pool = {
    async connect() { return client; },
    async end() {},
  };
  return {
    client,
    trace,
    dependencies: {
      lookup: async (host, options) => { trace.lookup = { host, options }; return [{ address: "109.73.199.107", family: 4 }]; },
      readCa: async () => "test-ca",
      connectTcp: async () => ({ remoteAddress: "109.73.199.107", destroy() {} }),
      requestPostgresSsl: async () => {},
      establishVerifiedTls: async (_socket, host, ssl) => { trace.tls = { host, ssl }; return { destroy() {} }; },
      createPool: (config) => { trace.pg = config; return pool; },
      ...overrides,
    },
  };
}

const cases = [
  ["ENOTFOUND", "DNS"],
  ["ETIMEDOUT", "TCP_TIMEOUT"],
  ["ECONNREFUSED", "CONNECTION_REFUSED"],
  ["ERR_SSL_WRONG_VERSION_NUMBER", "TLS_HANDSHAKE"],
  ["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "TLS_CA"],
  ["ERR_TLS_CERT_ALTNAME_INVALID", "TLS_NAME"],
  ["28P01", "AUTHENTICATION"],
  ["3D000", "DATABASE_MISSING"],
  ["42501", "PERMISSIONS"],
];

for (const [code, category] of cases) {
  test(`staging connection diagnostics classify ${code} as ${category}`, () => {
    const error = Object.assign(new Error("untrusted host, password, and connection URL"), { code });
    const message = formatStagingDatabaseDiagnostic(error, "connection");
    assert.match(message, new RegExp(`^\\[${category}\\]`, "u"));
    assert.ok(message.includes(`(${code}).`));
    assert.doesNotMatch(message, /untrusted|password|connection URL/iu);
  });
}

test("staging diagnostics never include exception text or unknown error codes", () => {
  const secret = "pw=not-for-output host=prod.example.invalid token=secret-value";
  const error = Object.assign(new Error(secret), { code: "CUSTOM_SECRET_CODE" });
  const message = formatStagingDatabaseDiagnostic(error, "connection");
  assert.equal(message, "[CONNECTION] Connection failed with an unclassified transport error; no connection details were exposed.");
  assert.doesNotMatch(message, /not-for-output|prod\.example|secret-value|CUSTOM_SECRET_CODE/iu);
});

test("nested AggregateError and cause transport codes are discovered without printing nested messages", () => {
  const nested = Object.assign(new Error("secret DNS detail and password"), { code: "ENOTFOUND" });
  const aggregate = new AggregateError([new Error("wrapper secret")], "outer private detail", { cause: nested });
  const message = formatStagingDatabaseDiagnostic(aggregate, "connection");
  assert.match(message, /^\[DNS\].*\(ENOTFOUND\)/u);
  assert.doesNotMatch(message, /secret|password|private detail/iu);
});

test("connection diagnostics report every successful stage with fake transport dependencies only", async () => {
  const output = [];
  const { client, dependencies, trace } = passingDependencies();
  const result = await runStagingConnectionDiagnostics({ env: diagnosticEnv(), output: (line) => output.push(line), dependencies });
  assert.equal(result.ok, true);
  assert.deepEqual(result.stages.map(({ status }) => status), Array(7).fill("PASS"));
  assert.ok(result.stages.some(({ stage, status }) => status === "PASS" && stage.startsWith("TLS handshake")));
  assert.ok(result.stages.some(({ stage, status }) => status === "PASS" && stage === "PostgreSQL authentication"));
  assert.ok(result.stages.some(({ stage, status }) => status === "PASS" && stage === "Read-only SQL verification"));
  assert.equal(client.released, true);
  assert.equal(trace.lookup.host, stageHost);
  assert.equal(trace.tls.host, stageHost);
  assert.equal(trace.tls.ssl.servername, stageHost);
  assert.equal(trace.tls.ssl.rejectUnauthorized, true);
  assert.equal(trace.tls.ssl.ca, "test-ca");
  assert.equal(trace.pg.host, stageHost);
  assert.equal(trace.pg.port, 5432);
  assert.equal(trace.pg.database, "two_stage");
  assert.equal(trace.pg.user, "two_stage_runtime");
  assert.ok(!output.join("\n").includes(diagnosticEnv().STAGING_DB_RUNTIME_PASSWORD));
});

test("DNS transport failures fail at DNS and skip every later stage without leaking nested secrets", async () => {
  const output = [];
  const secret = "private-hostname password=hidden";
  const wrapped = new AggregateError([Object.assign(new Error(secret), { code: "ENOTFOUND" })], "wrapper");
  const { dependencies } = passingDependencies({ lookup: async () => { throw wrapped; } });
  const result = await runStagingConnectionDiagnostics({ env: diagnosticEnv(), output: (line) => output.push(line), dependencies });
  assert.equal(result.ok, false);
  assert.deepEqual(result.stages.map(({ status }) => status), ["PASS", "FAIL", "SKIPPED", "SKIPPED", "SKIPPED", "SKIPPED", "SKIPPED"]);
  assert.match(output[1], /\[DNS\].*ENOTFOUND/u);
  assert.doesNotMatch(output.join("\n"), /private-hostname|hidden/iu);
});

test("PostgreSQL SSLRequest rejection is identified before TLS or authentication", async () => {
  const output = [];
  const { dependencies } = passingDependencies({
    requestPostgresSsl: async () => { throw Object.assign(new Error("private server response"), { code: "PG_SSL_NOT_SUPPORTED" }); },
  });
  const result = await runStagingConnectionDiagnostics({ env: diagnosticEnv(), output: (line) => output.push(line), dependencies });
  assert.equal(result.ok, false);
  assert.deepEqual(result.stages.map(({ status }) => status), ["PASS", "PASS", "PASS", "FAIL", "SKIPPED", "SKIPPED", "SKIPPED"]);
  assert.match(output[3], /\[TLS_HANDSHAKE\]/u);
  assert.doesNotMatch(output.join("\n"), /private server response/iu);
});

test("diagnostic configuration retains the DNS hostname, CA verification, and explicit server name", async () => {
  const { createStagingPoolConfig } = await import("../scripts/staging-db-core.mjs");
  const env = diagnosticEnv();
  const config = createStagingPoolConfig(env, "runtime");
  assert.equal(config.host, stageHost);
  assert.equal(config.port, 5432);
  assert.equal(config.database, "two_stage");
  assert.equal(config.ssl.servername, stageHost);
  assert.equal(config.ssl.rejectUnauthorized, true);
  assert.equal(config.ssl.ca, "test-ca");
  assert.equal(config.user, "two_stage_runtime");
  assert.equal(config.password, "do-not-print-test-password");
});

test("configuration, target guard, and internal check failures have distinct fixed diagnostics", () => {
  assert.match(formatStagingDatabaseDiagnostic(new Error("sensitive"), "configuration"), /^\[CONFIGURATION\]/u);
  assert.match(formatStagingDatabaseDiagnostic(new Error("sensitive"), "guard"), /^\[STAGING_GUARD\]/u);
  assert.match(formatStagingDatabaseDiagnostic(new Error("sensitive"), "internal"), /^\[STAGING_CHECK\]/u);
  const permissionFailure = Object.assign(new Error("secret-bearing internal details"), { safeDiagnosticCategory: "PERMISSIONS" });
  assert.equal(formatStagingDatabaseDiagnostic(permissionFailure, "internal"), "[PERMISSIONS] The staging role attributes or grants do not meet the required policy.");
  assert.doesNotMatch(formatStagingDatabaseDiagnostic(permissionFailure, "internal"), /secret-bearing/iu);
  const adminFailure = Object.assign(new Error("secret-bearing SQL and host details"), { code: "42501", safePermissionStep: "admin-grant-migrator-create" });
  assert.equal(formatStagingDatabaseDiagnostic(adminFailure, "connection"), "[PERMISSIONS] PostgreSQL denied GRANT USAGE, CREATE to the migration role on public for the administrative role (42501).");
  assert.doesNotMatch(formatStagingDatabaseDiagnostic(adminFailure, "connection"), /secret-bearing|SQL and host/iu);
  assert.match(formatStagingDatabaseDiagnostic(Object.assign(new Error("private"), { code: "42501" }), "connection"), /role executing this staging operation/u);
});
