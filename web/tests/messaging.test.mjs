import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {keyring,wrap,unwrap,encrypt,decrypt,validText} from "../src/lib/messaging/crypto.mjs";
import {readFile} from "node:fs/promises";

test("messaging rejects missing, malformed and incorrect KEKs and rewraps without changing content",()=>{
  assert.throws(()=>keyring({}));
  assert.throws(()=>keyring({TWO_MESSAGING_KEK:"invalid"}));
  const ring=(version)=>keyring({TWO_MESSAGING_KEK:randomBytes(32).toString("base64url"),TWO_MESSAGING_KEY_VERSION:version});
  const first=ring(1),next=ring(2),id=randomUUID(),envelope=wrap(first,id);
  assert.throws(()=>unwrap(ring(1),id,1,envelope));
  assert.throws(()=>unwrap(first,randomUUID(),1,envelope));
  const key=unwrap(first,id,1,envelope);
  const fields=[id,randomUUID(),randomUUID(),"1"];
  const text="Привет 🌿", bytes=encrypt(key,...fields,text);
  assert.equal(bytes.includes(Buffer.from(text)),false);
  assert.notDeepEqual(encrypt(key,...fields,text),bytes);
  const rotated=unwrap(next,id,2,wrap(next,id,key));
  assert.equal(decrypt(rotated,...fields,bytes),text);
  for(const i of [0,12,bytes.length-1]){
    const modified=Buffer.from(bytes); modified[i]^=1;
    assert.throws(()=>decrypt(rotated,...fields,modified));
  }
  for(const i of fields.keys())assert.throws(()=>decrypt(key,...fields.with(i,randomUUID()),bytes));
});
test("messaging unicode limits and service worker isolation",async()=>{
  for(const text of ["", "  \n","\ud800","a".repeat(8001),null,{}])assert.equal(validText(text),false);
  assert.equal(validText("🌿".repeat(8000)),true);
  const sw=await readFile(new URL("../public/sw.js",import.meta.url),"utf8");
  assert.match(sw,/pathname.startsWith\("\/api\/"\)[\s\S]*?return;[\s\S]*?cache.put/);
  const client=await readFile(new URL("../src/app/space/messenger.tsx",import.meta.url),"utf8");
  assert.doesNotMatch(client,/localStorage|indexedDB|sessionStorage|dangerouslySetInnerHTML/);
});
