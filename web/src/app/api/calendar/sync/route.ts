import { NextResponse } from "next/server";
import { calendarTransaction, currentPair, uuid } from "@/lib/calendar-transaction";
import { incoming, matchCalendarImports, selectedGroups } from "@/lib/apple-calendar.mjs";
import { digest, makeFeed } from "@/lib/calendar-feed";
import { isSharedCategory } from "@/lib/calendar-reminder";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";

const reply=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
const bad=(error="Проверьте даты и названия событий.",status=400)=>reply({error},status);
const conflict=()=>bad("Событие уже изменилось или недоступно. Обновите календарь.",409);
const revision="(extract(epoch from updated_at)*1000000)::bigint::text";
function sourceId(scope:string,uid:string) {
  // Stable UUIDv8, scoped to the destination. No raw Apple identifiers in the database.
  const h=digest(JSON.stringify(["TWO.ical.v1",scope,uid]));
  return [h.slice(0,8),h.slice(8,12),"8"+h.slice(13,16),"a"+h.slice(17,20),h.slice(20,32)].join("-");
}

export async function POST(request:Request) {
  if (!isSameOriginRequest(request)) return bad("Запрос отклонён.",403);
  try {
    const user=await getCurrentUser();
    if (!user) return bad("Сначала войдите в аккаунт.",401);
    if (!await consumeRateLimit("calendar-sync:"+user.id,180,3600)) return jsonTooManyRequests();
    const body=await readBoundedJson(request,512*1024);
    if (!body || body.userId!==user.id) return bad("Проверьте аккаунт.",403);
    return await calendarTransaction(async client=>{
      const pair=await currentPair(client,user.id,true);
      if ((pair?.pair??"")!==(body.pairId??"")) return bad("Обновите данные пары.",409);
      if (body.participants && JSON.stringify(body.participants)!==JSON.stringify(pair?.members.map(m=>m.user_id).sort()??[]))
        return bad("Состав пары изменился. Обновите календарь.",409);
      if (body.action==="subscribe") {
        const groups=selectedGroups(body.groups);
        if (!pair || !groups) return bad("Выберите общие события.");
        const link=await makeFeed(client,pair,groups);
        return link ? reply(link) : bad("Подписка недоступна. Можно скачать файл .ics.",503);
      }
      if (body.action==="import") {
        const shared=body.mode!=="private";
        if (shared && !pair) return bad("Сначала создайте пару.",403);
        if (!Array.isArray(body.items) || !body.items.length || body.items.length>200) return bad("Выберите от 1 до 200 событий.");
        const scope=shared ? "pair:"+pair!.pair : "user:"+user.id;
        const incomingRows=[];
        for (const item of body.items) {
          const event=incoming(item,body.mode);
          if (!event) return bad();
          incomingRows.push({id:sourceId(scope,item.uid),title:event.title,starts:event.startsAt,ends:event.endsAt,
            day:event.allDay,place:event.location,zone:event.timeZone});
        }
        let rows=incomingRows;
        if (body.mode==="couple") {
          // currentPair(..., true) serializes simultaneous imports by both phones.
          // Do not link an editable Apple original to generated or protected records.
          const candidates=await client.query(`SELECT id,title,starts_at AS starts,ends_at AS ends,
              all_day AS day,location AS place,category,
              (trip_id IS NULL AND recurrence->>'frequency'='none' AND NOT (recurrence ? 'financeId')
                AND NOT EXISTS (SELECT 1 FROM couple_photo_calendar_links WHERE calendar_event_id=e.id)
                AND NOT EXISTS (SELECT 1 FROM couple_entries WHERE calendar_event_id=e.id)) AS matchable
            FROM calendar_events e WHERE couple_id=$1 AND owner_user_id IS NULL AND visibility='partner'
            AND (id=ANY($2::uuid[]) OR starts_at=ANY($3::timestamptz[])) FOR UPDATE`,
            [pair!.pair,rows.map(r=>r.id),rows.map(r=>r.starts)]);
          rows=matchCalendarImports(rows,candidates.rows.map(row=>({...row,matchable:row.matchable &&
            isSharedCategory(row.category) && row.title.trim().toLowerCase()!=="занято"})));
        }
        const inserted=await client.query(`INSERT INTO calendar_events
          (id,owner_user_id,couple_id,title,starts_at,ends_at,all_day,location,time_zone,visibility,created_by)
          SELECT id,$2::uuid,$3::uuid,title,starts,ends,day,place,zone,$4,$5::uuid FROM
          jsonb_to_recordset($1::jsonb) AS x(id uuid,title text,starts timestamptz,ends timestamptz,day boolean,place text,zone text)
          ON CONFLICT(id) DO NOTHING RETURNING id`,
          [JSON.stringify(rows),shared?null:user.id,shared?pair!.pair:null,shared?"partner":"private",user.id]);
        const saved=await client.query(`SELECT id,${revision} AS version FROM calendar_events
          WHERE id=ANY($1::uuid[]) AND (couple_id=$2 OR owner_user_id=$3)`,
          [rows.map(r=>r.id),shared?pair!.pair:null,shared?null:user.id]);
        const versions=new Map(saved.rows.map(r=>[r.id,r.version]));
        return reply({added:inserted.rowCount,links:rows.map(r=>({id:r.id,version:versions.get(r.id)}))});
      }

      // Never edit a trip, generated series, or a linked record via a device mirror.
      if (!["edit","remove"].includes(String(body.action)) || typeof body.id!=="string" ||
          !uuid.test(body.id) || typeof body.version!=="string") return bad();
      const prior=(await client.query(`SELECT category,couple_id,${revision} AS version FROM calendar_events e
        WHERE id=$1 AND ((couple_id=$2 AND visibility='partner' AND owner_user_id IS NULL)
            OR (owner_user_id=$3 AND couple_id IS NULL AND visibility='private'))
          AND trip_id IS NULL AND recurrence->>'frequency'='none' AND NOT (recurrence ? 'financeId')
          AND NOT EXISTS (SELECT 1 FROM couple_photo_calendar_links WHERE calendar_event_id=e.id)
          AND NOT EXISTS (SELECT 1 FROM couple_entries WHERE calendar_event_id=e.id)
        FOR UPDATE`,[body.id,pair?.pair??null,user.id])).rows[0];
      if (!prior || Boolean(prior.couple_id)!==(body.mode!=="private") || prior.version!==body.version || !isSharedCategory(prior.category)) return conflict();
      if (body.action==="remove") {
        await client.query("DELETE FROM calendar_events WHERE id=$1",[body.id]);
        return reply({removed:true});
      }
      const event=incoming(body.item,body.mode);
      if (!event) return bad();
      const updated=await client.query(`UPDATE calendar_events SET title=$2,starts_at=$3,ends_at=$4,
        all_day=$5,location=$6,time_zone=$7,updated_at=clock_timestamp() WHERE id=$1 RETURNING ${revision} AS version`,
        [body.id,event.title,event.startsAt,event.endsAt,event.allDay,event.location,event.timeZone]);
      return reply({version:updated.rows[0].version});
    });
  } catch {
    return bad("Не удалось обновить календарь. Попробуйте ещё раз.",500);
  }
}
