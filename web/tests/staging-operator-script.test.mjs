import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const script = await readFile(new URL("../scripts/check-staging-postgres-readonly.ps1", import.meta.url), "utf8");

test("interactive staging operator script uses only guarded read-only database checks", () => {
  assert.match(script, /@\('diagnose', 'permissions', 'state'\)/u);
  assert.match(script, /db:staging:\{0\}/u);
  assert.doesNotMatch(script, /db:staging:(?:init|schema|rls)|db:migrate|apply-schema/iu);
  assert.match(script, /Set-ProcessEnvironmentValue 'STAGING_DB_SSL' 'verify-full'/u);
  assert.ok(script.includes("Set-ProcessEnvironmentValue 'STAGING_DB_CA_FILE' 'certs/timeweb-staging-root.crt'"));
  assert.match(script, /Resolve-DnsName/u);
  assert.match(script, /109\.73\.199\.107/u);
  assert.match(script, /104\.171\.139\.181/u);
  assert.match(script, /CONFIRM_WISE_DUNNOCK_PRODUCTION_DEFAULT_DB/u);
  assert.match(script, /Read-Host 'Password for two_stage_runtime' -AsSecureString/u);
});

test("operator script scopes environment changes to this process and restores prior values", () => {
  assert.match(script, /EnvironmentVariableTarget\]::Process/u);
  assert.match(script, /\$originalProcessEnvironment\[\$name\]/u);
  assert.match(script, /ZeroFreeBSTR/u);
  assert.match(script, /STAGING_DB_RUNTIME_PASSWORD/u);
  assert.doesNotMatch(script, /EnvironmentVariableTarget\]::(?:User|Machine)|Set-ExecutionPolicy|\.env\.local/iu);
});
