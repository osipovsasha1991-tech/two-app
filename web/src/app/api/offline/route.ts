import {tables,versions,identity,digest} from "@/lib/offline-server";
import {NextResponse} from "next/server";
import {processObjectDeletionQueue} from "@/lib/storage-cleanup";
import {selectOfflineSpace} from "@/lib/offline-selection";
import {db} from "@/lib/db";
import {withOfflineTransaction} from "@/lib/offline-db";
import {uuid} from "@/lib/calendar-transaction";
import {getCurrentUser} from "@/lib/session";
import {isSameOriginRequest, consumeRateLimit, jsonTooManyRequests} from "@/lib/security";
import {readBoundedJson} from "@/lib/request-input.mjs";
import {calendar,entries,lists,trips,items,finance,mediaCheck,photos,albums,attachments,describeRequest,type Body} from "@/lib/offline-contract";
import * as eventsApi from "../calendar/events/route";
import * as entriesApi from "../couples/entries/route";
import * as listsApi from "../couples/task-lists/route";
import * as tripsApi from "../couples/trips/route";
import * as itemsApi from "../couples/trips/items/route";
import * as financeApi from "../couples/finance/route";

import * as photoApi from "../couples/photos/route";
import * as albumApi from "../couples/albums/route";
import * as fileApi from "../couples/trips/attachments/[attachmentId]/route";
import * as bookingApi from "../couples/trips/bookings/[bookingId]/attachments/route";
import {GET as photoBytes} from "../couples/photos/[id]/route";

