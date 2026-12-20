import test from "node:test";
import assert from "node:assert/strict";
import { confirmedPassword, submitDeletion } from "../src/lib/deletion-request.mjs";

test("deletion requires explicit confirmation, current deadline and bounded password", () => {
  const form = { confirm:true, days:7, currentPassword:"пример" };
  assert.equal(confirmedPassword(form), "пример");
  for (const change of [{confirm:"true"}, {days:30}, {currentPassword:"я".repeat(37)}, {currentPassword:""}]) {
    assert.equal(confirmedPassword({...form,...change}), null);
  }
  assert.equal(confirmedPassword(null), null);
});

test("wrong password or absent session identity never queues a request", async () => {
  for (const rows of [[],[{password_hash:"fake"}]]) {
    const client = {query: async sql => {
      assert.match(sql, /SELECT .*app.user_id.*FOR UPDATE/);
      return { rows };
    }};
    assert.equal(await submitDeletion(client, "self", "input", async()=>false), false);
  }
});

test("retries keep the first deadline and never persist the password", async () => {
  const client = {query:async(sql,params)=>{
    assert.deepEqual(params, ["self"]);
    if (sql.startsWith("SELECT")) return {rows:[{password_hash:"fake"}]};
    if (sql.startsWith("DELETE")) {
      assert.match(sql,/app.user_id.*erase_confirmed_account/);
      return {rows:[{id:"self"}]};
    }
    assert.match(sql, /ON CONFLICT \(user_id\) DO NOTHING/);
  }};
  assert.equal(await submitDeletion(client,"self","input",async(p,h)=>p==="input"&&h==="fake"),true);
});
