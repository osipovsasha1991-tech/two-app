import { unsafeText } from "../safety.mjs";
import {cardRequest,resolveCards} from "./card-store";
import {encodeCard,labels,reference,unpack} from "./cards.mjs";
const cardLabel=(type:string)=>labels[type as keyof typeof labels]||"Карточка";
import { deferDuringQuietHours } from "../notification-time-core.mjs";
import { chatHint, enqueueChatPush, messengerPushEnabled } from "./push";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { decrypt, encrypt, keyring, unwrap, validText, wrap } from "./crypto.mjs";

import {ChatError,uuid,metadata,beginUpload} from "./files";
const decimal = /^(0|[1-9]\d{0,17})$/;
function requireInput(valid: unknown): asserts valid {
  if (!valid) throw new ChatError(400,"invalid_request");
}
function fields(body: Record<string,unknown>, ...names: string[]) {
  requireInput(Object.keys(body).every(k => names.includes(k)));
}

type Ring = ReturnType<typeof keyring>;
type Envelope = { id:string; wrapped:Buffer; kek_version:number };
function unlock(ring:Ring, c:Envelope) {
  return unwrap(ring,c.id,c.kek_version,c.wrapped);
}

// Serialize with the leave transaction without relying on owner-only UPDATE
// policies for couple_members. Re-read membership after acquiring the lock.
export async function ensureChat(client:PoolClient, couple:string, ring:Ring) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))",[couple]);
  const {rows} = await client.query("SELECT user_id,membership_id FROM couple_members WHERE couple_id=$1 ORDER BY user_id",[couple]);
  if (rows.length!==2) return null;
  const existing = await client.query("SELECT id FROM messaging.conversations WHERE couple_id=$1 AND closed_at IS NULL",[couple]);
  if (existing.rowCount) return existing.rows[0].id;
  const id=randomUUID();
  await client.query(`INSERT INTO messaging.conversations(id,couple_id,first_user,second_user,first_join,second_join)
    VALUES($1,$2,$3,$4,$5,$6)`,[id,couple,rows[0].user_id,rows[1].user_id,rows[0].membership_id,rows[1].membership_id]);
  await client.query("INSERT INTO messaging.conversation_keys(conversation_id,kek_version,wrapped) VALUES($1,$2,$3)",[id,ring.version,wrap(ring,id)]);
  return id;
}

const visible="NOT m.deleted AND NOT EXISTS (SELECT FROM messaging.actions h WHERE h.message_id=m.id AND h.kind='hide')";
const summary = `SELECT c.*, k.wrapped,k.kek_version,
  ${messengerPushEnabled()?"coalesce(s.muted OR s.muted_until>now(),false)":"coalesce(s.muted,false)"} muted,coalesce(s.hidden,false) hidden,
  coalesce(me.seen,0) seen,coalesce(peer.seen,0) peer_seen,coalesce(peer.delivered,0) peer_delivered,
  peer.typing_until > clock_timestamp() typing,
  CASE WHEN c.closed_at IS NULL THEN p.display_name END partner,
  CASE WHEN c.closed_at IS NULL AND p.avatar_key IS NOT NULL THEN p.user_id END avatar,
  CASE WHEN c.closed_at IS NULL THEN (SELECT count(*)::int FROM messaging.messages m
    WHERE m.conversation_id=c.id AND ${visible} AND m.seq>coalesce(me.seen,0) AND m.sender_id<>$1) ELSE 0 END unread
  FROM messaging.conversations c JOIN messaging.conversation_keys k ON k.conversation_id=c.id
  LEFT JOIN messaging.conversation_settings s ON s.conversation_id=c.id AND s.user_id=$1
  LEFT JOIN messaging.conversation_members me ON me.conversation_id=c.id AND me.user_id=$1
  LEFT JOIN messaging.conversation_members peer ON peer.conversation_id=c.id AND peer.user_id<>$1
  LEFT JOIN public.profiles p ON c.closed_at IS NULL AND p.user_id=CASE WHEN c.first_user=$1 THEN c.second_user ELSE c.first_user END`;

