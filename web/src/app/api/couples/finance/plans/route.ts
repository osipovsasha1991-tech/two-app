import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { calendarTransaction, currentPair, uuid } from "@/lib/calendar-transaction";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { preparePlan, type Plan } from "@/lib/finance-plan";

const reply = (data:unknown,status=200) => NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
const fail = (error:string,status:number) => reply({error},status);

async function plans(request:Request) {
  const write = request.method !== "GET";
  if (write && !isSameOriginRequest(request)) return fail("Запрос отклонён.",403);
  try {
    const user = await getCurrentUser();
    if (!user) return fail("Сначала войдите в аккаунт.",401);
    if (write && !await consumeRateLimit("finance-plans:"+user.id,60,3600)) return jsonTooManyRequests();
    const body = write ? await readBoundedJson(request,16*1024) : null;
    return await calendarTransaction(async client=>{
      const pair = await currentPair(client,user.id,write);
      if (!pair) return fail("Сначала создайте общее пространство.",403);
      if (write) {
        const remove = request.method==="DELETE";
        const prepared = remove ? null : preparePlan(body as unknown as Plan);
        if (prepared && !prepared.plan) return fail(prepared.error,400);
        if (request.method!=="POST") {
          if (typeof body?.id!=="string" || !uuid.test(body.id)) return fail("Проверьте запись.",400);
          // Each revision has its own ID so stale edits cannot overwrite a partner's changes.
          const prior = await client.query(`DELETE FROM calendar_events
            WHERE couple_id=$1 AND schedule_id IS NULL AND recurrence->>'financeId'=$2`,[pair.pair,body.id]);
          if (!prior.rowCount) return fail("Запись изменилась. Откройте финансы заново.",409);
        }
        if (prepared?.plan) {
          const financeId = randomUUID();
          for (const [index,event] of prepared.events.entries()) {
            const recurrence = {frequency:"monthly",interval:1,until:prepared.plan.until||null,
              financeId,financeKind:prepared.plan.kind,financePlan:index===0 ? prepared.plan : undefined};
            await client.query(`INSERT INTO calendar_events
              (couple_id,title,description,category,starts_at,all_day,recurrence,reminders,time_zone,visibility,created_by)
              VALUES ($1,$2,'Изменить график можно в разделе «Дела → Финансы».','other',$3::timestamptz,true,$4::jsonb,'[]','UTC','partner',$5)`,
              [pair.pair,event.title,event.date+"T00:00:00Z",JSON.stringify(recurrence),user.id]);
          }
        }
      }
      const result = await client.query(`SELECT recurrence->>'financeId' AS id, recurrence->'financePlan' AS plan
        FROM calendar_events WHERE couple_id=$1 AND recurrence ? 'financePlan' ORDER BY created_at DESC`,[pair.pair]);
      return reply({plans:result.rows.map(row=>({...row.plan,id:row.id}))});
    });
  } catch {
    return fail("Не удалось обработать графики платежей. Попробуйте ещё раз.",500);
  }
}

export {plans as GET, plans as POST, plans as PATCH, plans as DELETE};
