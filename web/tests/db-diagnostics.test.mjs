import assert from "node:assert/strict";
import test from "node:test";
import { safeDatabaseDiagnostic } from "../src/lib/db-diagnostics-core.mjs";
import { collectHomeSections, relationshipDuration, russianDuration } from "../src/lib/home-summary-core.mjs";

const requestId = "d3e95a2b-76c6-4a65-9234-ab75bc2efc31";

test("database diagnostics extract nested SQLSTATE and safe constraint only", () => {
  const cause = Object.assign(new Error("email secret=hidden SQL=private"), { code: "42501", constraint: "photo_owner_check" });
  const wrapped = new AggregateError([new Error("nested", { cause })], "token=secret");
  const diagnostic = safeDatabaseDiagnostic(wrapped, "persist_photo_row", requestId);
  assert.deepEqual(diagnostic, {
    requestId, stage: "persist_photo_row", errorType: "DatabaseError", pgCode: "42501", constraint: "photo_owner_check",
  });
  assert.doesNotMatch(JSON.stringify(diagnostic), /secret|hidden|private|token|email/iu);
});

test("database diagnostic stages and fields reject arbitrary exception text", () => {
  const error = Object.assign(new Error("postgres://user:password@host/db"), {
    diagnosticStage: "password=private", code: "bad-code", constraint: "token=secret",
  });
  const diagnostic = safeDatabaseDiagnostic(error, "untrusted input", "invalid request id");
  assert.deepEqual(diagnostic, { requestId: "unknown", stage: "unknown", errorType: "Error" });
});

test("one home section failure does not erase successful data or masquerade as an empty result", async () => {
  const diagnostics = [];
  const result = await collectHomeSections({
    nextEvents: async () => { throw Object.assign(new Error("private"), { code: "42501" }); },
    nextTasks: async () => [{ id: "task-1" }],
  }, (stage, error) => diagnostics.push(safeDatabaseDiagnostic(error, `load_${stage}`, requestId)));
  assert.deepEqual(result, { data: { nextTasks: [{ id: "task-1" }] }, errors: ["nextEvents"] });
  assert.equal(diagnostics[0].pgCode, "42501");
  assert.equal(Object.hasOwn(result.data, "nextEvents"), false);
});

test("relationship duration handles month boundaries and leap-day anniversaries", () => {
  assert.deepEqual(relationshipDuration("2024-02-29", "2025-02-28"), { years: 1, months: 0, days: 0 });
  assert.deepEqual(relationshipDuration("2024-01-31", "2024-03-01"), { years: 0, months: 1, days: 1 });
  assert.equal(relationshipDuration("2026-01-02", "2026-01-01"), null);
  assert.equal(russianDuration({ years: 2, months: 1, days: 3 }), "2 года 1 месяц 3 дня");
});
