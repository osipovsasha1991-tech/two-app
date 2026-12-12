import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createSingleFlight } from "../src/lib/single-flight-core.mjs";
import {
  createNonOverlappingScheduler,
  createNotificationWorkerRequest,
  stopChildGracefully,
  validateProductionSchedulerConfig,
  runProductionSupervisor,
  WORKER_INTERVAL_MS,
  WORKER_TIMEOUT_MS,
} from "../scripts/production-supervisor.mjs";

const workerSecret = "unit-test-worker-secret-that-is-never-logged";
const subscriptionSecret = Buffer.alloc(32, 7).toString("base64url");
const publicKey = Buffer.alloc(65, 8).toString("base64url");
const privateKey = Buffer.alloc(32, 9).toString("base64url");

function validEnv(overrides = {}) {
  return {
    PORT: "3000",
    NODE_ENV: "production",
    WEB_PUSH_VAPID_PUBLIC_KEY: publicKey,
    WEB_PUSH_VAPID_PRIVATE_KEY: privateKey,
    WEB_PUSH_CONTACT: "mailto:ops@example.org",
    NOTIFICATION_WORKER_SECRET: workerSecret,
    NOTIFICATION_SUBSCRIPTION_SECRET: subscriptionSecret,
    ...overrides,
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("production scheduler validates Node 22, production mode and all five server-side push settings", () => {
  assert.deepEqual(validateProductionSchedulerConfig(validEnv(), "22.0.0"), { port: 3000, secret: workerSecret });
  assert.throws(() => validateProductionSchedulerConfig(validEnv({ NODE_ENV: "development" }), "22.0.0"), /outside production/u);
  assert.throws(() => validateProductionSchedulerConfig(validEnv({ TWO_DEPLOYMENT_ENV: "staging" }), "22.0.0"), /cannot run in staging/u);
  assert.throws(() => validateProductionSchedulerConfig(validEnv({ PORT: "0" }), "22.0.0"), /port is invalid/u);
  assert.throws(() => validateProductionSchedulerConfig(validEnv({ NOTIFICATION_WORKER_SECRET: "short" }), "22.0.0"), /worker configuration/u);
  assert.throws(() => validateProductionSchedulerConfig(validEnv({ NOTIFICATION_SUBSCRIPTION_SECRET: "bad" }), "22.0.0"), /delivery configuration/u);
  assert.throws(() => validateProductionSchedulerConfig(validEnv(), "20.9.0"), /Node\.js 22/u);
});

test("worker caller targets only the local protected endpoint and returns no response details", async () => {
  let observed;
  const request = createNotificationWorkerRequest({
    port: 3210,
    secret: workerSecret,
    fetchImpl: async (url, options) => {
      observed = { url, options };
      return new Response(JSON.stringify({ ok: true, usersCompleted: 3 }), { status: 200 });
    },
  });
  assert.deepEqual(await request(), { ok: true, status: 200 });
  assert.equal(observed.url, "http://127.0.0.1:3210/api/internal/notification-delivery");
  assert.equal(observed.options.method, "POST");
  assert.equal(observed.options.cache, "no-store");
  assert.equal(observed.options.headers.authorization, `Bearer ${workerSecret}`);

  const noisyError = await createNotificationWorkerRequest({
    port: 3210,
    secret: workerSecret,
    fetchImpl: async () => new Response(JSON.stringify({ error: workerSecret, email: "private@example.org" }), { status: 503 }),
  })();
  assert.deepEqual(noisyError, { ok: false, category: "http", status: 503 });
  assert.doesNotMatch(JSON.stringify(noisyError), new RegExp(workerSecret));
  assert.doesNotMatch(JSON.stringify(noisyError), /private@example/u);
});

test("worker caller reports only safe timeout and network categories", async () => {
  const timeoutRequest = createNotificationWorkerRequest({
    port: 3000,
    secret: workerSecret,
    timeoutMs: 5,
    fetchImpl: (_url, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error(`leaked ${workerSecret}`)), { once: true });
    }),
  });
  const keepEventLoopAlive = setTimeout(() => {}, 100);
  const timeout = await timeoutRequest();
  clearTimeout(keepEventLoopAlive);
  assert.deepEqual(timeout, { ok: false, category: "timeout" });
  assert.equal(WORKER_TIMEOUT_MS, 45_000);

  const network = await createNotificationWorkerRequest({
    port: 3000,
    secret: workerSecret,
    fetchImpl: async () => { throw new Error(`leaked ${workerSecret} private@example.org`); },
  })();
  assert.deepEqual(network, { ok: false, category: "network" });
  assert.doesNotMatch(JSON.stringify(network), new RegExp(workerSecret));
  assert.doesNotMatch(JSON.stringify(network), /private@example/u);
});

