import {createHash} from "node:crypto";
import type {PoolClient} from "pg";
import {uuid} from "./calendar-transaction";

export const tables:Record<string,string>={
  photos:"couple_photos",albums:"couple_albums",attachments:"trip_booking_attachments",
  events:"calendar_events", entries:"couple_entries", lists:"couple_task_lists",
  expenses:"couple_finance_expenses", settlements:"couple_finance_settlements", budgets:"couple_finance_budgets",
  trips:"couple_trips", itinerary:"trip_itinerary_items", bookings:"trip_bookings",
  packing:"trip_packing_items", tasks:"couple_entries",
};
export const digest=(s:string)=>createHash("sha256").update(s).digest("hex");

// Snapshot and version must be observed in the same transaction. Child rows
// may change independently of their parent on native or legacy clients.
export async function versions(client:PoolClient, group:string, ids:string[], lock=false) {
  if (!Object.hasOwn(tables,group) || !ids.length) return {} as Record<string,string>;
  const extra=group==="events" ? `(SELECT string_agg(x.xmin::text,',' ORDER BY x.occurrence_start)
    FROM calendar_event_exceptions x WHERE x.event_id=r.id)` :
    group==="entries" ? `(SELECT string_agg(h.id::text,',' ORDER BY h.id) FROM couple_habit_completions h
      WHERE h.habit_id=r.id AND h.user_id::text=current_setting('app.user_id',true))` :
    group==="photos" ? `(SELECT string_agg(a.xmin::text,',' ORDER BY a.album_id) FROM couple_album_photos a WHERE a.photo_id=r.id)` :
    "NULL::text";
  const result=await client.query(`SELECT r.id,r.xmin::text AS version,${extra} AS children
    FROM ${tables[group]} r WHERE r.id=ANY($1::uuid[]) ${lock?"FOR UPDATE OF r":""}`,[ids]);
  return Object.fromEntries(result.rows.map(row=>[row.id,digest(row.version+":"+row.children)])) as Record<string,string>;
}

export async function identity(client:PoolClient,user:string,write:boolean) {
  if (write) await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[user]);
  const {rows}=await client.query(`SELECT couple_id FROM couple_members WHERE user_id=$1
    AND user_id::text=current_setting('app.user_id',true)`,[user]);
  const couple=rows[0]?.couple_id ?? "";
  if (write && couple) {
    await client.query("SELECT id FROM couples WHERE id=$1 FOR UPDATE",[couple]);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))",[couple]);
  }
  const members=couple ? (await client.query(`SELECT m.user_id,m.membership_id,p.display_name
    FROM couple_members m LEFT JOIN profiles p ON p.user_id=m.user_id
    WHERE m.couple_id=$1 ORDER BY m.user_id`,[couple])).rows : [];
  const own=members.find(m=>m.user_id===user);
  if (couple && !own) return null;
  return {scope:user+":"+couple, own:own?.membership_id??null,
    membership:digest(user+":"+members.map(m=>m.membership_id).join(":")),
    members:members.map(({user_id,display_name})=>({user_id,display_name}))};
}


// File transfers use the original upload routes. Recheck the actor and
// membership inside the transaction that creates the object metadata.
export async function uploadIdentity(client:PoolClient,request:Request,user:string) {
  const who=await identity(client,user,true);
  const key=request.headers.get("X-Two-Operation");
  if(!who?.own||!key||!uuid.test(key)||who.scope!==request.headers.get("X-Two-Scope")||
      who.membership!==request.headers.get("X-Two-Membership")) return null;
  return {user,key,own:who.own,membership:who.membership};
}

type Actor=NonNullable<Awaited<ReturnType<typeof uploadIdentity>>>;
export async function uploadReceipt(client:PoolClient,actor:Actor,hash:string) {
  const saved=(await client.query(`SELECT request_hash,result_id,result_version FROM offline_receipts
    WHERE user_id=$1 AND operation_id=$2`,[actor.user,actor.key])).rows[0];
  if(!saved) return null;
  if(saved.request_hash!==hash) return {error:"Изменились параметры файла."};
  return {id:saved.result_id,version:saved.result_version,replayed:true};
}
export async function recordUpload(client:PoolClient,actor:Actor,hash:string,group:"photos"|"attachments",id:string) {
  const version=(await versions(client,group,[id]))[id];
  if(!version) throw Error("Upload metadata unavailable");
  await client.query(`INSERT INTO offline_receipts(user_id,operation_id,membership_id,request_hash,result_id,result_version)
    VALUES ($1,$2,$3,$4,$5,$6)`,[actor.user,actor.key,actor.own,hash,id,version]);
  return version;
}