type MessageRow={id:string; sender_id:string; seq:string; created_at:Date; sealed:Buffer; client_message_id:string;version:number;deleted:boolean;reply_id:string|null;has_files:boolean;changed:string};
function message(row:MessageRow, id:string, user:string, dek:Buffer) {
  const text=row.deleted?"":decrypt(dek,id,row.id,row.sender_id,row.version===1?row.seq:row.seq+"v"+row.version,row.sealed);
  return { id:row.id, seq:row.seq, mine:row.sender_id===user, createdAt:row.created_at,version:row.version,
    clientMessageId:row.sender_id===user ? row.client_message_id : undefined,
    ...unpack(text),deleted:row.deleted,replyId:row.reply_id };
}

async function hydrate(client:PoolClient,rows:MessageRow[],id:string,user:string,dek:Buffer){
  if(!rows.length)return [];
  const ids=rows.map(r=>r.id);
  const responses=await client.query("SELECT * FROM messaging.actions WHERE message_id=ANY($1::uuid[])",[ids]);
  const replies=rows.map(r=>r.reply_id).filter(Boolean);
  const originals=replies.length?(await client.query("SELECT m.* FROM messaging.messages m WHERE m.id=ANY($1::uuid[]) AND m.conversation_id=$2 AND "+visible,[replies,id])).rows:[];
  const fileIds=rows.filter(r=>r.has_files).map(r=>r.id);
  for(const original of originals)if(original.has_files&&!fileIds.includes(original.id))fileIds.push(original.id);
  const files=fileIds.length?(await client.query("SELECT * FROM messaging.files WHERE message_id=ANY($1::uuid[]) AND state='linked' ORDER BY position",[fileIds])).rows:[];
  return rows.map(row=>{
    const actions=responses.rows.filter(a=>a.message_id===row.id);
    const hidden=actions.some(a=>a.kind==="hide");
    if(hidden||row.deleted)return {id:row.id,seq:row.seq,hidden,deleted:true,card:undefined,text:"",createdAt:row.created_at,mine:row.sender_id===user,files:[],reactions:[],version:row.version};
    const original=originals.find(m=>m.id===row.reply_id);
    const quote=original&&message(original,id,user,dek);
    const first=quote&&!quote.text&&files.find(f=>f.message_id===quote.id);
    const label=first?({photo:"Фото",voice:"Голосовое сообщение",video:"Видео",document:"Документ"} as Record<string,string>)[metadata(first,dek).kind]:null;
    return {...message(row,id,user,dek),
      quote:quote?{id:quote.id,mine:quote.mine,text:[...quote.text].slice(0,100).join("")||(quote.card?cardLabel(quote.card.type):label)||"Вложение"}:null,
      files:files.filter(f=>f.message_id===row.id).map(f=>({id:f.id,...metadata(f,dek)})),
      pinned:actions.some(a=>a.kind==="pin"),
      reactions:actions.filter(a=>a.kind==="reaction").map(a=>({mine:a.actor===user,symbol:a.symbol}))};
  });
}
async function mutate(client:PoolClient,id:string,user:string,dek:Buffer,body:Record<string,unknown>){
  const {messageId,op,text,symbol,version}=body;
  requireInput(typeof messageId==="string"&&uuid.test(messageId));
  const row=(await client.query("SELECT m.* FROM messaging.messages m WHERE m.id=$1 AND m.conversation_id=$2 AND "+visible,[messageId,id])).rows[0];
  if(!row)throw new ChatError(404,"not_found");
  if(op==="edit"||op==="delete"){
    if(row.sender_id!==user)throw new ChatError(403,"author_only");
    if(version!==row.version)throw new ChatError(409,"conflict");
  }
  const revision=(await client.query("UPDATE messaging.conversations SET revision=revision+1 WHERE id=$1 RETURNING revision",[id])).rows[0].revision;
  if(op==="edit"){
    const {card}=message(row,id,user,dek);
    requireInput(typeof text==="string"&&(validText(text)||(text===""&&(row.has_files||card))));
    if(unsafeText(text)) throw new ChatError(409,"unsafe_content");
    const payload=card?encodeCard(card,text):text||"\0";
    requireInput(Buffer.byteLength(payload)<=32000);
    const sealed=encrypt(dek,id,messageId,user,row.seq+"v"+(row.version+1),payload);
    await client.query("UPDATE messaging.messages SET sealed=$2,version=version+1,changed=$3 WHERE id=$1",[messageId,sealed,revision]);
  }else if(op==="delete"){
    await client.query("UPDATE messaging.messages SET deleted=true,changed=$2 WHERE id=$1",[messageId,revision]);
    await client.query("DELETE FROM messaging.actions WHERE message_id=$1 AND kind<>'hide'",[messageId]);
    await client.query("UPDATE messaging.files SET state='discard',expires=now() WHERE message_id=$1",[messageId]);
  }else{
    requireInput(op==="pin"||op==="unpin"||op==="reaction"||op==="hide");
    if(op==="unpin"||op==="reaction")await client.query("DELETE FROM messaging.actions WHERE message_id=$1 AND (kind='pin' AND $2='unpin' OR kind='reaction' AND $2='reaction' AND actor=$3)",[messageId,op,user]);
    if(op==="reaction")requireInput(["","❤️","👍","😍","😂","🔥","🥰","😢","😮","👏","💚","🙏","🎉"].includes(String(symbol))&&typeof symbol==="string");
    if(op==="pin"&&Number((await client.query("SELECT count(*) FROM messaging.actions WHERE conversation_id=$1 AND kind='pin' AND message_id<>$2",[id,messageId])).rows[0].count)>=10)throw new ChatError(409,"pin_limit");
    if(op!=="unpin"&&(op!=="reaction"||symbol))await client.query("INSERT INTO messaging.actions(conversation_id,message_id,actor,kind,symbol) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",[id,messageId,user,op,op==="reaction"?symbol:""]);
    await client.query("UPDATE messaging.messages SET changed=$2 WHERE id=$1",[messageId,revision]);
  }
  return {ok:true};
}
export async function messaging(client:PoolClient, user:string, path:string[], method:string, params:URLSearchParams, body:Record<string,unknown>) {
  const ring=keyring();
  const context=(await client.query("SELECT messaging.actor() actor,nullif(current_setting('app.couple_id',true),'') couple")).rows[0];
  if(context.actor!==user) throw new ChatError(401,"session_expired");
  const couple=context.couple;
  const [base,chat,action]=path;
  const get=method==="GET";
  if(path.length===1 && base==="unread" && get) {
    const {rows}=await client.query(`SELECT count(*)::int AS unread FROM messaging.conversations c
      JOIN messaging.messages m ON m.conversation_id=c.id AND m.sender_id<>$1
      LEFT JOIN messaging.conversation_members r ON r.conversation_id=c.id AND r.user_id=$1
      WHERE c.closed_at IS NULL AND ${visible} AND m.seq>coalesce(r.seen,0)`,[user]);
    return rows[0];
  }
  if(base==="conversations" && path.length===1 && get) {
    const before=params.get("before");
    requireInput(!before || uuid.test(before));
    const {rows}=await client.query(`${summary}
      WHERE NOT coalesce(s.hidden,false) AND ($2::uuid IS NULL OR (c.closed_at IS NOT NULL AND
        (c.created_at,c.id)<(SELECT created_at,id FROM messaging.conversations WHERE id=$2)))
      ORDER BY (c.closed_at IS NULL) DESC,c.created_at DESC,c.id DESC LIMIT 21`,[user,before]);
    const page=rows.slice(0,20);
    const latest=await client.query(`SELECT m.* FROM messaging.conversations c JOIN messaging.messages m
      ON m.id=(SELECT m.id FROM messaging.messages m WHERE m.conversation_id=c.id AND ${visible} ORDER BY seq DESC LIMIT 1) WHERE c.id=ANY($1::uuid[])`,[page.map(c=>c.id)]);
    const media=(await client.query("SELECT * FROM messaging.files WHERE state='linked' AND position=0 AND message_id=ANY($1::uuid[])",[latest.rows.map(r=>r.id)])).rows;
    const items=page.map(c=>{
      const row=latest.rows.find(m=>m.conversation_id===c.id);
      const dek=unlock(ring,c);
      const preview=row?message(row,c.id,user,dek):null;
      const item=media.find(f=>f.message_id===row?.id);
      const label=item?({photo:"Фото",video:"Видео",voice:"Голосовое сообщение",document:"Документ"} as Record<string,string>)[metadata(item,dek).kind]:"";
      return {id:c.id,hint:chatHint(c.id),archived:!!c.closed_at,closedAt:c.closed_at,partner:c.partner,avatar:c.avatar,
        unread:c.unread,muted:c.muted,preview:preview?.card?cardLabel(preview.card.type):[label,preview?.text.slice(0,100)].filter(Boolean).join(" · "),time:preview?.createdAt??c.created_at};
    });
    let state=couple?"waiting":"no_space";
    if(items.some(c=>!c.archived)) state="ready";
    else if(couple && !before && (await client.query("SELECT 1 FROM couple_members WHERE couple_id=$1",[couple])).rowCount===2) state="needs_initialization";
    return {items,state,nextBefore:rows.length>20?page.at(-1)?.id:null};
  }
  if(base==="conversations" && chat==="couple" && path.length===2 && method==="POST"){
    fields(body);
    const id=couple && await ensureChat(client,couple,ring);
    if(!id) throw new ChatError(409,"partner_required");
    return {id};
  }

  const sync=base==="sync" && path.length===1 && get;
  const id=sync?params.get("conversation"):chat;
  requireInput(id && uuid.test(id) && (sync || (base==="conversations" && path.length<=3)));
  if(!get && action!=="search" && couple) await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))",[couple]);
  const c=(await client.query(summary+" WHERE c.id=$2",[user,id])).rows[0];
  if(!c) throw new ChatError(404,"not_found");
  const archived=!!c.closed_at;
  const info={id,archived,partner:c.partner,avatar:c.avatar,closedAt:c.closed_at,muted:c.muted,hidden:c.hidden,
    seen:c.seen,peerSeen:c.peer_seen,peerDelivered:c.peer_delivered,typing:!!c.typing,unread:c.unread,last:c.last_seq};
  const dek=unlock(ring,c);
  if(get && !sync && !action) return {...info,revision:c.revision,capabilities:2};
  if(action==="search"&&method==="POST"){
    requireInput(typeof body.query==="string"&&body.query.trim()&&body.query.length<=128);
    const before=body.before??null;
    requireInput(before===null||typeof before==="string"&&decimal.test(before));
    await client.query("SET LOCAL statement_timeout='2s'");
    const {rows}=await client.query("SELECT m.* FROM messaging.messages m WHERE m.conversation_id=$1 AND ($2::bigint IS NULL OR seq<$2) AND "+visible+" ORDER BY seq DESC LIMIT 41",[id,before]);
    const candidates=await hydrate(client,rows.slice(0,40),id,user,dek);
    const query=body.query.trim().normalize().toLowerCase();
    const refs=candidates.flatMap(m=>m.card?[m.card]:[]);
    const cards=refs.length&&!archived?await resolveCards(client,id,refs):[];
    let idx=0;
    return {items:candidates.filter(m=>[m.text,...(m.card?[cardLabel(m.card.type),cards[idx++]?.title??""]:[]),...m.files.map(f=>f.name)].some(t=>t.normalize().toLowerCase().includes(query))),before:rows.length>40?rows[39].seq:null};
  }
  if(get && (action==="messages" || sync)){
    const revision=params.get("revision")??"0";
    if(!decimal.test(revision)||BigInt(revision)>BigInt(c.revision))throw new ChatError(409,"resync_required");
    const delta=sync&&revision!==c.revision?(await client.query("SELECT * FROM messaging.messages WHERE conversation_id=$1 AND changed>$2 ORDER BY changed LIMIT 41",[id,revision])).rows:[];
    const pins=!sync||revision!==c.revision?(await client.query("SELECT m.* FROM messaging.messages m JOIN messaging.actions a ON a.message_id=m.id AND a.kind='pin' WHERE m.conversation_id=$1 AND "+visible+" ORDER BY m.seq DESC LIMIT 10",[id])).rows:undefined;
    const updates={changes:await hydrate(client,delta.slice(0,40),id,user,dek),revision:delta.length>40?delta[39].changed:c.revision,
      pins:pins?await hydrate(client,pins,id,user,dek):undefined};
    const cursor=params.get("cursor");
    const before=params.get("before");
    if(sync && (!cursor || !decimal.test(cursor) || BigInt(cursor)>BigInt(c.last_seq))) throw new ChatError(409,"resync_required");
    requireInput(!before || (!sync && decimal.test(before)));
    // Include the first unseen incoming message even when it is older than
    // the latest page. Continue forward via sync and backward via before.
    if(!sync && !before && !archived && c.unread && params.get("fromUnread")==="1"){
      const {rows}=await client.query(`SELECT * FROM messaging.messages WHERE conversation_id=$1
        AND seq >= greatest(1,(SELECT min(seq) FROM messaging.messages m WHERE conversation_id=$1
          AND sender_id<>$2 AND seq>$3 AND ${visible})-10) ORDER BY seq LIMIT 40`,[id,user,c.seen]);
      return {...info,...updates,messages:await hydrate(client,rows,id,user,dek),more:rows[0].seq!=="1",cursor:rows.at(-1).seq};
    }
    const result=await client.query(`SELECT * FROM messaging.messages WHERE conversation_id=$1 AND seq<=$2
      AND (${sync?"seq>$3::bigint":"$3::bigint IS NULL OR seq<$3::bigint"})
      ORDER BY seq ${sync?"ASC":"DESC"} LIMIT 41`,[id,c.last_seq,sync?cursor:before]);
    const page=result.rows.slice(0,40);
    if(!sync) page.reverse();
    let soundAllowed=false;
    if(sync && messengerPushEnabled() && !archived && !c.muted && page.some(m=>m.sender_id!==user)){
      const pref=(await client.query("SELECT message_sounds,time_zone,quiet_hours_start,quiet_hours_end FROM user_notification_settings WHERE user_id=$1",[user])).rows[0];
      const now=new Date();
      soundAllowed=!!pref?.message_sounds && deferDuringQuietHours(now,{timeZone:pref.time_zone,quietHoursStart:pref.quiet_hours_start?.slice(0,5),quietHoursEnd:pref.quiet_hours_end?.slice(0,5)})?.getTime()===now.getTime();
    }
    return {...info,...updates,soundAllowed,messages:await hydrate(client,page,id,user,dek),more:result.rows.length>40,cursor:page.at(-1)?.seq??cursor??"0"};
  }
  if(method==="PATCH" && action==="settings"){
    const field=archived?"hidden":"muted";
    if(!archived && messengerPushEnabled()){
      fields(body,"muted","hours");
      const hours=body.hours??0;
      requireInput(typeof body.muted==="boolean" && [0,1,8,24].includes(hours as number) && (!hours || body.muted));
      await client.query(`INSERT INTO messaging.conversation_settings(conversation_id,user_id,muted,muted_until)
        VALUES($1,$2,$3,CASE WHEN $4::integer>0 THEN now()+make_interval(hours=>$4::integer) END)
        ON CONFLICT(conversation_id,user_id) DO UPDATE SET muted=excluded.muted,muted_until=excluded.muted_until`,[id,user,body.muted&&!hours,hours]);
      return {ok:true};
    }
    fields(body,field);
    requireInput(typeof body[field]==="boolean");
    await client.query(`INSERT INTO messaging.conversation_settings(conversation_id,user_id,${field})
      VALUES($1,$2,$3) ON CONFLICT(conversation_id,user_id) DO UPDATE SET ${field}=excluded.${field}`,[id,user,body[field]]);
    return {ok:true};
  }
  if(archived) throw new ChatError(409,"archived");
  requireInput(method==="POST" && couple===c.couple_id);
  if(action==="cards")return cardRequest(client,id,body);
  if(action==="actions")return mutate(client,id,user,dek,body);
  if(action==="uploads")return beginUpload(client,user,id,dek,body);
  if(action==="cancel"){
    requireInput(typeof body.id==="string"&&uuid.test(body.id));
    await client.query("UPDATE messaging.files SET state='discard',expires=now() WHERE conversation_id=$1 AND id=$2 AND sender_id=$3 AND state IN ('pending','ready')",[id,body.id,user]);
    return {ok:true};
  }
  if(action==="messages"){
    fields(body,"clientMessageId","text","files","replyId","card");
    const card=reference(body.card);
    requireInput(body.card===undefined||card);
    const files=body.files??[], reply=body.replyId??null;
    requireInput(Array.isArray(files)&&files.length<=10&&files.every(f=>typeof f==="string"&&uuid.test(f))&&new Set(files).size===files.length);
    requireInput(reply===null||typeof reply==="string"&&uuid.test(reply));
    const {clientMessageId,text}=body;
    requireInput(typeof clientMessageId==="string" && uuid.test(clientMessageId) && typeof text==="string" && (validText(text)||((files.length||card)&&text==="")));
    const existing=(await client.query("SELECT * FROM messaging.messages WHERE conversation_id=$1 AND sender_id=$2 AND client_message_id=$3",[id,user,clientMessageId])).rows[0];
    if(existing){
      const [prior]=await hydrate(client,[existing],id,user,dek);
      if(JSON.stringify(prior.card??null)!==JSON.stringify(card)||prior.deleted||prior.text!==text||existing.reply_id!==reply||prior.files.map(f=>f.id).join()!==files.join()) throw new ChatError(409,"idempotency_conflict");
      return {message:prior};
    }
    if(card){
      requireInput(!files.length);
      const [current]=await resolveCards(client,id,[card]);
      if(!current)throw new ChatError(404,"not_found");
      requireInput(current.ref.anchor===card.anchor);
    }
    if(unsafeText(text)) throw new ChatError(409,"unsafe_content");
    const payload=card?encodeCard(card,text):text||"\0";
    requireInput(Buffer.byteLength(payload)<=32000);
    if(reply&&!(await client.query("SELECT m.id FROM messaging.messages m WHERE m.id=$1 AND conversation_id=$2 AND "+visible,[reply,id])).rowCount)throw new ChatError(404,"not_found");
    const seq=(await client.query("UPDATE messaging.conversations SET last_seq=last_seq+1 WHERE id=$1 RETURNING last_seq",[id])).rows[0].last_seq;
    const mid=randomUUID();
    const row=(await client.query(`INSERT INTO messaging.messages(id,conversation_id,sender_id,client_message_id,seq,sealed,has_files,reply_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[mid,id,user,clientMessageId,seq,encrypt(dek,id,mid,user,seq,payload),!!files.length,reply])).rows[0];
    if(files.length){
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,341))",[user]);
      const linked=await client.query(`UPDATE messaging.files SET state='linked',expires=NULL,message_id=$1,position=array_position($2::uuid[],id)-1
        WHERE id=ANY($2) AND conversation_id=$3 AND sender_id=$4 AND client_id=$5 AND state='ready' AND expires>now() RETURNING bytes`,[mid,files,id,user,clientMessageId]);
      if(linked.rowCount!==files.length||linked.rows.reduce((n,r)=>n+r.bytes,0)>33554432)throw new ChatError(409,"upload_incomplete");
      const quota=await client.query("SELECT sum(bytes) used FROM messaging.files WHERE sender_id=$1 AND state='linked'",[user]);
      if(Number(quota.rows[0].used)>536870912)throw new ChatError(409,"quota");
    }
    await client.query("UPDATE messaging.conversation_members SET typing_until=NULL WHERE conversation_id=$1 AND user_id=$2",[id,user]);
    await enqueueChatPush(client,mid);
    return {message:(await hydrate(client,[row],id,user,dek))[0]};
  }
  if(action==="typing"){
    fields(body,"active");
    requireInput(typeof body.active==="boolean");
    await client.query(`INSERT INTO messaging.conversation_members(conversation_id,user_id,typing_until)
      VALUES($1,$2,CASE WHEN $3::boolean THEN now()+interval '6 seconds' END)
      ON CONFLICT(conversation_id,user_id) DO UPDATE SET typing_until=excluded.typing_until`,[id,user,body.active]);
    return {ok:true};
  }
  requireInput(action==="delivered" || action==="read");
  fields(body,"throughSeq");
  const seq=body.throughSeq;
  requireInput(typeof seq==="string" && decimal.test(seq) && BigInt(seq)<=BigInt(c.last_seq));
  const result=await client.query(`INSERT INTO messaging.conversation_members AS r(conversation_id,user_id,delivered,seen)
    VALUES($1,$2,$3::bigint,$4::bigint) ON CONFLICT(conversation_id,user_id) DO UPDATE SET
    delivered=greatest(r.delivered,excluded.delivered),seen=greatest(r.seen,excluded.seen) RETURNING delivered,seen`,
    [id,user,seq,action==="read"?seq:"0"]);
  return result.rows[0];
}
