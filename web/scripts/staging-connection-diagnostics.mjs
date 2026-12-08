import { readFile } from "node:fs/promises";
import { lookup as dnsLookup } from "node:dns/promises";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { Pool } from "pg";
import { assertStagingTarget } from "../src/lib/staging-config-core.mjs";
import { createStagingPoolConfig, formatStagingDatabaseDiagnostic } from "./staging-db-core.mjs";

const EXPECTED_STAGING_IPV4 = "109.73.199.107";
const EXPECTED_PRODUCTION_IPV4 = "104.171.139.181";
const STAGES = [
  ["Configuration and staging guard", "configuration"],
  ["DNS resolution", "dns"],
  ["TCP connection", "tcp"],
  ["PostgreSQL SSLRequest response", "sslrequest"],
  ["TLS handshake and certificate identity", "tls"],
  ["PostgreSQL authentication", "authentication"],
  ["Read-only SQL verification", "sql"],
];

function safeFailure(code) {
  const error = new Error("Staging connection diagnostic failed.");
  error.code = code;
  return error;
}

function waitForEvent(emitter, eventName, timeoutMs, timeoutCode = "ETIMEDOUT") {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(safeFailure(timeoutCode));
    }, timeoutMs);
    const onEvent = (...args) => { cleanup(); resolve(args); };
    const onError = (error) => { cleanup(); reject(error); };
    function cleanup() {
      clearTimeout(timer);
      emitter.removeListener(eventName, onEvent);
      emitter.removeListener("error", onError);
    }
    emitter.once(eventName, onEvent);
    emitter.once("error", onError);
  });
}

function connectTcp(host, port) {
  const socket = net.createConnection({ host, port });
  return waitForEvent(socket, "connect", 7000).then(() => socket, (error) => {
    socket.destroy();
    throw error;
  });
}

async function requestPostgresSsl(socket) {
  const responsePromise = waitForEvent(socket, "data", 5000);
  const packet = Buffer.alloc(8);
  packet.writeInt32BE(8, 0);
  packet.writeInt32BE(80877103, 4);
  socket.write(packet);
  const [response] = await responsePromise;
  const responseCode = response[0];
  if (responseCode === 0x4e) throw safeFailure("PG_SSL_NOT_SUPPORTED");
  if (responseCode !== 0x53) throw safeFailure("PG_SSL_INVALID_RESPONSE");
}

function establishVerifiedTls(socket, host, ssl) {
  const secureSocket = tls.connect({
    socket,
    host,
    servername: host,
    ca: ssl.ca,
    rejectUnauthorized: true,
    checkServerIdentity: tls.checkServerIdentity,
  });
  return waitForEvent(secureSocket, "secureConnect", 8000, "ERR_TLS_HANDSHAKE_TIMEOUT")
    .then(() => {
      if (secureSocket.authorized !== true) throw safeFailure("ERR_SSL_CERTIFICATE_VERIFY_FAILED");
      const identityError = tls.checkServerIdentity(host, secureSocket.getPeerCertificate());
      if (identityError) throw identityError;
      return secureSocket;
    }, (error) => {
      secureSocket.destroy();
      throw error;
    });
}

