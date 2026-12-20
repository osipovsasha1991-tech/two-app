import test from "node:test";
import assert from "node:assert/strict";
import {reportInput,unsafeText,registerReport} from "../src/lib/safety.mjs";

test("reports only accept fixed reasons and real item identifiers",()=>{
  const report={kind:"photo",id:"11111111-2222-3333-4444-555555555555",reason:"abuse"};
  assert.deepEqual(reportInput({...report,subject:"forged",text:"secret"}),report);
  for(const bad of [{kind:"user"},{reason:"anything"},{id:[]},{id:"x"}]) assert.equal(reportInput({...report,...bad}),null);
  assert.equal(reportInput(null),null);
});
test("unsafe text rejects direct threats, including zero width characters",()=>{
  for(const text of ["Я тебя УБЬЮ!", "иди на хуй", "i will kill you", "сдо\u200bхни"]) assert.equal(unsafeText(text),true);
  for(const text of ["скоро приду","купить хлеб","привет","я люблю тебя",""]) assert.equal(unsafeText(text),false);
});
test("unavailable items and repeat reports do not generate alerts",async()=>{
  for(const rows of [[],[{id:"uuid",notified_at:new Date()}]]) {
    const client={query:async sql=>({rows:sql.includes("INSERT INTO")?[]:rows})};
    const ticket=await registerReport(client,"me",{kind:"message",id:"uuid",reason:"spam"});
    assert.ok(!ticket?.notify);
  }
});
