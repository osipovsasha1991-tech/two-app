import type {PoolClient} from "pg";
import {randomUUID} from "node:crypto";
import {chatObject} from "../object-storage";
import {codec,describe,inspect,cap} from "./media.mjs";
import {keyring,unwrap} from "./crypto.mjs";

export class ChatError extends Error {
  constructor(public status:number,public code:string){super(code);}
}
export const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
type FileRow={id:string;metadata:Buffer;bytes:number;conversation_id:string;client_id:string;sender_id:string;message_id:string};
export function metadata(row:FileRow,dek:Buffer){
  return JSON.parse(codec(dek,row).open(row.metadata,"metadata").toString("utf8"));
}
export async function beginUpload(client:PoolClient,user:string,id:string,dek:Buffer,body:Record<string,unknown>){
  const {clientMessageId,name,mime,size}=body;
  if(typeof clientMessageId!=="string"||!uuid.test(clientMessageId)||typeof mime!=="string")throw new ChatError(400,"invalid_request");
  let info;
  try {info=describe(name,mime,size);}catch{throw new ChatError(400,"invalid_file");}
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,341))",[user]);
  // Offline clients reserve one position at a time. If the POST response
  // is lost, return that still-empty reservation without spending quota twice.
  const position=body.offlinePosition;
  if(position!==undefined){
    if(typeof position!=="number"||!Number.isInteger(position)||position<0||position>=10)
      throw new ChatError(400,"invalid_request");
    const prior=(await client.query(`SELECT * FROM messaging.files
      WHERE sender_id=$1 AND client_id=$2 AND conversation_id=$3 AND position=$4
        AND state='pending' AND expires>now() FOR UPDATE`,[user,clientMessageId,id,position])).rows[0];
    if(prior){
      if(prior.bytes!==size||JSON.stringify(metadata(prior,dek))!==JSON.stringify(info))throw new ChatError(409,"idempotency_conflict");
      return {id:prior.id};
    }
  }
  const {rows:[q]}=await client.query(`SELECT coalesce(sum(bytes),0) total,
    count(*) FILTER(WHERE client_id=$2) amount, coalesce(sum(bytes) FILTER(WHERE client_id=$2),0) batch
    FROM messaging.files WHERE sender_id=$1 AND state<>'discard'`,[user,clientMessageId]);
  if(Number(q.amount)>=10||Number(q.total)+Number(size)>512*1024*1024||Number(q.batch)+Number(size)>32*1024*1024)throw new ChatError(409,"quota");
  const file={id:randomUUID(),sender_id:user,conversation_id:id,client_id:clientMessageId};
  const sealed=codec(dek,file).seal(Buffer.from(JSON.stringify(info)),"metadata");
  await client.query("INSERT INTO messaging.files(id,conversation_id,sender_id,client_id,bytes,metadata,position) VALUES($1,$2,$3,$4,$5,$6,$7)",
    [file.id,id,user,clientMessageId,size,sealed,position??null]);
  return {id:file.id};
}

