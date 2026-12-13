import assert from "node:assert/strict";
import test from "node:test";
import { safeDatabaseDiagnostic } from "../src/lib/db-diagnostics-core.mjs";
import { collectHomeSections, relationshipDuration, russianDayCount, russianDuration } from "../src/lib/home-summary-core.mjs";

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

test("trip item database failures expose only the approved operation stage and SQLSTATE", () => {
  const error = Object.assign(new Error("private query text, email, password and token"), { code: "42501", constraint: "trip_event_policy" });
  const diagnostic = safeDatabaseDiagnostic(error, "insert_itinerary_event", requestId);
  assert.deepEqual(diagnostic, {
    requestId, stage: "insert_itinerary_event", errorType: "DatabaseError", pgCode: "42501", constraint: "trip_event_policy",
  });
  assert.doesNotMatch(JSON.stringify(diagnostic), /private|email|password|token|query/u);
});

test("calendar query diagnostics keep a fixed stage, request id, and SQLSTATE only", () => {
  const error = Object.assign(new Error("user email, token, SQL text and connection details"), { code: "42501" });
  const diagnostic = safeDatabaseDiagnostic(error, "load_relationship_dates", requestId);
  assert.deepEqual(diagnostic, {
    requestId, stage: "load_relationship_dates", errorType: "DatabaseError", pgCode: "42501",
  });
  assert.doesNotMatch(JSON.stringify(diagnostic), /email|token|SQL text|connection/iu);
});

test("calendar photo-link diagnostic stage is constrained and contains no error text", () => {
  const error = Object.assign(new TypeError("private photo metadata"), { code: "leak" });
  assert.deepEqual(safeDatabaseDiagnostic(error, "resolve_calendar_photo_links", requestId), {
    requestId, stage: "resolve_calendar_photo_links", errorType: "TypeError",
  });
});

test("calendar expansion sub-stages are allowlisted before they enter diagnostics", () => {
  const error = Object.assign(new TypeError("private data"), { code: "secret" });
  assert.equal(safeDatabaseDiagnostic(error, "expand_user_calendar_events", requestId).stage, "expand_user_calendar_events");
  assert.equal(safeDatabaseDiagnostic(error, "expand_automatic_calendar_events", requestId).stage, "expand_automatic_calendar_events");
});

test("push subscription diagnostics include only the approved write stage and SQLSTATE", () => {
  const error = Object.assign(new Error("private user and token data"), { code: "42501" });
  const diagnostic = safeDatabaseDiagnostic(error, "persist_push_subscription", requestId);
  assert.deepEqual(diagnostic, { requestId, stage: "persist_push_subscription", errorType: "DatabaseError", pgCode: "42501" });
  assert.doesNotMatch(JSON.stringify(diagnostic), /private|user|token/u);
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

test("Russian day counters use correct singular and plural forms", () => {
  assert.equal(russianDayCount(1), "1 день");
  assert.equal(russianDayCount(2), "2 дня");
  assert.equal(russianDayCount(5), "5 дней");
  assert.equal(russianDayCount(21), "21 день");
  assert.equal(russianDayCount(22), "22 дня");
  assert.equal(russianDayCount(111), "111 дней");
  assert.equal(russianDayCount(-1), "—");
});
