import { createHash, randomUUID } from "node:crypto";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import { readBoundedJson } from "@/lib/request-input.mjs";
import { calendarTransaction, currentPair, uuid } from "@/lib/calendar-transaction";
import { dateInTimeZone, normalizeTimeZone } from "@/lib/notification-time-core.mjs";
import { normalizeBirthday, type BirthdayInput } from "@/lib/close-birthdays.mjs";

function reply(data: object, status = 200) {
  return Response.json(data,{status,headers:{"Cache-Control":"private, no-store", Vary:"Cookie"}});
}
const missing = () => reply({error:"День рождения недоступен."},404);
const invalid = () => reply({error:"Проверьте данные дня рождения."},400);
const failed = () => reply({error:"Не удалось обновить дни рождения."},503);

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return missing();
    return await calendarTransaction(async client=>{
      const ctx = await currentPair(client,user.id);
      if (!ctx) return missing();
      const result = await client.query(`SELECT id,coalesce(display_name,'') AS name,'child' AS relation,
        NULL::text AS "customLabel",relative_membership_id AS "relativeOfId",
        extract(day from birthday)::int AS day,extract(month from birthday)::int AS month,extract(year from birthday)::int AS year,
        visibility,show_in_calendar AS "showInCalendar",reminders_enabled AS "remindersEnabled",reminder_days AS "reminderDays",
        true AS "canEdit",coalesce(created_by=$2,false) AS "isMine"
        FROM couple_children WHERE couple_id=$1
        UNION ALL SELECT id,display_name,relation,custom_label,relative_membership_id,birth_day,birth_month,birth_year,
        visibility,show_in_calendar,reminders_enabled,reminder_days,created_by=$2,created_by=$2
        FROM close_birthdays WHERE couple_id=$1 ORDER BY id`,[ctx.pair,user.id]);
      return reply({people:result.rows, viewer:ctx.self.membership_id, members:ctx.members.map(m=>({
        id:m.membership_id, name:m.display_name || (m.user_id===user.id?"Я":"Партнёр")
      }))});
    });
  } catch { return failed(); }
}

async function change(request:Request) {
  if (!isSameOriginRequest(request)) return reply({error:"Запрос отклонён."},403);
  try {
    const user = await getCurrentUser();
    if (!user) return missing();
    if (!await consumeRateLimit("birthdays:"+user.id,120,3600)) return jsonTooManyRequests();
    const raw = await readBoundedJson(request,4096);
    if (!raw || typeof raw!=="object" || Array.isArray(raw)) return invalid();
    if(typeof raw.relation!=="string" || (request.method!=="DELETE" &&
      (typeof raw.name!=="string" || !("month" in raw) || !("day" in raw)))) return invalid();
    const input = raw as typeof raw & BirthdayInput & {requestId:string;visibility:string;showInCalendar:boolean;remindersEnabled:boolean};
    const days = raw.reminderDays;
    if (days != null && (typeof days !== "number" || !Number.isInteger(days) || days < 0 || days > 30)) return invalid();
    const create = request.method==="POST";
    const child = input.relation==="child";
    const id = create ? randomUUID() : input.id;
    if (typeof id!=="string" || !uuid.test(id)) return invalid();
    return await calendarTransaction(async client=>{
      const ctx = await currentPair(client,user.id,true);
      if (!ctx) return missing();
      const table = child ? "couple_children" : "close_birthdays";
      if (request.method==="DELETE") {
        const deleted = await client.query(`DELETE FROM ${table} WHERE id=$1 AND couple_id=$2`,[id,ctx.pair]);
        return deleted.rowCount ? reply({ok:true}) : missing();
      }
      const today = dateInTimeZone(new Date(),normalizeTimeZone(request.headers.get("x-two-time-zone"))) as string;
      const person = normalizeBirthday({...input,id},today);
      if ((child && !person.year) || !["private","partner"].includes(input.visibility) ||
        typeof input.showInCalendar!=="boolean" || typeof input.remindersEnabled!=="boolean") return invalid();
      if (!create) {
        const prior = (await client.query(`SELECT relative_membership_id,created_by FROM ${table}
          WHERE id=$1 AND couple_id=$2 FOR UPDATE`,[id,ctx.pair])).rows[0];
        if (!prior || (input.visibility==="private" && prior.created_by!==user.id)) return missing();
        if (person.relativeOfId && prior.relative_membership_id!==person.relativeOfId &&
          !ctx.members.some(m=>m.membership_id===person.relativeOfId)) return invalid();
      } else {
        if (typeof input.requestId!=="string" || !uuid.test(input.requestId) ||
          (person.relativeOfId && !ctx.members.some(m=>m.membership_id===person.relativeOfId))) return invalid();
        const hash = createHash("sha256").update(JSON.stringify([ctx.self.membership_id,{...person,id:null},
          input.visibility,input.showInCalendar,input.remindersEnabled,...(days == null ? [] : [days])])).digest("hex");
        const inserted = await client.query(`INSERT INTO birthday_operations(user_id,operation_id,person_id,fingerprint)
          VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[user.id,input.requestId,id,hash]);
        if (!inserted.rowCount) {
          const receipt = (await client.query("SELECT person_id,fingerprint FROM birthday_operations WHERE user_id=$1 AND operation_id=$2",[user.id,input.requestId])).rows[0];
          return receipt?.fingerprint===hash ? reply({id:receipt.person_id}) : reply({error:"Повторите сохранение."},409);
        }
      }
      const args = [id,ctx.pair,person.name,person.relativeOfId,input.visibility,input.showInCalendar,input.remindersEnabled];
      const columns = "id,couple_id,display_name,relative_membership_id,visibility,show_in_calendar,reminders_enabled";
      const fields = "display_name=$3,relative_membership_id=$4,visibility=$5,show_in_calendar=$6,reminders_enabled=$7,updated_at=now()";
      const result = child ? await client.query(create
        ? `INSERT INTO couple_children(${columns},birthday,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,make_date($8,$9,$10),$11)`
        : `UPDATE couple_children SET ${fields},birthday=make_date($8,$9,$10) WHERE id=$1 AND couple_id=$2`,
        [...args,person.year,person.month,person.day,...(create?[user.id]:[])])
        : await client.query(create
          ? `INSERT INTO close_birthdays(${columns},birth_year,birth_month,birth_day,relation,custom_label,created_by)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`
          : `UPDATE close_birthdays SET ${fields},birth_year=$8,birth_month=$9,birth_day=$10,relation=$11,custom_label=$12
            WHERE id=$1 AND couple_id=$2`,
          [...args,person.year,person.month,person.day,person.relation,person.customLabel,...(create?[user.id]:[])]);
      if (result.rowCount!==1) throw Error("birthday write");
      if (days !== undefined) {
        await client.query(`UPDATE ${table} SET reminder_days=$2 WHERE id=$1`,[id,days]);
      }
      return reply({id},create?201:200);
    });
  } catch(error) { return error instanceof RangeError ? invalid() : failed(); }
}

export {change as POST,change as PATCH,change as DELETE};
