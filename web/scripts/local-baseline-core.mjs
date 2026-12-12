import { createHash } from "node:crypto";

export function baselineSha256(sql) {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

export function baselineTableNames(sql) {
  return [...sql.matchAll(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/giu)]
    .map((match) => match[1].toLowerCase()).sort();
}

export function verifyBaselineResume({ markerHash, expectedHash, actualTableNames, expectedTableNames }) {
  if (markerHash !== expectedHash) return { ok: false, reason: "baseline_hash" };
  const actual = [...actualTableNames].map(String).sort();
  const expected = [...expectedTableNames].map(String).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, reason: "baseline_tables" };
  return { ok: true };
}
