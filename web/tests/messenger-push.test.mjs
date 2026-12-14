import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import {buildMessagePushPayload,retryPlan} from "../src/lib/notification-push-core.mjs";
const hint="ab".repeat(16);
test("message content, filenames and identifiers never reach the provider",()=>{
 const value=buildMessagePushPayload("chat:private",hint);
 assert.deepEqual(Object.keys(JSON.parse(value)).sort(),["hint","tag","type"]);
 assert.ok(!value.includes("private"));
 assert.equal(value,buildMessagePushPayload("chat:private",hint));
 assert.throws(()=>buildMessagePushPayload("chat:x","https://example.invalid"));
 assert.equal(JSON.parse(buildMessagePushPayload("test:x",null)).type,"push_test");
 for (const code of [404,410]) assert.equal(retryPlan(code,1).action,"remove-subscription");
 for (const code of [429,503,null]) {
   assert.equal(retryPlan(code,1).action,"retry");
   assert.equal(retryPlan(code,8).action,"dead-letter");
 }
});
test("service worker displays neutral Russian text, updates badge and only navigates to a same-origin hint",async()=>{
 const events={},windows=[],shown=[],badges=[];
 const self={location:{origin:"https://two.test"},addEventListener:(k,fn)=>events[k]=fn,
   navigator:{setAppBadge:n=>badges.push(n)},registration:{showNotification:(title,opts)=>shown.push({title,...opts})},
   clients:{matchAll:async()=>windows,openWindow:url=>windows.push({url})}};
 vm.runInNewContext(await readFile(new URL("../public/sw.js",import.meta.url),"utf8"),{self,URL,AbortSignal,fetch:async()=>({ok:true,json:async()=>({data:{unread:2}})})});
 async function dispatch(name,e){
  const waits=[];events[name]({...e,waitUntil:p=>waits.push(p)});await Promise.all(waits);
 }
 await dispatch("push",{data:{json:()=>({...JSON.parse(buildMessagePushPayload("chat:x",hint)),body:"private"})}});
 assert.equal(shown[0].title,"TWO");
 assert.equal(shown[0].body,"У вас новое сообщение в TWO");
 assert.deepEqual(badges,[2]);
 await dispatch("notificationclick",{notification:{...shown[0],close(){}}});
 assert.equal(windows[0].url,"https://two.test/space?tab=chats&push="+hint);
 let focused=false;
 windows[0].navigate=async url=>({focus:()=>{focused=url}});
 await dispatch("notificationclick",{notification:{data:{hint:"//external.invalid"},close(){}}});
 assert.equal(focused,"https://two.test/space");
});

test("both flags required, default off never touches queue, recipient resolved in transaction",async()=>{
 const ts=(await import("typescript")).default;
 const source=await readFile(new URL("../src/lib/messaging/push.ts",import.meta.url),"utf8");
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 const {enqueueChatPush,messengerPushEnabled}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
 const before={...process.env};
 const calls=[];
 const client={async query(sql,args){calls.push([sql,args]);return {rows:[{recipient:"other"}],rowCount:1}}};
 try{
  for(const [messaging,push] of [["0","1"],["1","0"],["1","true"],["1",undefined],["1","1"]]){
   process.env.TWO_MESSAGING_ENABLED=messaging;
   if(push===undefined)delete process.env.TWO_MESSENGER_PUSH_ENABLED;
   else process.env.TWO_MESSENGER_PUSH_ENABLED=push;
   const enabled=messaging==="1"&&push==="1";
   assert.equal(messengerPushEnabled(),enabled);
   await enqueueChatPush(client,"msg");
   if(!enabled)assert.equal(calls.length,0);
  }
  assert.equal(calls.length,4);
  assert.deepEqual(calls[2][1],["other","chat:msg","message"]);
  assert.match(calls[2][0],/ON CONFLICT DO NOTHING/);
  assert.match(calls[3][0],/notification_worker','0'/);
 } finally {
  for(const key of ["TWO_MESSAGING_ENABLED","TWO_MESSENGER_PUSH_ENABLED"]){
   if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key];
  }
 }
});
