import {Client} from "pg";
import {readFileSync} from "node:fs";
import {randomUUID,randomBytes,createHash} from "node:crypto";
import {assertLocalIntegrationTestTarget,LOCAL_INTEGRATION_APP_URL as origin} from "../src/lib/local-integration-config-core.mjs";
import assert from "node:assert/strict";
import {setTimeout as pause} from "node:timers/promises";
const env=process.env;
let stage="guard";
async function run(){
 const target=assertLocalIntegrationTestTarget(env);
 assert.equal(env.TWO_LOCAL_INTEGRATION_EXECUTION,"container");
 assert.equal(env.TWO_TEST_DB_RUNTIME_USER,"two_test_runtime");
 const db=new Client({...target,user:"two_test_runtime",password:env.TWO_TEST_DB_RUNTIME_PASSWORD,ssl:{ca:readFileSync(env.TWO_TEST_DB_CA_FILE),rejectUnauthorized:true}});
 await db.connect();
 const users=[],spaces=[];
 const q=(sql,args)=>db.query(sql,args);
 async function api(actor,path,data,method="POST",expected=200){
   const response=await fetch(origin+"/api/"+path,{method,headers:{origin,cookie:"two_session="+actor.token,"content-type":"application/json"},body:JSON.stringify(data),redirect:"error",signal:AbortSignal.timeout(20000)});
   if(response.status!==expected){stage+=" http="+response.status+" "+path.split("/").at(-1);throw Error();}
   return (await response.json()).data;
 }
 async function actor(){
   const token=randomBytes(32).toString("hex"),id=randomUUID();
   await q("INSERT INTO users(id,email,password_hash,email_verified_at) VALUES($1,$2,'test',now())",[id,id+"@test.invalid"]);
   users.push(id);
   await q("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 hour')",[id,createHash("sha256").update(token).digest("hex")]);
   return {id,token};
 }
 async function device(b,id=randomUUID()){
   await api(b,"notifications/push-subscription",{subscription:{endpoint:"http://push-sink:8765/push/"+id,keys:{auth:randomBytes(16).toString("base64url"),p256dh:randomBytes(65).toString("base64url")}}});
   return id;
 }
 async function pair(){
   const a=await actor(),b=await actor(),invite=randomBytes(32).toString("hex");
   await q("BEGIN");
   await q("SELECT set_config('app.user_id',$1,true)",[a.id]);
   const id=(await q("INSERT INTO couples(name) VALUES('load') RETURNING id")).rows[0].id;
   await q("INSERT INTO couple_members(couple_id,user_id,role) VALUES($1,$2,'owner')",[id,a.id]);
   await q("INSERT INTO couple_invites(couple_id,code_hash,created_by,expires_at,link_token_hash) VALUES($1,$2,$3,now()+interval '1 hour',$4)",[id,invite,a.id,randomBytes(32).toString("hex")]);
   await q("SELECT set_config('app.user_id',$1,true),set_config('app.invitation_hash',$2,true),set_config('app.is_owner','0',true)",[b.id,invite]);
   await q("INSERT INTO couple_members(couple_id,user_id,role) VALUES($1,$2,'member')",[id,b.id]);
   await q("COMMIT");spaces.push({id,owner:a.id});
   const chat=(await api(a,"messaging/conversations/couple",{})).id;
   return {a,b,path:"messaging/conversations/"+chat+"/messages",endpoint:await device(b)};
 }
 async function received(id){
   const r=await fetch("http://push-sink:8765/received/"+id,{signal:AbortSignal.timeout(2500)});
   assert.ok([204,404].includes(r.status));return r.status===204;
 }
 try{
   stage="lifecycle";
   const suppressed=[];
   for(const mode of ["read","mute","disabled","logout","switch","leave"]){
     stage=mode;
     const p=await pair(),route=p.path.slice(0,-8);
     await device(p.b,p.endpoint);
     const own=await device(p.a);
     suppressed.push(own,p.endpoint);
     if(mode==="mute") await api(p.b,route+"settings",{muted:true,hours:1},"PATCH");
     if(mode==="disabled") await api(p.b,"notifications",{action:"messages",enabled:false,sounds:false});
     const data={text:"test",clientMessageId:randomUUID()};
     await api(p.a,p.path,data);
     await api(p.a,p.path,data);
     const count=async()=>{
       await q("BEGIN");
       await q("SELECT set_config('app.user_id',$1,true),set_config('app.notification_worker','1',true)",[p.b.id]);
       const rows=await q("SELECT count(*)::int AS n FROM notification_delivery_outbox WHERE user_id=$1 AND kind='message'",[p.b.id]);
       await q("COMMIT");
       return rows.rows[0].n;
     };
     assert.equal(await count(),1);
     if(mode==="read")await api(p.b,route+"read",{throughSeq:"1"});
     if(mode==="logout")await api(p.b,"auth/logout",{});
     if(mode==="switch")await device(p.a,p.endpoint);
     if(mode==="leave")await api(p.b,"couples/leave",{});
     if(mode==="logout"||mode==="switch")assert.equal(await count(),0);
   }
   const control=await pair();
   await api(control.b,"notifications/push-subscription",{action:"test",endpoint:"http://push-sink:8765/push/"+control.endpoint});
   const deadline=Date.now()+15000;
   while(!await received(control.endpoint) && Date.now()<deadline)await pause(100);
   assert.ok(await received(control.endpoint));
   for(const id of suppressed)assert.equal(await received(id),false);
   console.info("PASS dedup, author, read, mute, disabled, logout, switch, leave, test push");
   stage="provider";
   const sample=await pair();
   const gone=await device(sample.b), missing=await device(sample.b);
   for(const [code,id] of [[404,missing],[410,gone],[503,sample.endpoint]]){
     const result=await fetch("http://push-sink:8765/simulate/"+code+"/"+id,{method:"POST",signal:AbortSignal.timeout(3000)});
     assert.equal(result.status,204);
   }
   await api(sample.a,sample.path,{text:"test",clientMessageId:randomUUID()});
   const until=Date.now()+50000;
   let retried=false;
   while(Date.now()<until){
     await q("BEGIN");
     await q("SELECT set_config('app.notification_worker','1',true)");
     const r=await q("SELECT attempts,last_status,delivered_at IS NOT NULL AS delivered,next_attempt_at>now() AS waiting FROM notification_delivery_outbox WHERE user_id=$1 AND kind='message'",[sample.b.id]);
     const subs=await q("SELECT count(*)::int AS n FROM user_push_subscriptions WHERE user_id=$1",[sample.b.id]);
     await q("COMMIT");
     const row=r.rows[0];
     if(subs.rows[0].n===1 && r.rowCount===1){
       if(row.last_status===503 && row.waiting && row.attempts===1)retried=true;
       if(row.delivered && row.attempts===2 && row.last_status===201)break;
     }
     await pause(300);
   }
   assert.ok(retried && Date.now()<until && await received(sample.endpoint));
   assert.ok(!await received(gone) && !await received(missing));
   console.info("PASS provider 404/410 revoked, 503 backoff and redelivery");
   for(const n of [10,50,100]){
     stage="seed";const pairs=[];
     for(let i=0;i<n/2;i++)pairs.push(await pair());
     stage="send";
     const start=performance.now();
     const samples=await Promise.all(pairs.map(async p=>{
       await api(p.a,p.path,{text:"test",clientMessageId:randomUUID()});
       const saved=performance.now()-start;
       while(performance.now()-start<30000){
         if(await received(p.endpoint)){const ms=performance.now()-start;return {saved,ms,after:ms-saved};}
         await pause(100);
       }
       throw Error();
     }));
     const pct=(field,f)=>Math.round(samples.map(x=>x[field]).sort((a,b)=>a-b)[Math.ceil(samples.length*f)-1]);
     console.log("PASS users="+n,"messages="+samples.length,"saveP95ms="+pct("saved",.95),"afterSaveP95ms="+pct("after",.95),"sinkP50ms="+pct("ms",.5),"sinkP95ms="+pct("ms",.95),"maxMs="+pct("ms",1));
   }
 }finally{
   await q("ROLLBACK");
   for(const {id,owner} of spaces){
    await q("BEGIN");
    await q("SELECT set_config('app.user_id',$1,true),set_config('app.couple_id',$2,true),set_config('app.is_owner','1',true)",[owner,id]);
    await q("DELETE FROM couples WHERE id=$1",[id]);await q("COMMIT");
   }
   await q("DELETE FROM users WHERE id=ANY($1::uuid[])",[users]);
   await db.end();
 }
}
run().catch(e=>{console.error("FAIL local load",stage,/^[0-9A-Z]{5}$/.test(e.code)?e.code:"");process.exitCode=1;});
