import { readdir, readFile } from "node:fs/promises";
import { compareLedgerExport } from "./staging-preflight-core.mjs";
import { verifyStagingCandidate, STAGING_BASELINE_SQL_FILE } from "./staging-db-core.mjs";

try {
  if (process.argv.length !== 2 || process.stdin.isTTY) throw new Error();
  const file = path => readFile(new URL("../database/" + path, import.meta.url), "utf8");
  const manifest = JSON.parse(await file("staging-5-2c.json"));
  const names = (await readdir(new URL("../database/migrations/", import.meta.url))).filter(name => name.endsWith(".sql")).sort();
  const migrations = await Promise.all(names.map(async version => ({ version, sql: await file("migrations/" + version) })));
  const baseline = await readFile(new URL("../" + STAGING_BASELINE_SQL_FILE, import.meta.url), "utf8");
  verifyStagingCandidate(manifest, baseline, migrations);
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 100000) throw new Error();
  }
  const ledger = compareLedgerExport(names, JSON.parse(input.replace(/^\uFEFF/u, "")));
  if (!ledger.prefix) {
    console.error(JSON.stringify({ mismatchIndex: ledger.mismatch, conflicts: ledger.conflicts.length,
      duplicates: ledger.duplicates, unknown: ledger.unknown.length, validPrefix: false }));
    process.exitCode = 1;
  } else console.log(JSON.stringify({ validPrefix: true, registered: ledger.registered.length, pending: ledger.pending }));
} catch {
  console.error("Unverified JSON, invalid ledger or candidate checksum mismatch. No queue inferred.");
  process.exitCode = 1;
}
