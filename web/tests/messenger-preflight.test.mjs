import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { checkKeys, inspect, checkLedger, releaseFiles, verifyMessengerQueue } from "../scripts/messenger-preflight.mjs";

async function historicalQueue() {
  const dir = new URL("../database/migrations/", import.meta.url);
  const migrations = (await readdir(dir)).filter(f=>f.endsWith(".sql")).sort();
  assert.equal(new Set(migrations.map(f=>f.split("_")[0])).size, migrations.length);
  assert.deepEqual(migrations.slice(30), [
    "2026121501_finance_member_scope.sql", "2026121502_serialize_member_limit.sql",
    "2026121701_calendar_partner_reminders.sql", "2026121801_calendar_rollback_safety.sql",
    "2026121901_vehicles.sql", "2026121902_vehicle_files_and_reminders.sql", "2026121903_shared_space_name.sql", "2026122001_account_deletion_requests.sql", "2026122002_vehicle_file_authorship.sql", "2026122003_account_erasure.sql", "2026122004_safety.sql",
    "2026122601_finance_schedules.sql",
    "2026122901_offline_receipts.sql", "2027010201_contacts.sql", "2027010202_circles.sql"
  ]);
  return verifyMessengerQueue(migrations.slice(0,30));
}
test("calendar upgrade preserves the exact 5.2C/D migration prefix",async()=>{
  const hashes = {
    "2026121501_finance_member_scope.sql":"7031a9c4d809320076a9c7aa0a902ee99ff49d3e79f27c078b9a2925147a821c",
    "2026121502_serialize_member_limit.sql":"04f9a38becd00bc6a52050a0655b79714d0687309ea241445526a089fd8d06c9"
  };
  for (const [file,hash] of Object.entries(hashes)) {
    const sql = await readFile(new URL("../database/migrations/"+file,import.meta.url),"utf8");
    assert.equal(createHash("sha256").update(sql.replaceAll("\r\n","\n")).digest("hex"),hash);
  }
});
test("Messenger release: its old apply command must reject the expanded calendar queue",async()=>{
  await assert.rejects(releaseFiles(), /^Error: queue$/);
});

test("Messenger release: current and historical AES keys must be distinct and canonical",()=>{
  const key=()=>randomBytes(32).toString("base64url");
  const env={TWO_MESSAGING_KEY_VERSION:"2",TWO_MESSAGING_KEK:key(),TWO_MESSAGING_OLD_KEYS:JSON.stringify({1:key()})};
  checkKeys(env);
  for (const bad of [undefined,"invalid",Buffer.alloc(32).toString("base64url")])
    assert.throws(()=>checkKeys({...env,TWO_MESSAGING_KEK:bad}));
  for (const value of [{1:env.TWO_MESSAGING_KEK},{1:"invalid"},{2:key()},{3:key()}])
    assert.throws(()=>checkKeys({...env,TWO_MESSAGING_OLD_KEYS:JSON.stringify(value)}));
});
test("Messenger release: exact 29 -> 30, reject gaps, unexpected or partial versions",async()=>{
  const files=await historicalQueue();
  const rows=files.map(version=>({version}));
  checkLedger(files,rows.slice(0,29),"before");
  checkLedger(files,rows,"after");
  for (const wrong of [rows.slice(1),rows.slice(0,26),rows.slice(0,27),rows.slice(0,28),rows.toReversed()]) {
    for(const phase of ["before","after"]) assert.throws(()=>checkLedger(files,wrong,phase));
  }
});
test("Messenger release: read-only transaction rolls back on success, missing privileges or query failure",async()=>{
  const files=await historicalQueue();
  for(const phase of ["before","after"]) for(const fail of ["","acl","sql"]) {
    const statements=[];
    const client={async query(sql) {
      statements.push(sql);
      if(sql.startsWith("SELECT version")) return {rows:files.slice(0,phase==="before"?29:30).map(version=>({version}))};
      if(statements.length===4 && fail==="sql") throw Error("secret");
      return {rows:[{ok:!(statements.length===4 && fail==="acl")}]};
    }};
    const work=inspect(client,files,phase,"local","role",()=>{});
    if(fail) await assert.rejects(work,/membership|migration permissions/);
    else await work;
    assert.equal(statements.at(0),"BEGIN READ ONLY");
    assert.equal(statements.at(-1),"ROLLBACK");
    assert.ok(statements.slice(1,-1).every(sql=>sql.startsWith("SELECT")));
  }
});
test("Messenger release: no external operation or secret output without guard",()=>{
  for(const phase of ["config","before","after","s3","invalid"]){
    const result=spawnSync(process.execPath,["scripts/messenger-preflight.mjs",phase],
      {env:{DB_PASSWORD:"private-test-sentinel"},encoding:"utf8"});
    assert.equal(result.status,1);
    assert.equal(result.stdout,"");
    assert.equal(result.stderr.trim(),"FAIL guard; stop release. Details suppressed.");
  }
});
