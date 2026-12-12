import assert from "node:assert/strict";
import test from "node:test";
import { baselineSha256, baselineTableNames, verifyBaselineResume } from "../scripts/local-baseline-core.mjs";

test("local baseline resume accepts only exact marker hash and bootstrap table set", () => {
  const sql = "CREATE TABLE users (id uuid); CREATE TABLE profiles (user_id uuid);";
  const hash = baselineSha256(sql);
  assert.deepEqual(baselineTableNames(sql), ["profiles", "users"]);
  assert.deepEqual(verifyBaselineResume({ markerHash: hash, expectedHash: hash, actualTableNames: ["users", "profiles"], expectedTableNames: ["profiles", "users"] }), { ok: true });
  assert.deepEqual(verifyBaselineResume({ markerHash: "wrong", expectedHash: hash, actualTableNames: ["users", "profiles"], expectedTableNames: ["profiles", "users"] }), { ok: false, reason: "baseline_hash" });
  assert.deepEqual(verifyBaselineResume({ markerHash: hash, expectedHash: hash, actualTableNames: ["users", "unexpected"], expectedTableNames: ["profiles", "users"] }), { ok: false, reason: "baseline_tables" });
});