let active=0;
export async function binary(client:PoolClient,user:string,path:string[],req:Request){
  const [,id,,fid]=path;
  const write=req.method==="PUT";
  if(!uuid.test(id)||!uuid.test(fid)||path.length!==4||(!write&&req.method!=="GET"))throw new ChatError(400,"invalid_request");
  const load=async()=> (await client.query(`SELECT f.*,k.wrapped,k.kek_version FROM messaging.files f
    JOIN messaging.conversation_keys k USING(conversation_id)
    WHERE f.conversation_id=$1 AND f.id=$2 AND messaging.actor()=$3 AND ${write?
      "f.sender_id=$3 AND f.state IN ('pending','ready') AND f.expires>now() AND messaging.can_access($1,true) FOR UPDATE OF f":
      "f.state='linked' AND EXISTS (SELECT FROM messaging.messages m WHERE m.id=f.message_id AND NOT m.deleted AND NOT EXISTS(SELECT FROM messaging.actions a WHERE a.message_id=m.id AND a.kind='hide'))"}`,[id,fid,user])).rows[0];
  const row=await load();
  if(!row)throw new ChatError(404,"not_found");
  const dek=unwrap(keyring(),id,row.kek_version,row.wrapped);
  const cipher=codec(dek,row);
  const info=metadata(row,dek);
  if(write){
    if(row.state==="ready")return {id:fid};
    if(active>=2)throw new ChatError(429,"busy");
    if(!req.body||Number(req.headers.get("content-length"))!==row.bytes||row.bytes>cap)throw new ChatError(400,"size");
    active++;
    try{
      const reader=req.body.getReader(), data=Buffer.alloc(row.bytes);
      const timer=setTimeout(()=>void reader.cancel().catch(()=>{}),30000);
      let offset=0;
      try{
        while(true){
          const {value,done}=await reader.read();
          if(done)break;
          if(value.length>data.length-offset){await reader.cancel();throw new ChatError(400,"size");}
          data.set(value,offset);offset+=value.length;
        }
      }finally{clearTimeout(timer);reader.releaseLock();}
      if(offset!==row.bytes||req.signal.aborted)throw new ChatError(400,"size");
      const checked=await inspect(data,info).catch(()=>null);
      if(!checked)throw new ChatError(422,"invalid_file");
      const {body,thumb,details}=checked;
      if(body.length>cap)throw new ChatError(413,"size");
      await chatObject(fid,false,cipher.pack(body));
      if(thumb)await chatObject(fid,true,cipher.seal(thumb,"thumbnail"));
      if(req.signal.aborted)throw new ChatError(409,"cancelled");
      const sealed=cipher.seal(Buffer.from(JSON.stringify({...details,thumbnail:!!thumb,size:body.length})),"metadata");
      const {rowCount}=await client.query("UPDATE messaging.files SET metadata=$2,state='ready',bytes=greatest(bytes,$3) WHERE id=$1 AND messaging.can_access(conversation_id,true) AND expires>now()",[fid,sealed,body.length]);
      if(!rowCount)throw new ChatError(409,"archived");
      return {id:fid};
    }finally{active--;}
  }
  const params=new URL(req.url).searchParams;
  const thumb=params.has("thumb");
  if(thumb&&!info.thumbnail)throw new ChatError(404,"not_found");
  const headers=new Headers({"X-Content-Type-Options":"nosniff","Cache-Control":"private, no-store","Content-Security-Policy":"default-src 'none'; sandbox",
    "Content-Type":thumb?"image/webp":info.mime,"Cross-Origin-Resource-Policy":"same-origin"});
  if(!thumb&&(params.has("download")||info.kind==="document"))headers.set("Content-Disposition","attachment; filename*=UTF-8''"+encodeURIComponent(info.name).replace(/['()*]/g,x=>"%"+x.charCodeAt(0).toString(16)));
  const range=thumb?null:req.headers.get("range");
  let start=0,end=info.size-1;
  if(range){
    const match=/^bytes=(\d*)-(\d*)$/.exec(range);
    if(!match||(!match[1]&&!match[2]))throw new ChatError(416,"range");
    start=match[1]?Number(match[1]):Math.max(0,info.size-Number(match[2]));
    if(match[1]&&match[2])end=Math.min(end,Number(match[2]));
    if(start>end)throw new ChatError(416,"range");
    headers.set("Content-Range",`bytes ${start}-${end}/${info.size}`);
  }
  if(!thumb)headers.set("Accept-Ranges","bytes");
  const bytes=await chatObject(fid,thumb);
  if(!bytes||!(await load()))throw new ChatError(404,"not_found");
  const output=thumb?cipher.open(bytes,"thumbnail"):cipher.unpack(bytes,info.size,start,end);
  headers.set("Content-Length",String(output.length));
  return new Response(new Uint8Array(output),{status:range?206:200,headers});
}
