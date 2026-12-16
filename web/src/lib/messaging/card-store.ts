import type { PoolClient } from "pg";
import { labels, present, reference } from "./cards.mjs";
import { ChatError } from "./files";

export type Ref={v:number;type:string;id:string;anchor?:string};

// All sources are queried in the caller's RLS transaction. Explicit shared-only
// predicates also apply to the author, who can otherwise see private objects.
const entryType=`CASE WHEN x.kind<>'collection' THEN x.kind
 WHEN x.collection_category IN ('task','recipe','media','place','link','goal') THEN x.collection_category
 ELSE 'collection' END`;
const sources=[
  {types:["task","recipe","media","place","link","goal","collection","habit","note"],from:"couple_entries",
   where:"(x.kind IN ('note','goal','habit') OR (x.kind='collection' AND coalesce(x.collection_category,'') NOT IN ('shopping','travel')))",
   type:entryType, cols:`x.title,x.details,x.body,x.url,x.completed_at,
    (SELECT count(*) FROM couple_habit_completions h WHERE h.habit_id=x.id AND h.couple_id=$1) marks,
    (SELECT p.display_name FROM couple_members m JOIN profiles p ON p.user_id=m.user_id
      WHERE m.couple_id=$1 AND m.user_id::text=x.details->>'assignee') assignee`,
   image:"p.entry_id=x.id AND x.collection_category IN ('recipe','place')"},
  {types:["shopping"],from:"couple_shopping_lists",title:"x.name",cols:`x.name title,
    (SELECT count(*) FROM couple_entries e WHERE e.couple_id=$1 AND e.shopping_list_id=x.id) total,
    (SELECT count(*) FROM couple_entries e WHERE e.couple_id=$1 AND e.shopping_list_id=x.id AND (e.completed_at IS NOT NULL OR e.details->>'purchased'='true')) bought`},
  {types:["expense"],from:"couple_finance_expenses",cols:`x.title,x.amount::text,x.currency,x.paid_on::text AS start,
    (SELECT count(*) FROM couple_finance_expense_splits s WHERE s.couple_id=$1 AND s.expense_id=x.id) shares`},
  {types:["photo"],from:"couple_photos",where:"x.visibility='shared'",title:"coalesce(x.caption,'Фотография')",
   cols:"x.caption title,coalesce(x.taken_at,x.created_at)::date::text AS start",image:"p.id=x.id"},
  {types:["album"],from:"couple_albums",where:"x.visibility='shared'",cols:"x.title,coalesce(x.starts_on,x.created_at::date)::text AS start,x.ends_on::text finish",
   image:"(p.id=x.cover_photo_id OR EXISTS (SELECT FROM couple_album_photos a WHERE a.album_id=x.id AND a.photo_id=p.id AND a.couple_id=$1))",order:"(p.id=x.cover_photo_id) DESC,"},
  {types:["trip"],from:"couple_trips",cols:"x.title,x.country,x.cities,x.starts_on::text AS start,x.ends_on::text finish,x.status",image:"p.id=x.cover_photo_id"},
  {types:["wish"],from:"wishlist_items",scope:"x.owner_user_id IN (SELECT user_id FROM couple_members WHERE couple_id=$1)",
   where:"x.visibility='partner'",cols:"x.title,x.status,x.price::text,x.currency,(x.image_key LIKE 'wishlists/'||x.owner_user_id::text||'/%') wish_image"},
  {types:["event"],from:"calendar_events",scope:"(x.couple_id=$1 OR (x.couple_id IS NULL AND x.owner_user_id IN (SELECT user_id FROM couple_members WHERE couple_id=$1)))",
   where:"x.visibility='partner'",cols:`x.title,x.starts_at AS "startsAt",x.ends_at AS "endsAt",x.category,x.location,x.time_zone AS "timeZone",x.all_day AS "allDay",x.recurrence`}
];