type Handler = (request:Request)=>Promise<Response|undefined>;
const routes:Record<string,{GET?:Handler; POST?:Handler; PATCH?:Handler; DELETE?:Handler}>={
  [albums]:albumApi,[photos]:{GET:photoApi.GET,PATCH:photoApi.PATCH,DELETE:photoApi.DELETE},
  [calendar]:eventsApi, [entries]:entriesApi, [lists]:listsApi,
  [trips]:tripsApi, [items]:itemsApi, [finance]:financeApi,
};
const json=(data:Body,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store",Vary:"Cookie"}});
const denied=()=>json({error:"Аккаунт или состав пары изменился. Откройте TWO заново.",locked:true},403);
const invalid=()=>json({error:"Проверьте параметры операции."},400);

async function transact(request:Request, write:boolean) {
  const user=await getCurrentUser();
  if (!user) return json({error:"Войдите в аккаунт."},401);
  if (!await consumeRateLimit("offline:"+user.id,1800,3600)) return jsonTooManyRequests();
  const input=write ? await readBoundedJson(request,96*1024) : null;
  const path=write ? input?.path : new URL(request.url).searchParams.get("path") ?? "";
  const method=write ? input?.method : "GET";
  if (typeof path!=="string" || path.length>2048 || typeof method!=="string" ||
      (write && !["POST","PATCH","DELETE"].includes(method))) return invalid();
  const client=await db.connect();
  let finished=false, destroy=false;
  try {
    await client.query(write?"BEGIN":"BEGIN ISOLATION LEVEL REPEATABLE READ");
    const who=await identity(client,user.id,write);
    if (!who || (path && (who.scope!==request.headers.get("X-Two-Scope") ||
        who.membership!==request.headers.get("X-Two-Membership")))) return denied();
    if (!path && !write) {
      const supported=(await client.query("SELECT to_regclass('public.offline_receipts') IS NOT NULL AS ready")).rows[0].ready;
      const response=json({supported,filesEnabled:supported,chatEnabled:supported&&process.env.TWO_MESSAGING_ENABLED==="1",scope:who.scope,membership:who.membership,members:who.members});
      if (supported) await selectOfflineSpace(response,who.scope);
      return response;
    }
    if(!write&&path===mediaCheck&&who.own) {
      const ids=(request.headers.get("X-Two-Media")??"").split(",");
      if(ids.length>80||ids.some(id=>!uuid.test(id))) return invalid();
      // Same RLS policies and authenticated membership as the content handlers.
      const visible=await client.query(`SELECT id FROM couple_photos WHERE id=ANY($1::uuid[]) AND couple_id=$2
        UNION ALL SELECT id FROM trip_booking_attachments WHERE id=ANY($1::uuid[]) AND couple_id=$2`,
        [ids,who.scope.split(":")[1]]);
      return json({ids:visible.rows.map(row=>row.id)});
    }
    const body=(input?.body ?? {}) as Body;
    if (!path.startsWith("/api/") || !body || typeof body!=="object" || Array.isArray(body)) return invalid();
    const {resource,params,group,create,id}=describeRequest(path,method,body);
    let handler=routes[resource]?.[method as "GET"|"POST"|"PATCH"|"DELETE"];
    const asset=resource.match(/^\/api\/couples\/(photos|trips\/attachments)\/([a-f0-9-]{36})$/i);
    if(!write&&asset&&uuid.test(asset[2])&&who.own) {
      const inner=new Request(new URL(path,request.url),{headers:request.headers});
      return await withOfflineTransaction(client,()=>asset[1]==="photos"
        ?photoBytes(inner,{params:Promise.resolve({id:asset[2]})})
        :fileApi.GET(inner,{params:Promise.resolve({attachmentId:asset[2]})}));
    }
    const bookingId=params.get("bookingId");
    if(resource===attachments&&bookingId&&uuid.test(bookingId)) {
      if(!write) handler=req=>bookingApi.GET(req,{params:Promise.resolve({bookingId})});
      if(method==="DELETE"&&uuid.test(id)) handler=req=>fileApi.DELETE(req,{params:Promise.resolve({attachmentId:id})});
    }
    if (!handler || (write && !Object.hasOwn(tables,group)) || (!who.own && resource!==calendar)) return invalid();
    if (resource===entries && (["memory"].includes(String(body.kind ?? params.get("kind"))) ||
      ["clear-shopping-completed"].includes(String(body.action)))) return invalid();
    const inner=new Request(new URL(path,request.url),{method,headers:request.headers,
      ...(write && method!=="DELETE"?{body:JSON.stringify(body)}:{})});
    inner.headers.delete("content-length");
    const call=async()=>{
      const response=await withOfflineTransaction(client,()=>handler(inner));
      if (!response) throw Error("offline handler");
      return response;
    };
    if (!write) {
      const response=await call();
      if (!response.ok) return response;
      const payload=await response.json();
      if(resource===photos) for(const row of payload.photos) delete row.thumbnailKey;
      const tokens:Record<string,string>={};
      for (const [name,value] of Object.entries(payload)) {
        if (!Array.isArray(value) || !Object.hasOwn(tables,name)) continue;
        const ids=value.map(row=>row.id).filter(v=>typeof v==="string" && uuid.test(v));
        Object.assign(tokens,await versions(client,name,ids));
      }
      await client.query("COMMIT");
      finished=true;
      return json({payload,versions:tokens,scope:who.scope,membership:who.membership});
    }
    const key=input?.key;
    if (typeof key!=="string" || !uuid.test(key) || (!create && !uuid.test(id))) return invalid();
    const hash=digest(JSON.stringify([who.membership,path,method,body,input?.version]));
    const tripAlbum=async(trip:string)=>resource===trips&&create
      ?(await client.query("SELECT id FROM couple_albums WHERE trip_id=$1",[trip])).rows[0]?.id:undefined;
    const logged=(await client.query(`SELECT request_hash,result_id,result_version FROM offline_receipts
      WHERE user_id=$1 AND operation_id=$2`,[user.id,key])).rows[0];
    if (logged) return logged.request_hash===hash ?
      json({id:logged.result_id,version:logged.result_version,albumId:await tripAlbum(logged.result_id),replayed:true}) : invalid();
    if (!create) {
      const current=(await versions(client,group,[id],true))[id];
      if (!current) return json({error:"Запись удалена или больше недоступна."},404);
      if (current!==input?.version) return json({error:"Запись изменили на другом устройстве.",conflict:current},409);
    }
    const response=await call();
    if (!response.ok) return response;
    const result=await response.json();
    const saved=create ? (result.id ?? result.event?.id ?? result.entry?.id ?? result.list?.id ??
      result.album?.id ?? result.trip?.id ?? result.item?.id ?? result.task?.id) : id;
    if (typeof saved!=="string" || !uuid.test(saved)) throw Error("offline result");
    const version=(await versions(client,group,[saved]))[saved] ?? null;
    const albumId=await tripAlbum(saved);
    await client.query(`INSERT INTO offline_receipts(user_id,operation_id,membership_id,request_hash,result_id,result_version)
      VALUES ($1,$2,$3,$4,$5,$6)`,[user.id,key,who.own,hash,saved,version]);
    await client.query("COMMIT");
    finished=true;
    return json({id:saved,version,albumId,result});
  } finally {
    if (!finished) try { await client.query("ROLLBACK"); } catch { destroy=true; }
    client.release(destroy);
    if(finished&&method==="DELETE"&&path.split("?")[0]===photos)
      await processObjectDeletionQueue(10).catch(()=>undefined);
  }
}

// A domain handler can still borrow a short-lived connection for session
// checks or rate limits. Leave headroom in the ten-connection pool.
let active=0;
const waiting:Array<()=>void>=[];
async function handle(request:Request,write:boolean) {
  if (write && !isSameOriginRequest(request)) return denied();
  if(active>=6) await new Promise<void>(resolve=>waiting.push(resolve));
  else active++;
  try { return await transact(request,write); }
  catch {
    console.error("Offline synchronization unavailable.");
    return json({error:"Синхронизация временно недоступна."},503);
  } finally {
    const next=waiting.shift();
    if(next) next(); else active--;
  }
}

export function GET(request:Request) { return handle(request,false); }
export function POST(request:Request) { return handle(request,true); }
