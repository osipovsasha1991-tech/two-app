import assert from "node:assert/strict";
import test from "node:test";
import { buildServiceDiagnostics, isDiagnosticsBearerValid, runSafeServiceProbe } from "../src/lib/service-diagnostics-core.mjs";

const secret = "unit-test-service-diagnostics-secret-with-adequate-length";

test("service probe reports bounded PASS latency and never includes probe values", async () => {
  let time = 10;
  const result = await runSafeServiceProbe(async () => { time = 15; return { password: secret, email: "private@example.org" }; }, { now: () => time });
  assert.deepEqual(result, { status: "PASS", durationMs: 5 });
  assert.doesNotMatch(JSON.stringify(result), /password|private@example|unit-test/u);
});

test("service probe aborts timed out work and returns a fixed category", async () => {
  let signal;
  const keepEventLoopAlive = setTimeout(() => {}, 100);
  const result = await runSafeServiceProbe((_signal) => {
    signal = _signal;
    return new Promise(() => {});
  }, { timeoutMs: 5 });
  clearTimeout(keepEventLoopAlive);
  assert.equal(result.status, "DEGRADED");
  assert.equal(result.category, "timeout");
  assert.equal(signal.aborted, true);
  assert.equal(Object.hasOwn(result, "message"), false);
});

test("nested database and transport errors are reduced to safe categories", async () => {
  const error = new AggregateError([
    Object.assign(new Error(`private detail ${secret}`), { code: "42501" }),
  ], `also private ${secret}`);
  const result = await runSafeServiceProbe(async () => { throw error; });
  assert.equal(result.status, "DEGRADED");
  assert.equal(result.category, "authorization");
  assert.doesNotMatch(JSON.stringify(result), /private detail|unit-test-service|also private/u);
});

test("diagnostics bearer validation requires an exact bounded secret", () => {
  assert.equal(isDiagnosticsBearerValid(`Bearer ${secret}`, secret), true);
  assert.equal(isDiagnosticsBearerValid(`Bearer ${secret}x`, secret), false);
  assert.equal(isDiagnosticsBearerValid(`Bearer ${secret}`, "short"), false);
  assert.equal(isDiagnosticsBearerValid(`Bearer ${secret}\n`, secret), false);
  assert.equal(isDiagnosticsBearerValid(`Bearer ${secret}${"x".repeat(600)}`, secret), false);
});

test("optional service failure degrades diagnostics while database failure fails readiness", () => {
  const base = { storage: { status: "PASS" }, smtp: { status: "SKIP" } };
  assert.equal(buildServiceDiagnostics({ ...base, database: { status: "PASS" } }).status, "PASS");
  assert.equal(buildServiceDiagnostics({ ...base, database: { status: "PASS" }, storage: { status: "DEGRADED" } }).status, "DEGRADED");
  assert.equal(buildServiceDiagnostics({ ...base, database: { status: "FAIL" } }).status, "FAIL");
});