test("periodic worker ticks never overlap and a failed tick does not stop recovery", async () => {
  let now = 1000;
  const timers = [];
  const cancelled = [];
  const results = [];
  const pending = [];
  let active = 0;
  let maximumActive = 0;
  let calls = 0;
  const scheduler = createNonOverlappingScheduler({
    intervalMs: WORKER_INTERVAL_MS,
    now: () => now,
    schedule: (callback, ms) => { const timer = { callback, ms }; timers.push(timer); return timer; },
    cancel: (timer) => cancelled.push(timer),
    onResult: (value) => results.push(value),
    runOnce: () => {
      calls += 1;
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      return new Promise((resolve) => pending.push((value) => { active -= 1; resolve(value); }));
    },
  });

  assert.equal(scheduler.start(), true);
  assert.equal(scheduler.start(), false);
  assert.equal(calls, 1);
  pending[0]({ ok: false, category: "network" });
  await flushMicrotasks();
  assert.deepEqual(results, [{ ok: false, category: "network" }]);
  assert.equal(timers[0].ms, WORKER_INTERVAL_MS);

  now += WORKER_INTERVAL_MS;
  timers[0].callback();
  assert.equal(calls, 2);
  pending[1]({ ok: true, status: 200 });
  await flushMicrotasks();
  assert.equal(maximumActive, 1);
  assert.deepEqual(results.at(-1), { ok: true, status: 200 });

  const stopping = scheduler.stop();
  await stopping;
  assert.equal(scheduler.start(), false);
  assert.equal(cancelled.length, 1);
});

test("scheduler stop aborts the active request and suppresses shutdown diagnostics", async () => {
  let observedSignal;
  const results = [];
  const scheduler = createNonOverlappingScheduler({
    onResult: (value) => results.push(value),
    runOnce: (signal) => new Promise((resolve) => {
      observedSignal = signal;
      signal.addEventListener("abort", () => resolve({ ok: false, category: "internal" }), { once: true });
    }),
  });
  scheduler.start();
  const stopping = scheduler.stop();
  await stopping;
  assert.equal(observedSignal.aborted, true);
  assert.deepEqual(results, []);
});

test("worker endpoint execution is single-flight inside a process while rejected overlaps are retryable", async () => {
  let release;
  let calls = 0;
  const start = createSingleFlight(async () => {
    calls += 1;
    await new Promise((resolve) => { release = resolve; });
    return { ok: true };
  });
  const first = start();
  const overlapping = start();
  assert.equal(first.started, true);
  assert.deepEqual(overlapping, { started: false });
  assert.equal(calls, 0);
  await flushMicrotasks();
  assert.equal(calls, 1);
  release();
  assert.deepEqual(await first.promise, { ok: true });
  const retry = start();
  assert.equal(retry.started, true);
  await flushMicrotasks();
  release();
  await retry.promise;
  assert.equal(calls, 2);
});

test("SIGTERM is sent first and an unresponsive child is killed after the grace period", async () => {
  class FakeChild extends EventEmitter {
    exitCode = null;
    signalCode = null;
    signals = [];
    kill(signal) { this.signals.push(signal); return true; }
  }
  const child = new FakeChild();
  const stopped = await stopChildGracefully(child, { graceMs: 10, wait: async () => {} });
  assert.deepEqual(child.signals, ["SIGTERM", "SIGKILL"]);
  assert.deepEqual(stopped, { forced: true });
});

