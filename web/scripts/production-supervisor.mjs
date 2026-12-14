import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isValidVapidConfig, parseNotificationSubscriptionSecret } from "../src/lib/notification-push-core.mjs";

export const WORKER_INTERVAL_MS = 60_000;
export const WORKER_TIMEOUT_MS = 45_000;
export const NEXT_STARTUP_TIMEOUT_MS = 90_000;
export const SHUTDOWN_GRACE_MS = 10_000;
const MAX_WORKER_RESPONSE_BYTES = 4096;
export const CLEANUP_INTERVAL_MS = 300_000;
export const CLEANUP_TIMEOUT_MS = 120_000;
const VALID_WORKER_FAILURES = new Set(["http", "invalid_response", "network", "timeout", "internal", "busy", "retrying"]);

function safePort(value) {
  const raw = value || "3000";
  if (typeof raw !== "string" || !/^[1-9]\d{0,4}$/u.test(raw)) return null;
  const port = Number(raw);
  return port <= 65535 ? port : null;
}

export function validateProductionSchedulerConfig(env, nodeVersion = process.versions.node) {
  const major = Number(String(nodeVersion).split(".")[0]);
  if (!Number.isInteger(major) || major < 22) throw new Error("Node.js 22 or newer is required.");
  if (env.NODE_ENV && env.NODE_ENV !== "production") throw new Error("Production scheduler cannot run outside production mode.");
  if (env.TWO_DEPLOYMENT_ENV === "staging") throw new Error("Production scheduler cannot run in staging.");

  const port = safePort(env.PORT);
  if (!port) throw new Error("Production scheduler port is invalid.");
  const secret = env.NOTIFICATION_WORKER_SECRET;
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("Notification worker configuration is incomplete.");
  }
  if (!parseNotificationSubscriptionSecret(env.NOTIFICATION_SUBSCRIPTION_SECRET) || !isValidVapidConfig(env)) {
    throw new Error("Notification delivery configuration is incomplete.");
  }
  const flag = env.TWO_STORAGE_CLEANUP_ENABLED;
  if (flag === undefined || flag === "0") return { port, secret };
  const cleanupSecret = env.STORAGE_CLEANUP_SECRET;
  if (flag !== "1" || !validCleanupSecret(cleanupSecret) || cleanupSecret === secret) {
    return { port, secret, cleanupInvalid: true };
  }
  return { port, secret, cleanupSecret };
}

function validCleanupSecret(value) {
  return typeof value === "string" && /^[!-~]{32,512}$/u.test(value);
}

function boundedStatus(status) {
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}

async function readBoundedResponseBody(response) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_WORKER_RESPONSE_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

/** Calls only the local, bearer-protected endpoint. Raw response/error data is discarded. */
export function createNotificationWorkerRequest(options) {
  return workerRequest(options, false);
}

export function createStorageCleanupRequest(options) {
  if (!validCleanupSecret(options.secret)) throw Error("Invalid cleanup configuration.");
  return workerRequest(options, true);
}

function workerRequest(options, cleanup) {
  const { port, secret, fetchImpl = fetch, timeoutMs = cleanup ? CLEANUP_TIMEOUT_MS : WORKER_TIMEOUT_MS } = options;
  if (!safePort(String(port)) || typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32
      || typeof fetchImpl !== "function" || !Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new Error("Notification worker request configuration is invalid.");
  }

  return async function requestWorker(parentSignal) {
    const controller = new AbortController();
    let timedOut = false;
    const abortFromParent = () => controller.abort();
    parentSignal?.addEventListener("abort", abortFromParent, { once: true });
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    timeout.unref?.();
    try {
      const url = cleanup ? localUrl(port, "/api/internal/storage-cleanup")
        : `http://127.0.0.1:${port}/api/internal/notification-delivery`;
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, ...(options.fast?{"x-two-fast":"1"}:{}) },
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal: controller.signal,
      });
      const body = await readBoundedResponseBody(response);
      if (body === null) {
        return { ok: false, category: "invalid_response", status: boundedStatus(response.status) };
      }
      let payload;
      try { payload = JSON.parse(body); }
      catch { return { ok: false, category: "invalid_response", status: boundedStatus(response.status) }; }
      if (cleanup) {
        const status = boundedStatus(response.status);
        if (status !== 200) return { ok: false, category: status === 409 ? "busy" : "http", status };
        const count = (n) => Number.isInteger(n) && n >= 0 && n <= 20;
        if (payload?.success !== true || !count(payload.deleted) || !count(payload.retrying)
            || payload.deleted + payload.retrying > 20) return { ok: false, category: "invalid_response", status };
        if (payload.retrying) return { ok: false, category: "retrying", status };
        return { ok: true, status };
      }
      if (response.status === 200 && payload?.ok === true) return { ok: true, status: 200 };
      return { ok: false, category: "http", status: boundedStatus(response.status) };
    } catch {
      return { ok: false, category: timedOut ? "timeout" : parentSignal?.aborted ? "internal" : "network" };
    } finally {
      clearTimeout(timeout);
      parentSignal?.removeEventListener("abort", abortFromParent);
    }
  };
}

