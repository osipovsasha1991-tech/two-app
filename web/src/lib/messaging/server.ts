import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { decrypt, encrypt, keyring, unwrap, validText, wrap } from "./crypto.mjs";

export class ChatError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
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

const summary = `SELECT c.*, k.wrapped,k.kek_version,
  coalesce(s.muted,false) muted,coalesce(s.hidden,false) hidden,
  coalesce(me.seen,0) seen,coalesce(peer.seen,0) peer_seen,coalesce(peer.delivered,0) peer_delivered,
  peer.typing_until > clock_timestamp() typing,
  CASE WHEN c.closed_at IS NULL THEN p.display_name END partner,
  CASE WHEN c.closed_at IS NULL AND p.avatar_key IS NOT NULL THEN p.user_id END avatar,
  CASE WHEN c.closed_at IS NULL THEN (SELECT count(*)::int FROM messaging.messages m
    WHERE m.conversation_id=c.id AND m.seq>coalesce(me.seen,0) AND m.sender_id<>$1) ELSE 0 END unread
  FROM messaging.conversations c JOIN messaging.conversation_keys k ON k.conversation_id=c.id
  LEFT JOIN messaging.conversation_settings s ON s.conversation_id=c.id AND s.user_id=$1
  LEFT JOIN messaging.conversation_members me ON me.conversation_id=c.id AND me.user_id=$1
  LEFT JOIN messaging.conversation_members peer ON peer.conversation_id=c.id AND peer.user_id<>$1
  LEFT JOIN public.profiles p ON c.closed_at IS NULL AND p.user_id=CASE WHEN c.first_user=$1 THEN c.second_user ELSE c.first_user END`;

type MessageRow={id:string; sender_id:string; seq:string; created_at:Date; sealed:Buffer; client_message_id:string};
function message(row:MessageRow, id:string, user:string, dek:Buffer) {
  return { id:row.id, seq:row.seq, mine:row.sender_id===user, createdAt:row.created_at,
    clientMessageId:row.sender_id===user ? row.client_message_id : undefined,
    text:decrypt(dek,id,row.id,row.sender_id,row.seq,row.sealed) };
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
      WHERE c.closed_at IS NULL AND m.seq>coalesce(r.seen,0)`,[user]);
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
      ON m.conversation_id=c.id AND m.seq=c.last_seq WHERE c.id=ANY($1::uuid[])`,[page.map(c=>c.id)]);
    const items=page.map(c=>{
      const row=latest.rows.find(m=>m.conversation_id===c.id);
      const dek=unlock(ring,c);
      const preview=row?message(row,c.id,user,dek):null;
      return {id:c.id,archived:!!c.closed_at,closedAt:c.closed_at,partner:c.partner,avatar:c.avatar,
        unread:c.unread,muted:c.muted,preview:preview?.text.slice(0,100),time:preview?.createdAt??c.created_at};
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
  if(!get && couple) await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))",[couple]);
  const c=(await client.query(summary+" WHERE c.id=$2",[user,id])).rows[0];
  if(!c) throw new ChatError(404,"not_found");
  const archived=!!c.closed_at;
  const info={id,archived,partner:c.partner,avatar:c.avatar,closedAt:c.closed_at,muted:c.muted,hidden:c.hidden,
    seen:c.seen,peerSeen:c.peer_seen,peerDelivered:c.peer_delivered,typing:!!c.typing,unread:c.unread,last:c.last_seq};
  const dek=unlock(ring,c);
  if(get && !sync && !action) return info;
  if(get && (action==="messages" || sync)){
    const cursor=params.get("cursor");
    const before=params.get("before");
    if(sync && (!cursor || !decimal.test(cursor) || BigInt(cursor)>BigInt(c.last_seq))) throw new ChatError(409,"resync_required");
    requireInput(!before || (!sync && decimal.test(before)));
    // Include the first unseen incoming message even when it is older than
    // the latest page. Continue forward via sync and backward via before.
    if(!sync && !before && !archived && c.unread && params.get("fromUnread")==="1"){
      const {rows}=await client.query(`SELECT * FROM messaging.messages WHERE conversation_id=$1
        AND seq >= greatest(1,(SELECT min(seq) FROM messaging.messages WHERE conversation_id=$1
          AND sender_id<>$2 AND seq>$3)-10) ORDER BY seq LIMIT 40`,[id,user,c.seen]);
      return {...info,messages:rows.map(row=>message(row,id,user,dek)),more:rows[0].seq!=="1",cursor:rows.at(-1).seq};
    }
    const result=await client.query(`SELECT * FROM messaging.messages WHERE conversation_id=$1 AND seq<=$2
      AND (${sync?"seq>$3::bigint":"$3::bigint IS NULL OR seq<$3::bigint"})
      ORDER BY seq ${sync?"ASC":"DESC"} LIMIT 41`,[id,c.last_seq,sync?cursor:before]);
    const page=result.rows.slice(0,40);
    if(!sync) page.reverse();
    return {...info,messages:page.map(row=>message(row,id,user,dek)),more:result.rows.length>40,cursor:page.at(-1)?.seq??cursor??"0"};
  }
  if(method==="PATCH" && action==="settings"){
    const field=archived?"hidden":"muted";
    fields(body,field);
    requireInput(typeof body[field]==="boolean");
    await client.query(`INSERT INTO messaging.conversation_settings(conversation_id,user_id,${field})
      VALUES($1,$2,$3) ON CONFLICT(conversation_id,user_id) DO UPDATE SET ${field}=excluded.${field}`,[id,user,body[field]]);
    return {ok:true};
  }
  if(archived) throw new ChatError(409,"archived");
  requireInput(method==="POST" && couple===c.couple_id);
  if(action==="messages"){
    fields(body,"clientMessageId","text");
    const {clientMessageId,text}=body;
    requireInput(typeof clientMessageId==="string" && uuid.test(clientMessageId) && validText(text));
    const existing=(await client.query("SELECT * FROM messaging.messages WHERE conversation_id=$1 AND sender_id=$2 AND client_message_id=$3",[id,user,clientMessageId])).rows[0];
    if(existing){
      const prior=message(existing,id,user,dek);
      if(prior.text!==text) throw new ChatError(409,"idempotency_conflict");
      return {message:prior};
    }
    const seq=(await client.query("UPDATE messaging.conversations SET last_seq=last_seq+1 WHERE id=$1 RETURNING last_seq",[id])).rows[0].last_seq;
    const mid=randomUUID();
    const row=(await client.query(`INSERT INTO messaging.messages(id,conversation_id,sender_id,client_message_id,seq,sealed)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[mid,id,user,clientMessageId,seq,encrypt(dek,id,mid,user,seq,text)])).rows[0];
    await client.query("UPDATE messaging.conversation_members SET typing_until=NULL WHERE conversation_id=$1 AND user_id=$2",[id,user]);
    return {message:message(row,id,user,dek)};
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