export async function runStagingConnectionDiagnostics({ env = process.env, output = console.log, dependencies = {} } = {}) {
  const lookup = dependencies.lookup ?? dnsLookup;
  const tcpConnect = dependencies.connectTcp ?? connectTcp;
  const sslRequest = dependencies.requestPostgresSsl ?? requestPostgresSsl;
  const tlsHandshake = dependencies.establishVerifiedTls ?? establishVerifiedTls;
  const readCa = dependencies.readCa ?? ((filePath) => readFile(filePath, "utf8"));
  const poolFactory = dependencies.createPool ?? ((config) => new Pool(config));
  const stages = [];
  let stageIndex = 0;
  let phase = "guard";
  let socket;
  let secureSocket;
  let pool;
  let client;
  let transactionOpen = false;
  let destroyClient = false;

  const record = (stage, status, detail) => {
    const row = { stage, status, detail };
    stages.push(row);
    output(`${status.padEnd(7)} ${stage}: ${detail}`);
  };

  try {
    let target;
    let poolConfig;
    try { target = assertStagingTarget(env, { requireOperation: true }); }
    catch (error) { throw Object.assign(error, { safeDiagnosticPhase: "guard" }); }
    phase = "configuration";
    const caPath = path.resolve(process.cwd(), env.STAGING_DB_CA_FILE || "");
    const certDirectory = path.resolve(process.cwd(), "certs") + path.sep;
    if (!caPath.startsWith(certDirectory)) throw new Error("Staging CA path must remain inside certs.");
    const caContent = await readCa(caPath);
    poolConfig = createStagingPoolConfig({ ...env, STAGING_DB_CA_CONTENT: caContent }, "runtime");
    if (poolConfig.host !== target.host || poolConfig.port !== target.port || poolConfig.database !== target.database ||
        poolConfig.ssl?.rejectUnauthorized !== true || poolConfig.ssl?.servername !== target.host || !poolConfig.ssl?.ca) {
      throw safeFailure("STAGING_DIAGNOSTIC_CONFIG_MISMATCH");
    }
    record(STAGES[stageIndex++][0], "PASS", "Exact staging target and verify-full TLS configuration validated; values suppressed.");

    phase = "dns";
    const addresses = await lookup(target.host, { all: true, verbatim: true });
    if (!Array.isArray(addresses) || addresses.length !== 1 || addresses[0]?.address !== EXPECTED_STAGING_IPV4 || addresses.some(({ address }) => address === EXPECTED_PRODUCTION_IPV4)) {
      throw safeFailure("STAGING_DNS_TARGET_MISMATCH");
    }
    record(STAGES[stageIndex++][0], "PASS", "Staging DNS resolution matched the expected address; address values suppressed.");

    phase = "tcp";
    socket = await tcpConnect(target.host, target.port);
    if (socket.remoteAddress && socket.remoteAddress !== EXPECTED_STAGING_IPV4 && socket.remoteAddress !== `::ffff:${EXPECTED_STAGING_IPV4}`) {
      throw safeFailure("STAGING_DNS_TARGET_MISMATCH");
    }
    record(STAGES[stageIndex++][0], "PASS", "TCP connection to the DNS hostname and configured port succeeded.");

    phase = "sslrequest";
    await sslRequest(socket);
    record(STAGES[stageIndex++][0], "PASS", "PostgreSQL accepted the SSLRequest.");

    phase = "tls";
    secureSocket = await tlsHandshake(socket, target.host, poolConfig.ssl);
    socket = null;
    record(STAGES[stageIndex++][0], "PASS", "TLS chain and DNS hostname verification succeeded.");
    secureSocket.destroy();
    secureSocket = null;

    phase = "authentication";
    pool = poolFactory(poolConfig);
    client = await pool.connect();
    record(STAGES[stageIndex++][0], "PASS", "PostgreSQL accepted the configured runtime credentials.");

    phase = "sql";
    await client.query("BEGIN READ ONLY");
    transactionOpen = true;
    const identity = await client.query("SELECT current_database() AS database, current_user AS role, 1 AS one");
    if (identity.rows[0]?.database !== target.database || identity.rows[0]?.role !== env.STAGING_DB_RUNTIME_ROLE || identity.rows[0]?.one !== 1) {
      const error = new Error("Staging connection identity verification failed.");
      error.safeDiagnosticCategory = "IDENTITY";
      throw error;
    }
    await client.query("ROLLBACK");
    transactionOpen = false;
    record(STAGES[stageIndex++][0], "PASS", "Read-only transaction, staging database identity, runtime role, and SELECT 1 succeeded.");
    return { ok: true, stages };
  } catch (error) {
    const failurePhase = error?.safeDiagnosticPhase ?? phase;
    record(STAGES[stageIndex][0], "FAIL", formatStagingDatabaseDiagnostic(error, failurePhase));
    stageIndex += 1;
    while (stageIndex < STAGES.length) record(STAGES[stageIndex++][0], "SKIPPED", "Not attempted after the previous stage failed.");
    return { ok: false, stages };
  } finally {
    if (transactionOpen && client) {
      try { await client.query("ROLLBACK"); }
      catch { destroyClient = true; }
    }
    if (client) client.release(destroyClient);
    if (pool) {
      try { await pool.end(); }
      catch { /* Do not replace the redacted stage result with a raw cleanup error. */ }
    }
    secureSocket?.destroy();
    socket?.destroy();
  }
}
