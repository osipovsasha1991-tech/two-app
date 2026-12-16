import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { checkKeys, inspect, checkLedger, releaseFiles, validateReleaseFiles } from "../scripts/messenger-preflight.mjs";

async function historicalRelease() {
  const dir = new URL("../database/migrations/", import.meta.url);
  const files = (await readdir(dir)).filter(name => name.endsWith(".sql")).sort();
  return validateReleaseFiles(dir, files.slice(0, 30));
}

test("the historical 29 -> 30 release command refuses the extended migration queue", async () => {
  await assert.rejects(releaseFiles(), /^Error: queue$/u);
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
  const files=await historicalRelease();
  const rows=files.map(version=>({version}));
  checkLedger(files,rows.slice(0,29),"before");
  checkLedger(files,rows,"after");
  for (const wrong of [rows.slice(1),rows.slice(0,26),rows.slice(0,27),rows.slice(0,28),rows.toReversed()]) {
    for(const phase of ["before","after"]) assert.throws(()=>checkLedger(files,wrong,phase));
  }
});
test("Messenger release: read-only transaction rolls back on success, missing privileges or query failure",async()=>{
  const files=await historicalRelease();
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