export async function resolveCards(client:PoolClient,chat:string,refs:Ref[]|null,category="",q=""){
  const pair=(await client.query("SELECT couple_id FROM messaging.conversations c WHERE id=$1 AND messaging.current_pair(c)",[chat])).rows[0];
  if(!pair)return refs?refs.map(()=>null):[];
  const result: Array<{id:string;type:string;created_at:Date}>=[];
  // At most one bounded fetch per source, plus one for recurrence exceptions.
  for(const s of sources){
    const group=refs?.filter(r=>s.types.includes(r.type));
    if(group?.length===0 || (category&&!s.types.includes(category)))continue;
    const type=s.type??`'${s.types[0]}'::text`;
    const {rows}=await client.query(`SELECT x.id,x.created_at,${type} AS type,${s.cols}
      ${s.image?",pic.id image,pic.thumb":""}
      FROM ${s.from} x ${s.image?`LEFT JOIN LATERAL (
        SELECT p.id,p.thumbnail_key IS NOT NULL thumb FROM couple_photos p
        WHERE p.couple_id=$1 AND p.visibility='shared' AND ${s.image}
        ORDER BY ${s.order??""}p.created_at DESC,p.id LIMIT 1) pic ON true`:""}
      WHERE ${s.scope??"x.couple_id=$1"} AND ${s.where??"true"}
        AND ($2::uuid[] IS NULL OR x.id=ANY($2::uuid[]))
        AND ($3::text='' OR ${type}=$3::text)
        AND ($4::text='' OR strpos(lower(${s.title??"x.title"}),lower($4::text))>0)
      ORDER BY x.created_at DESC,x.id LIMIT $5::integer`,
      [pair.couple_id,group?.map(r=>r.id)??null,category,q,group?.length??24]);
    if(rows.length&&s.from==="calendar_events"){
      const exceptions=await client.query("SELECT event_id,occurrence_start,override FROM calendar_event_exceptions WHERE event_id=ANY($1::uuid[])",[rows.map(r=>r.id)]);
      for(const row of rows){
        const list=exceptions.rows.filter(e=>e.event_id===row.id);
        row.exceptions=list.filter(e=>!e.override).map(e=>e.occurrence_start.toISOString());
        row.overrides=list.filter(e=>e.override).map(e=>({occurrenceStart:e.occurrence_start.toISOString(),override:e.override}));
      }
    }
    result.push(...rows);
  }
  if(refs){
    const unique=new Map<string,ReturnType<typeof present>>();
    return refs.map(ref=>{
      const key=[ref.type,ref.id,ref.anchor].join("/");
      if(!unique.has(key))unique.set(key,present(result.find(r=>r.id===ref.id&&r.type===ref.type),ref));
      return unique.get(key)??null;
    });
  }
  return result.sort((a,b)=>+b.created_at- +a.created_at).map(row=>present(row,{v:1,type:row.type,id:row.id})).filter(Boolean).slice(0,24);
}

export async function cardRequest(client:PoolClient,chat:string,body:Record<string,unknown>){
  const {refs,category="",q="",complete}=body;
  if(complete!==undefined){
    const task=reference(complete);
    if(task?.type!=="task")throw new ChatError(400,"invalid_request");
    const updated=await client.query(`UPDATE couple_entries e SET completed_at=coalesce(completed_at,now()),
      updated_at=now(),details=jsonb_set(details,'{status}','"done"')
      FROM messaging.conversations c WHERE c.id=$1 AND messaging.current_pair(c)
      AND e.couple_id=c.couple_id AND e.kind='collection' AND e.collection_category='task'
      AND e.id=$2 AND e.completed_at IS NULL`,[chat,task.id]);
    const [item]=await resolveCards(client,chat,[task]);
    if(!updated.rowCount&&!item?.done)throw new ChatError(404,"not_found");
    return {items:[item]};
  }
  if(refs!==undefined){
    if(!Array.isArray(refs)||!refs.length||refs.length>40||refs.some(r=>!reference(r)))throw new ChatError(400,"invalid_request");
    return {items:await resolveCards(client,chat,refs)};
  }
  if(typeof category!=="string"||(category&&!Object.hasOwn(labels,category))||typeof q!=="string"||q.length>100||q.includes("\0"))throw new ChatError(400,"invalid_request");
  return {items:await resolveCards(client,chat,null,category,q.trim())};
}
