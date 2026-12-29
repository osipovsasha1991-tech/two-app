import { NextResponse } from "next/server";
import { calendarTransaction, currentPair } from "@/lib/calendar-transaction";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { budgetError, calendarSeries, keepPayments, markPayment, distance, reverseMembers, type BudgetPlan } from "@/lib/budget.mjs";

type Row = {id:string; couple_id:string|null; revision:string; plan:BudgetPlan};
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const conflict=()=>reply({error:"Данные изменились. Откройте план заново."},409);

async function schedule(request:Request) {
  const write=request.method!=="GET";
  if(write&&!isSameOriginRequest(request))return reply({error:"Запрос отклонён."},403);
  try {
    const user=await getCurrentUser();
    if(!user)return reply({error:"Сначала войдите в аккаунт."},401);
    if(write&&!await consumeRateLimit("finance-schedule:"+user.id,60,3600))return jsonTooManyRequests();
    const body=write?await readBoundedJson(request,96*1024):null;
    if(write&&(!body||body.viewer!==user.id||(body.scope!=="personal"&&body.scope!=="couple")))return conflict();
    return await calendarTransaction(async client=>{
      const pair=await currentPair(client,user.id,write);
      const members=pair?.members.slice().sort((a,b)=>a.membership_id<b.membership_id?-1:1)??[];
      const partner=members.length===2?members.find(m=>m.user_id!==user.id):undefined;
      const association=partner?members.map(m=>m.membership_id).join(":"):null;
      const shared=body?.scope==="couple";
      if(shared&&(!association||body?.association!==association))return conflict();
      const reverse=!!partner&&members[1].user_id===user.id;
      const read=async()=> (await client.query<Row>(`SELECT id,couple_id,revision,plan FROM finance_schedules
        WHERE owner_user_id=$1 OR (couple_id=$2 AND first_member=$3 AND second_member=$4)`,
        [user.id,pair?.pair??null,members[0]?.membership_id??null,members[1]?.membership_id??null])).rows;
      if(write&&body){
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,421))",[shared?pair!.pair:user.id]);
        const original=(await read()).find(r=>Boolean(r.couple_id)===shared);
        if((original?.revision??null)!==(body.revision??null))return conflict();
        if(request.method==="DELETE"){
          if(!original)return conflict();
          await client.query("DELETE FROM finance_schedules WHERE id=$1",[original.id]);
        }else{
          const marking=request.method==="PATCH";
          if(marking&&!original)return conflict();
          const input=marking?markPayment(original!.plan,body):body.plan as BudgetPlan;
          if(!input)return reply({error:"Проверьте платёж и месяц."},400);
          if(input&&typeof input==="object"&&!Object.hasOwn(input,"goal"))input.goal=null;
          const error=budgetError(input,shared);
          if(error)return reply({error},400);
          const ahead=distance(new Date().toISOString().slice(0,7),input.start);
          if(original?input.start!==original.plan.start:ahead<0||ahead>2)return conflict();
          const plan=marking?input:keepPayments(shared&&reverse?reverseMembers(input):input,original?.plan);
          if(!plan)return conflict();
          const saved=original
            ? await client.query("UPDATE finance_schedules SET plan=$2,revision=gen_random_uuid() WHERE id=$1 RETURNING id",[original.id,plan])
            : await client.query(`INSERT INTO finance_schedules(owner_user_id,couple_id,first_member,second_member,plan)
                VALUES ($1,$2,$3,$4,$5) RETURNING id`,[shared?null:user.id,shared?pair!.pair:null,
                shared?members[0].membership_id:null,shared?members[1].membership_id:null,plan]);
          const id=saved.rows[0].id;
          const names=shared?members.map((m,i)=>m.display_name?.trim()||"Участник "+(i+1)):[];
          const reminders=plan.lead<0?[]:[plan.lead*1440];
          const rows=calendarSeries(plan,names).map(s=>({
            paid:s.paid,title:s.title,starts:s.date+"T00:00:00Z",recurrence:{frequency:"monthly",interval:1,until:s.until,
              financeId:id,financeKind:s.kind,budgetSlot:s.slot}
          }));
          // Keep identical series (and their calendar/Apple IDs) across unrelated edits.
          const source=`jsonb_to_recordset($2::jsonb) AS s(title text,starts timestamptz,recurrence jsonb)`;
          const same=`e.schedule_id=$1 AND e.title=s.title AND e.starts_at=s.starts
                      AND e.recurrence=s.recurrence AND e.reminders=$3::jsonb`;
          const args=[id,JSON.stringify(rows),JSON.stringify(reminders)];
          await client.query(`DELETE FROM calendar_events e WHERE e.schedule_id=$1 AND NOT EXISTS
            (SELECT FROM ${source} WHERE ${same})`,args);
          await client.query(`INSERT INTO calendar_events
             (schedule_id,owner_user_id,couple_id,title,description,category,starts_at,all_day,recurrence,reminders,time_zone,visibility,created_by)
             SELECT $1,$4,$5,s.title,'Изменить график можно в разделе «Дела → Финансы».','other',s.starts,true,
                    s.recurrence,$3::jsonb,'UTC',$6,$7
             FROM ${source} WHERE NOT EXISTS (SELECT FROM calendar_events e WHERE ${same})`,
             [...args,shared?null:user.id,shared?pair!.pair:null,shared?"partner":"private",user.id]);
          // Financial series are read-only in the calendar. Reconcile only the
          // skipped occurrences on this schedule, retaining all other event IDs.
          const skipped=rows.flatMap(row=>row.paid.map(date=>({
            title:row.title,starts:row.starts,recurrence:row.recurrence,occurs:date+"T00:00:00Z"
          })));
          await client.query(`WITH desired AS (
              SELECT e.id,x.occurs FROM calendar_events e JOIN
                jsonb_to_recordset($2::jsonb) AS x(title text,starts timestamptz,recurrence jsonb,occurs timestamptz)
                ON e.starts_at=x.starts AND e.title=x.title AND e.recurrence=x.recurrence
              WHERE e.schedule_id=$1
            ), removed AS (
              DELETE FROM calendar_event_exceptions ex USING calendar_events e
              WHERE e.id=ex.event_id AND e.schedule_id=$1 AND ex.override IS NULL
                AND NOT EXISTS (SELECT 1 FROM desired d WHERE d.id=ex.event_id AND d.occurs=ex.occurrence_start)
            )
            INSERT INTO calendar_event_exceptions (event_id,occurrence_start,created_by)
            SELECT id,occurs,$3 FROM desired
            ON CONFLICT (event_id,occurrence_start) DO NOTHING`,[id,JSON.stringify(skipped),user.id]);
        }
      }
      const result=await read();
      const item=(joint:boolean)=>{
        const row=result.find(r=>Boolean(r.couple_id)===joint);
        return row?{revision:row.revision,plan:joint&&reverse?reverseMembers(row.plan):row.plan}:null;
      };
      return reply({viewer:user.id,association,partner:partner?.display_name?.trim()||null,personal:item(false),couple:item(true)});
    });
  }catch{
    return reply({error:"Не удалось обновить финансовый план. Попробуйте ещё раз."},500);
  }
}
export {schedule as GET,schedule as PUT,schedule as PATCH,schedule as DELETE};
