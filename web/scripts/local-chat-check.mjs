import { randomBytes,randomUUID } from "node:crypto";
import { readFileSync,writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import pg from "pg";
import { assertLocalIntegrationTestTarget,LOCAL_INTEGRATION_APP_URL as origin } from "../src/lib/local-integration-config-core.mjs";

const env=process.env;
assertLocalIntegrationTestTarget(env);
const mode=process.argv[2];
if(env.TWO_LOCAL_INTEGRATION_EXECUTION!=="container" || env.TWO_TEST_APP_URL!==origin ||
  env.TWO_TEST_SMTP_HOST!=="mailpit" || env.NODE_TLS_REJECT_UNAUTHORIZED==="0" || !["seed","load"].includes(mode)) throw Error("Local Docker only");
let times=[];
const base="/api/messaging/conversations";
async function account(displayName){
  const login={email:randomUUID()+"@example.invalid",password:randomBytes(20).toString("base64url")+"!8aA"};
  let cookie="";
  async function api(path,body){
    const start=performance.now();
    const res=await fetch(origin+path,{method:body?"POST":"GET",redirect:"error",signal:AbortSignal.timeout(20000),
      headers:{origin,cookie,"Content-Type":"application/json"},body:JSON.stringify(body)});
    if(!res.ok) throw Error("HTTP "+res.status);
    if(res.headers.has("set-cookie"))cookie=res.headers.getSetCookie().map(s=>s.split(";")[0]).join("; ");
    const json=await res.json();
    times.push(performance.now()-start);
    return json.data??json;
  }
  await api("/api/auth/register",{...login,displayName});
  const mail=async path=>(await fetch("http://mailpit:8025/api/v1/"+path,{redirect:"error",signal:AbortSignal.timeout(4000)})).json();
  for(let n=0;n<40;n++){
    const msg=(await mail("messages?limit=100")).messages.find(m=>JSON.stringify(m).includes(login.email));
    if(msg){
      const token=JSON.stringify(await mail("message/"+msg.ID)).match(/token=([a-f0-9]{64})/)?.[1];
      if(!token) throw Error("Mail");
      await api("/api/auth/verify-email",{token});
      return {login,api};
    }
    await pause(250);
  }
  throw Error("Mail");
}
async function pair(){
  const [a,b]=await Promise.all([account("Саша"),account("Женя")]);
  const space=await a.api("/api/couples/create",{name:"Двое"});
  await b.api("/api/couples/join",{token:new URL(space.invite.link).pathname.split("/").at(-1)});
  const {id}=await a.api(base+"/couple",{});
  return {a,b,id};
}
function distribution(values){
  values.sort((a,b)=>a-b);
  return [50,95,99].map(p=>Math.ceil(values[Math.ceil(values.length*p/100)-1]));
}
async function run(){
  if(mode==="seed"){
    const {a,b,id}=await pair();
    await a.api(base+"/"+id+"/messages",{text:"Привет! Проверим наш чат?",clientMessageId:randomUUID()});
    writeFileSync("/manual/messenger-accounts.json",JSON.stringify([a.login,b.login],null,2),{flag:"wx",mode:0o600});
    console.log("Local pair ready");
    return;
  }
  const db=new pg.Client({host:"postgres",database:"two_local_test",user:"two_test_runtime",password:env.TWO_TEST_DB_RUNTIME_PASSWORD,
    ssl:{ca:readFileSync(env.TWO_TEST_DB_CA_FILE),rejectUnauthorized:true}});
  await db.connect();
  try{
    const stats=(await db.query("SELECT to_regclass('public.pg_stat_statements') AS present")).rows[0].present;
    const count=async()=>!stats?0:Number((await db.query(`SELECT sum(calls) total FROM public.pg_stat_statements
      WHERE userid=current_user::regrole AND dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
      AND query NOT LIKE '%pg_stat_activity%' AND query NOT LIKE '%pg_stat_statements%'`)).rows[0].total);
    const pairs=[];
    for(let i=0;i<5;i++)pairs.push(await pair());
    for(const n of [10,50,100]){
      const delays=[], received=new Set(), sent=new Map();
      const rooms=await Promise.all(pairs.map(async ({a,b,id})=>({a,b,id,start:(await a.api(base+"/"+id)).last})));
      times=[];
      const before=await count();
      let peak=0;
      const sample=setInterval(async ()=>{
        const r=await db.query("SELECT count(*) FROM pg_stat_activity WHERE usename=current_user AND pid<>pg_backend_pid()");
        peak=Math.max(peak,Number(r.rows[0].count));
      },200);
      const start=performance.now();
      const results=await Promise.allSettled(Array.from({length:n},async (_,i)=>{
        const {id,a,b,start:cursor}=rooms[Math.floor(i/2)%5];
        const who=i%2?a:b;
        const path=base+"/"+id+"/messages";
        const {message}=await who.api(path,{text:"Синтетическое сообщение",clientMessageId:randomUUID()});
        sent.set(message.id,performance.now());
        const history=await who.api(path);
        if(new Set(history.messages.map(m=>m.id)).size!==history.messages.length)throw Error("Duplicate");
        let through=cursor;
        for(let t=1;t<=3;t++){
          await pause(Math.max(0,start+t*2000-performance.now()));
          const batch=await who.api("/api/messaging/sync?conversation="+id+"&cursor="+through);
          through=batch.cursor;
          for(const row of batch.messages){
            if(!row.mine && sent.has(row.id) && !received.has(row.id)){
              received.add(row.id);delays.push(performance.now()-sent.get(row.id));
            }
          }
        }
        if(!(await who.api("/api/messaging/unread")).unread)throw Error("Unread");
      }));
      clearInterval(sample);
      const errors=results.filter(x=>x.status==="rejected").length;
      console.log({n,requests:times.length,sql:stats?(await count())-before:null,apiMs:distribution(times),observedMs:distribution(delays),peak,errors,unique:sent.size,received:received.size});
      if(errors||sent.size!==n||received.size!==n)throw Error("Load");
    }
  }finally{await db.end();}
}
run().catch(e=>{console.error("Local chat check failed",/^HTTP \d{3}$/.test(e?.message)?e.message:"");process.exitCode=1;});