test("supervisor waits for health, restarts a crashed Next process once, and exits cleanly on SIGINT", async () => {
  class FakeChild extends EventEmitter {
    exitCode = null;
    signalCode = null;
    signals = [];
    constructor(id, events) { super(); this.id = id; this.events = events; }
    crash() { this.exitCode = 1; this.events.push(`exit-${this.id}`); this.emit("exit", 1, null); }
    kill(signal) {
      this.signals.push(signal);
      queueMicrotask(() => {
        this.exitCode = 0;
        this.signalCode = signal;
        this.events.push(`exit-${this.id}`);
        this.emit("exit", 0, signal);
      });
      return true;
    }
  }

  const events = [];
  const children = [];
  const invocations = [];
  const logs = [];
  const signalSource = new EventEmitter();
  let healthChecks = 0;
  let workerCalls = 0;
  const logger = Object.fromEntries(["info", "warn", "error"].map((level) => [level, (message) => logs.push(String(message))]));
  const delayImpl = async (ms, _value, options = {}) => {
    if (options.signal?.aborted) throw new Error("aborted");
    if (ms >= 10_000) await new Promise((resolve) => setTimeout(resolve, 2));
  };

  const running = runProductionSupervisor({ port: 3456, secret: workerSecret }, {
    signalSource,
    logger,
    delayImpl,
    waitForHealthImpl: async () => { healthChecks += 1; return true; },
    fetchImpl: async (url, options) => {
      assert.equal(options.method, "POST");
      workerCalls += 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    spawnImpl: (_executable, args, options) => {
      const child = new FakeChild(children.length + 1, events);
      children.push(child);
      events.push(`spawn-${child.id}`);
      invocations.push({ args, options });
      if (child.id === 1) setTimeout(() => child.crash(), 15);
      return child;
    },
  });

  const deadline = Date.now() + 1000;
  while ((children.length < 2 || workerCalls < 2) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.equal(children.length, 2, "the process should restart after the first child exits");
  assert.ok(workerCalls >= 2, "a worker tick should start only after each healthy server startup");
  signalSource.emit("SIGINT");
  await running;

  assert.equal(healthChecks, 2);
  assert.deepEqual(children[1].signals, ["SIGTERM"]);
  assert.ok(events.indexOf("exit-1") < events.indexOf("spawn-2"), "the failed child must exit before its port is reused");
  assert.equal(invocations[0].args[1], "start");
  assert.equal(invocations[0].args[2], "--hostname");
  assert.equal(invocations[0].args[3], "0.0.0.0");
  assert.equal(invocations[0].options.env.NODE_ENV, "production");
  assert.ok(logs.some((message) => message.includes("shutdown complete")));
  assert.doesNotMatch(logs.join("\n"), new RegExp(workerSecret));
});

test("production startup is isolated from build, development and maintenance commands", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.scripts["start:production"], "node scripts/production-supervisor.mjs");
  assert.equal(pkg.scripts.start, "next start");
  assert.equal(pkg.scripts.dev, "next dev");
  assert.equal(pkg.scripts.build, "next build");
  assert.equal(pkg.scripts.maintenance, "node scripts/maintenance.mjs");
  const source = await readFile(new URL("../scripts/production-supervisor.mjs", import.meta.url), "utf8");
  const endpoint = await readFile(new URL("../src/app/api/internal/notification-delivery/route.ts", import.meta.url), "utf8");
  assert.match(source, /127\.0\.0\.1:\$\{port\}\/api\/internal\/notification-delivery/u);
  assert.match(source, /--hostname", "0\.0\.0\.0"/u);
  assert.match(source, /signalSource\.once\("SIGTERM"/u);
  assert.match(source, /signalSource\.once\("SIGINT"/u);
  assert.match(endpoint, /createSingleFlight\(runNotificationWorker\)/u);
  assert.match(endpoint, /status: 409/u);
  assert.doesNotMatch(pkg.scripts.build + pkg.scripts.dev + pkg.scripts.maintenance, /production-supervisor/u);
});