function safeOutcome(value) {
  if (value?.ok === true) return { ok: true, status: boundedStatus(value.status) ?? 200 };
  const category = VALID_WORKER_FAILURES.has(value?.category) ? value.category : "internal";
  const status = boundedStatus(value?.status);
  return { ok: false, category, ...(status ? { status } : {}) };
}

/** Immediate first tick, then at most once per interval; errors never stop future ticks. */
export function createNonOverlappingScheduler({
  runOnce,
  onResult = () => {},
  intervalMs = WORKER_INTERVAL_MS,
  now = Date.now,
  schedule = setTimeout,
  cancel = clearTimeout,
}) {
  if (typeof runOnce !== "function" || typeof onResult !== "function" || !Number.isInteger(intervalMs) || intervalMs < 1) {
    throw new Error("Notification scheduler configuration is invalid.");
  }
  let stopped = false;
  let active = false;
  let timer = null;
  let controller = null;
  let currentRun = Promise.resolve();

  const tick = () => {
    if (stopped || active) return;
    active = true;
    const startedAt = now();
    controller = new AbortController();
    currentRun = (async () => {
      try {
        const result = safeOutcome(await runOnce(controller.signal));
        if (!stopped) {
          try { onResult(result); } catch { /* Logging must not stop scheduled recovery. */ }
        }
      } catch {
        if (!stopped) {
          try { onResult({ ok: false, category: "internal" }); } catch { /* Keep the scheduler alive. */ }
        }
      } finally {
        active = false;
        controller = null;
        if (!stopped) {
          const waitMs = Math.max(0, intervalMs - (now() - startedAt));
          timer = schedule(() => { timer = null; tick(); }, waitMs);
          timer?.unref?.();
        }
      }
    })();
    void currentRun;
  };

  return {
    start() { if (stopped || active || timer) return false; tick(); return true; },
    async stop() {
      stopped = true;
      if (timer) { cancel(timer); timer = null; }
      controller?.abort();
      await currentRun;
    },
    get isRunning() { return active; },
  };
}

function childExitPromise(child) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      child.removeListener("exit", onExit);
      child.removeListener("error", onError);
      resolve(result);
    };
    const onExit = (code, signal) => finish({ code, signal, spawnError: false });
    const onError = () => finish({ code: null, signal: null, spawnError: true });
    child.once("exit", onExit);
    child.once("error", onError);
  });
}

export async function stopChildGracefully(child, { graceMs = SHUTDOWN_GRACE_MS, wait = delay } = {}) {
  if (!child || child.exitCode !== null && child.exitCode !== undefined || child.signalCode) return { forced: false };
  const exited = childExitPromise(child);
  try { child.kill("SIGTERM"); } catch { return { forced: false }; }
  const stopped = await Promise.race([exited.then(() => true), wait(graceMs).then(() => false)]);
  if (stopped) return { forced: false };
  try { child.kill("SIGKILL"); } catch { return { forced: true }; }
  await Promise.race([exited, wait(1000)]);
  return { forced: true };
}

function localUrl(port, pathname) {
  return `http://127.0.0.1:${port}${pathname}`;
}

async function waitForHealth(port, childExited, fetchImpl = fetch, shutdownSignal) {
  const deadline = Date.now() + NEXT_STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (childExited() || shutdownSignal?.aborted) return false;
    const controller = new AbortController();
    const abortFromParent = () => controller.abort();
    shutdownSignal?.addEventListener("abort", abortFromParent, { once: true });
    const timeout = setTimeout(() => controller.abort(), 2000);
    timeout.unref?.();
    try {
      const response = await fetchImpl(localUrl(port, "/api/health"), {
        method: "GET", cache: "no-store", redirect: "error", signal: controller.signal,
      });
      if (response.status === 204) return true;
      await response.body?.cancel();
    } catch { /* Next may still be starting or restarting. */ }
    finally {
      clearTimeout(timeout);
      shutdownSignal?.removeEventListener("abort", abortFromParent);
    }
    if (shutdownSignal?.aborted) return false;
    try { await delay(1000, undefined, { signal: shutdownSignal }); }
    catch { return false; }
  }
  return false;
}

function safeLogWorkerResult(result, logger, name) {
  if (result.ok) {
    logger.info(`[${name}] tick result=PASS status=200`);
    return;
  }
  const status = result.status ? ` status=${result.status}` : "";
  logger.warn(`[${name}] tick result=FAIL category=${result.category}${status}`);
}

function nextCliPath() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, "..", "node_modules", "next", "dist", "bin", "next");
}

