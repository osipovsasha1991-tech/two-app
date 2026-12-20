import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import {createECDH} from "node:crypto";
import {generateRequestDetails} from "web-push";
import {matchingVapidKeys,providerAuth,pushFailure} from "../src/lib/notification-push-core.mjs";
test("offline Apple transport encrypts each payload and reuses hourly authorization",()=>{
  const key=createECDH("prime256v1");
  key.generateKeys();
  const details={subject:"mailto:test@example.invalid",publicKey:key.getPublicKey("base64url"),privateKey:key.getPrivateKey("base64url")};
  assert.ok(matchingVapidKeys({WEB_PUSH_VAPID_PUBLIC_KEY:details.publicKey,WEB_PUSH_VAPID_PRIVATE_KEY:details.privateKey}));
  const endpoint="https://web.push.apple.com/synthetic";
  const auth=providerAuth(endpoint,details,0);
  assert.ok(auth.headers.Authorization===providerAuth(endpoint,details,3599999).headers.Authorization);
  assert.ok(auth.headers.Authorization!==providerAuth(endpoint,details,3600001).headers.Authorization);
  const device=createECDH("prime256v1"); device.generateKeys();
  const sub={endpoint,keys:{auth:Buffer.alloc(16,3).toString("base64url"),p256dh:device.getPublicKey("base64url")}};
  const request=()=>generateRequestDetails(sub,"synthetic",{...auth,urgency:"high",TTL:120});
  const first=request();
  assert.ok(first.headers.Authorization===auth.headers.Authorization);
  assert.equal(first.headers["Content-Encoding"],"aes128gcm");
  assert.ok(!first.body.equals(request().body));
  assert.ok(!matchingVapidKeys({WEB_PUSH_VAPID_PUBLIC_KEY:details.publicKey,WEB_PUSH_VAPID_PRIVATE_KEY:device.getPrivateKey("base64url")}));
  for(const [code,label] of [["ENOTFOUND","DNS"],["ECONNRESET","NETWORK"],["CERT_HAS_EXPIRED","TLS"],["ETIMEDOUT","TIMEOUT"]])
    assert.equal(pushFailure({code,message:"sensitive"}),label);
  for(const code of [401,403])assert.equal(retryPlan(code,1).action,"dead-letter");
});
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
 vm.runInNewContext(await readFile(new URL("../public/sw.js",import.meta.url),"utf8"),{self,URL,AbortSignal,MessageChannel,setTimeout,clearTimeout,fetch:async()=>({ok:true,json:async()=>({data:{unread:2}})})});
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
 windows[0].postMessage=(_,ports)=>ports[0].postMessage(true);
 windows[0].navigate=async url=>({focus:()=>{focused=url}});
 await dispatch("notificationclick",{notification:{data:{hint:"//external.invalid"},close(){}}});
 assert.equal(focused,"https://two.test/space");
 const reminder="two-"+"a".repeat(24);
 await dispatch("push",{data:{json:()=>({tag:reminder})}});
 await dispatch("notificationclick",{notification:{...shown.at(-1),close(){}}});
 assert.equal(focused,"https://two.test/space?tab=calendar&reminder="+reminder);
 const partner={type:"partner_reminder",tag:reminder,title:"TWO · Напоминание о событии",body:"Ужин · 18 декабря 2026 г. в 19:30",url:"https://other.invalid"};
 await dispatch("push",{data:{json:()=>partner}});
 assert.equal(shown.at(-1).title,partner.title);
 assert.equal(shown.at(-1).body,partner.body);
 await dispatch("notificationclick",{notification:{...shown.at(-1),close(){}}});
 assert.equal(focused,"https://two.test/space?tab=calendar&reminder="+reminder);
 await dispatch("push",{data:{json:()=>({...partner,title:"TWO",body:"private"})}});
 assert.equal(shown.at(-1).body,"У вас новое напоминание.");
 windows[0].postMessage=(_,ports)=>ports[0].postMessage(false);
 await dispatch("notificationclick",{notification:{data:{hint},close(){}}});
 assert.equal(windows[1].url,"https://two.test/space?tab=chats&push="+hint);
 self.registration.showNotification=async(_,options)=>{
   if(options.badge)throw Error("unsupported");
   shown.push(options);
 };
 await dispatch("push",{data:{json:()=>{throw Error("bad payload")}}});
 assert.equal(shown.at(-1).body,"В TWO есть новое напоминание.");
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
  process.env.TWO_DEPLOYMENT_ENV="staging";
  assert.equal(messengerPushEnabled(),false);
  await enqueueChatPush(client,"msg");
  assert.equal(calls.length,4);
  assert.deepEqual(calls[2][1],["other","chat:msg","message"]);
  assert.match(calls[2][0],/ON CONFLICT DO NOTHING/);
  assert.match(calls[3][0],/notification_worker','0'/);
 } finally {
  for(const key of ["TWO_MESSAGING_ENABLED","TWO_MESSENGER_PUSH_ENABLED","TWO_DEPLOYMENT_ENV"]){
   if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key];
  }
 }
});
