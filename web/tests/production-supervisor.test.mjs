import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createSingleFlight } from "../src/lib/single-flight-core.mjs";
import {
  createNonOverlappingScheduler,
  createNotificationWorkerRequest,
  createStorageCleanupRequest, CLEANUP_INTERVAL_MS, CLEANUP_TIMEOUT_MS,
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

test("cleanup is opt-in and configuration errors isolate only the cleanup worker", () => {
  const config = (flag, secret) => validateProductionSchedulerConfig(validEnv({
    TWO_STORAGE_CLEANUP_ENABLED: flag, STORAGE_CLEANUP_SECRET: secret,
  }));
  for (const flag of [undefined, "0"]) assert.equal(config(flag).cleanupSecret, undefined);
  for (const key of [undefined, "short", workerSecret, " ".repeat(40), "x".repeat(513)]) {
    assert.equal(config("1", key).cleanupInvalid, true);
    assert.equal(config("1", key).secret, workerSecret);
  }
  assert.equal(config("true", cleanupSecret).cleanupInvalid, true);
  assert.equal(config("1", cleanupSecret).cleanupSecret, cleanupSecret);
});

const cleanupSecret = "synthetic-cleanup-worker-for-unit-tests";
test("cleanup uses the local no-body POST and validates the cleanup contract, not just 200", async () => {
  const payload = {success:true,deleted:1,retrying:0};
  let observed;
  for (const [status, body, category] of [
    [200, payload, undefined], [401, {}, "http"], [409, {}, "busy"], [503, {}, "http"],
    [200, {...payload,retrying:1}, "retrying"], [200, {ok:true}, "invalid_response"],
    [200, {...payload,success:false}, "invalid_response"], [200, {...payload,deleted:-1}, "invalid_response"],
    [200, {...payload,deleted:21}, "invalid_response"], [200, {...payload,retrying:"0"}, "invalid_response"],
    [200, {...payload,data:"x".repeat(4096)}, "invalid_response"], [200,"{","invalid_response"],
  ]) {
    const result = await createStorageCleanupRequest({port:3000, secret:cleanupSecret, fetchImpl:async(url,options)=>{
      observed={url,options};
      return new Response(typeof body==="string"?body:JSON.stringify(body),{status});
    }})();
    assert.equal(result.ok, !category);
    assert.equal(result.category,category);
    assert.equal(observed.url,"http://127.0.0.1:3000/api/internal/storage-cleanup");
    assert.equal(observed.options.method,"POST");
    assert.equal(observed.options.headers.authorization,"Bearer "+cleanupSecret);
    assert.equal(observed.options.body,undefined);
    assert.equal(observed.options.redirect,"error");
  }
});

test("cleanup timeout and network failure recover on independent 300s ticks without overlap", async () => {
  assert.equal(CLEANUP_INTERVAL_MS,300000);
  assert.equal(CLEANUP_TIMEOUT_MS,120000);
  const timers=[], results=[];
  let calls=0;
  const worker=createNonOverlappingScheduler({
    runOnce:createStorageCleanupRequest({port:3000,secret:cleanupSecret,timeoutMs:5,fetchImpl:async(_,opts)=>{
      calls++;
      if(calls===1) return new Promise((_,reject)=>opts.signal.addEventListener("abort",()=>reject(Error(cleanupSecret))));
      if(calls===2) throw Error(cleanupSecret);
      return Response.json({success:true,deleted:0,retrying:0});
    }}),
    now:()=>0, intervalMs:CLEANUP_INTERVAL_MS,
    schedule:(fn,ms)=>{timers.push({fn,ms});return 1;},cancel:()=>{},
    onResult:r=>results.push(r),
  });
  assert.equal(worker.start(),true);
  assert.equal(worker.start(),false);
  await new Promise(resolve=>setTimeout(resolve,25));
  for(let i=0;i<2;i++){
    const timer=timers.shift();
    assert.equal(timer.ms,300000);
    timer.fn();
    await flushMicrotasks();
  }
  await worker.stop();
  assert.deepEqual(results.map(r=>r.category??"ok"),["timeout","network","ok"]);
  assert.ok(!JSON.stringify(results).includes(cleanupSecret));
});

for(const signal of ["SIGINT","SIGTERM"]) test("both workers follow health, crash, restart and "+signal,async()=>{
  const events=new EventEmitter(), logs=[], requests=[], children=[], ready=[];
  const log=line=>logs.push(line);
  const running=runProductionSupervisor({port:3000,secret:workerSecret,cleanupSecret},{
    signalSource:events,logger:{info:log,warn:log,error:log}, delayImpl:async()=>{},
    spawnImpl:()=>{
      const child=new EventEmitter();
      child.kill=()=>{child.emit("exit",0,"SIGTERM");return true;};
      children.push(child);
      return child;
    },
    waitForHealthImpl:()=>new Promise(resolve=>ready.push(resolve)),
    fetchImpl:async(url,opts)=>{
      requests.push({url,signal:opts.signal});
      if(url.endsWith("notification-delivery"))return Response.json({ok:true});
      if(children.length===1)return Response.json({success:true,deleted:0,retrying:1,details:cleanupSecret});
      return new Promise((_,reject)=>opts.signal.addEventListener("abort",()=>reject(Error(cleanupSecret))));
    },
  });
  assert.equal(requests.length,0);
  ready.shift()(true);
  await flushMicrotasks();
  assert.equal(requests.length,2);
  children[0].emit("exit",1,null);
  await flushMicrotasks();
  assert.equal(requests.length,2);
  ready.shift()(true);
  await flushMicrotasks();
  assert.equal(requests.length,4);
  events.emit(signal);
  await running;
  assert.ok(requests.at(-1).signal.aborted);
  assert.equal(logs.filter(line=>line.includes("[notification-scheduler] tick result=PASS")).length,2);
  assert.ok(logs.some(line=>line.includes("[storage-cleanup-scheduler] tick result=FAIL category=retrying")));
  assert.ok(!logs.join("").includes(cleanupSecret));
  assert.ok(!logs.join("").includes(workerSecret));
});