export async function runProductionSupervisor(config, {
  spawnImpl = spawn,
  fetchImpl = fetch,
  waitForHealthImpl = waitForHealth,
  delayImpl = delay,
  signalSource = process,
  logger = console,
} = {}) {
  let stopping = false;
  let currentChild = null;
  let schedulers = [];
  const stopSchedulers = () => Promise.all(schedulers.map(worker => worker.stop()));
  let shutdownPromise = null;
  const shutdownController = new AbortController();

  const requestShutdown = (signal) => {
    if (shutdownPromise) return shutdownPromise;
    stopping = true;
    shutdownController.abort();
    logger.info(`[notification-supervisor] received ${signal}; stopping scheduler and Next.js.`);
    const schedulerStopped = stopSchedulers();
    shutdownPromise = (async () => {
      if (currentChild) await stopChildGracefully(currentChild, { wait: delayImpl });
      await Promise.race([schedulerStopped, delayImpl(5000)]);
      logger.info("[notification-supervisor] shutdown complete.");
    })();
    return shutdownPromise;
  };

  const onSigterm = () => { void requestShutdown("SIGTERM"); };
  const onSigint = () => { void requestShutdown("SIGINT"); };
  signalSource.once("SIGTERM", onSigterm);
  signalSource.once("SIGINT", onSigint);

  let restartDelay = 1000;
  let healthyAt = 0;
  try {
    logger.info("[notification-supervisor] configuration accepted; credentials suppressed.");
    if (config.cleanupInvalid) logger.warn("[storage-cleanup-scheduler] disabled category=configuration");
    while (!stopping) {
      let child;
      try {
        child = spawnImpl(process.execPath, [nextCliPath(), "start", "--hostname", "0.0.0.0", "--port", String(config.port)], {
          cwd: process.cwd(),
          env: { ...process.env, NODE_ENV: "production" },
          stdio: "inherit",
        });
      } catch {
        logger.error("[notification-supervisor] Next.js process could not be started.");
        try { await delayImpl(restartDelay, undefined, { signal: shutdownController.signal }); } catch { /* Shutting down. */ }
        restartDelay = Math.min(restartDelay * 2, 30_000);
        continue;
      }
      currentChild = child;
      const exited = childExitPromise(child);
      const ready = await Promise.race([
        waitForHealthImpl(config.port, () => stopping, fetchImpl, shutdownController.signal),
        exited.then(() => false),
      ]);
      if (stopping) break;
      if (ready) {
        healthyAt = Date.now();
        logger.info("[notification-supervisor] Next.js health check passed.");
        const quick=process.env.TWO_MESSAGING_ENABLED==="1" && process.env.TWO_MESSENGER_PUSH_ENABLED==="1";
        let calendarDue=0;
        schedulers = [createNonOverlappingScheduler({
          intervalMs:quick?2000:WORKER_INTERVAL_MS,
          runOnce: signal=>{
            const fast=quick && Date.now()<calendarDue;
            if(!fast)calendarDue=Date.now()+WORKER_INTERVAL_MS;
            return createNotificationWorkerRequest({ port: config.port, secret: config.secret, fetchImpl, fast })(signal);
          },
          onResult: (result) => safeLogWorkerResult(result, logger, "notification-scheduler"),
        })];
        if (config.cleanupSecret) {
          schedulers.push(createNonOverlappingScheduler({
            intervalMs: CLEANUP_INTERVAL_MS,
            runOnce: createStorageCleanupRequest({ port: config.port, secret: config.cleanupSecret, fetchImpl }),
            onResult: (result) => safeLogWorkerResult(result, logger, "storage-cleanup-scheduler"),
          }));
        }
        for (const worker of schedulers) worker.start();
      } else {
        logger.error("[notification-supervisor] Next.js did not become healthy; restarting it.");
        await stopChildGracefully(child, { wait: delayImpl });
      }

      const result = await exited;
      if (schedulers.length) await Promise.race([stopSchedulers(), delayImpl(5000)]);
      schedulers = [];
      currentChild = null;
      if (stopping) break;
      if (healthyAt && Date.now() - healthyAt >= 60_000) restartDelay = 1000;
      healthyAt = 0;
      const signal = typeof result.signal === "string" && /^[A-Z0-9]+$/u.test(result.signal) ? result.signal : "none";
      const code = Number.isInteger(result.code) ? result.code : "unknown";
      logger.error(`[notification-supervisor] Next.js exited code=${code} signal=${signal}; restarting.`);
      try { await delayImpl(restartDelay, undefined, { signal: shutdownController.signal }); } catch { /* Shutting down. */ }
      restartDelay = Math.min(restartDelay * 2, 30_000);
    }
  } finally {
    signalSource.removeListener("SIGTERM", onSigterm);
    signalSource.removeListener("SIGINT", onSigint);
    if (shutdownPromise) await shutdownPromise;
    else {
      if (schedulers.length) await Promise.race([stopSchedulers(), delayImpl(5000)]);
      if (currentChild) await stopChildGracefully(currentChild, { wait: delayImpl });
    }
  }
}

async function main() {
  let config;
  try { config = validateProductionSchedulerConfig(process.env); }
  catch {
    console.error("[notification-supervisor] configuration refused; required production settings are invalid or incomplete.");
    process.exitCode = 1;
    return;
  }
  await runProductionSupervisor(config);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
