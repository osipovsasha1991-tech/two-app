import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { birthdaySources } from "./birthday-sources";
import { calendarTransaction, currentPair, uuid } from "./calendar-transaction";
import { buildAutomaticCalendarEvents, expandCalendarEvents, getCalendarFieldsAtInstant } from "./calendar-core.mjs";
import { notificationDeliveryTag } from "./notification-push-core.mjs";
import { preparePartnerPush, type ReminderReference, type ReminderSnapshot, type TransactReminder } from "./partner-event-reminder.mjs";

type Pair = NonNullable<Awaited<ReturnType<typeof currentPair>>>;
type RecordRow = Record<string,string>;
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export function isSharedCategory(category:unknown) {
  return typeof category==="string" && !/surprise|сюрприз|hidden|secret|draft|cancel/iu.test(category);
}

// Validate the original occurrence and actual displayed time, including moves
// from outside the loaded month. A moved or cancelled instance fails closed.
async function sharedEvent(client:PoolClient,pair:string,{eventId,occurrenceId}:ReminderReference) {
  const [original,actual=original,...extra] = occurrenceId.split("@");
  if (extra.length || (original===actual && occurrenceId!==actual) ||
      ![original,actual].every(s=>instant.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s)) return null;
  const from = new Date(Date.parse(actual)-1);
  const to = new Date(Date.parse(actual)+1);
  if (uuid.test(eventId)) {
    const row=(await client.query(`SELECT e.id,e.title,e.category,e.starts_at,e.ends_at,e.all_day,e.recurrence,e.time_zone,
        x.occurrence_start,x.override
      FROM calendar_events e LEFT JOIN calendar_event_exceptions x ON x.event_id=e.id AND x.occurrence_start=$3
      WHERE e.id=$1 AND e.couple_id=$2 AND e.visibility='partner' AND e.owner_user_id IS NULL`,[eventId,pair,original])).rows[0];
    if (!row || (row.occurrence_start && !row.override) || !isSharedCategory(row.category)) return null;
    const event=expandCalendarEvents([{
      id:row.id,title:row.title,category:row.category,startsAt:row.starts_at,endsAt:row.ends_at,
      timeZone:row.time_zone,allDay:row.all_day,recurrence:row.recurrence,exceptions:[],
      overrides:row.override?[{occurrenceStart:original,override:row.override}]:[]
    }],from,to).find(item=>item.occurrenceStart===actual && (item.seriesOccurrenceStart??item.occurrenceStart)===original);
    if (!event || !isSharedCategory(event.category)) return null;
    return {start:actual,title:String(event.category).toLowerCase()==="birthday"?"День рождения":String(event.title),
      allDay:Boolean(event.allDay),category:String(event.category)};
  }
  const match=/^auto-(birthday|date)-([0-9a-f-]{36})-(?:[a-z]+-\d+-)?\d{4}-\d{2}-\d{2}$/u.exec(eventId);
  if (!match || !uuid.test(match[2]) || original!==actual) return null;
  if (match[1]==="birthday") {
    const rows=(await client.query(`SELECT id,display_name,birthday,visibility,birth_day,birth_month,birth_year
      FROM (${birthdaySources()}) b WHERE id=$1 AND visibility='partner'
      UNION ALL SELECT p.user_id,p.display_name,p.birthday,'partner',NULL,NULL,NULL
      FROM profiles p JOIN couple_members cm ON cm.user_id=p.user_id
      WHERE cm.couple_id=$2 AND p.user_id=$1 AND p.birthday_visibility='partner' AND p.birthday IS NOT NULL`,[match[2],pair])).rows;
    if (rows.length!==1 || !buildAutomaticCalendarEvents({children:rows},from,to).some(e=>e.id===eventId && e.startsAt===actual)) return null;
    const name=rows[0].display_name?.trim().split(/\s+/u)[0];
    return {start:actual,title:name?"День рождения · "+name:"День рождения",allDay:true,category:"birthday"};
  }
  const dates=await client.query(`SELECT id,kind,title,event_date FROM relationship_dates WHERE id=$1 AND couple_id=$2
      AND show_in_calendar AND NOT sensitive`,[match[2],pair]);
  const event=buildAutomaticCalendarEvents({relationshipDates:dates.rows},from,to).find(e=>e.id===eventId && e.startsAt===actual);
  return event ? {start:actual,title:String(event.title),allDay:true,category:"relationship"} : null;
}

function membershipMatches(row:RecordRow,ctx:Pair) {
  return row.couple_id===ctx.pair && ctx.members.length===2 &&
    ctx.members.some(m=>m.user_id===row.sender_id && m.membership_id===row.sender_join) &&
    ctx.members.some(m=>m.user_id===row.recipient_id && m.membership_id===row.recipient_join);
}

async function audience(client:PoolClient,ctx:Pair,senderId:string,ref:ReminderReference) {
  const recipient = ctx.members.find(m=>m.user_id!==senderId);
  if (!recipient || ctx.members.length!==2) return null;
  const event=await sharedEvent(client,ctx.pair,ref);
  if (!event) return null;
  // Only a verified member of this pair can become the recipient. Scope the
  // next reads to that user, including their private notification preferences.
  await client.query("SELECT set_config('app.user_id',$1,true),set_config('app.is_owner','0',true)",[recipient.user_id]);
  const visible=await sharedEvent(client,ctx.pair,ref);
  if (!visible || visible.title!==event.title || visible.category!==event.category) return null;
  const settings=(await client.query(`SELECT events_enabled,birthdays_enabled,anniversaries_enabled,travel_enabled,
    partner_reminder_details,time_zone,quiet_hours_start,quiet_hours_end FROM user_notification_settings WHERE user_id=$1`,
    [recipient.user_id])).rows[0];
  const category=event.category.toLowerCase();
  const birthday=category==="birthday";
  const enabled=birthday ? settings?.birthdays_enabled : ["relationship","anniversary"].includes(category)
    ? settings?.anniversaries_enabled : ["trip","travel","holiday"].includes(category) ? settings?.travel_enabled : settings?.events_enabled;
  const devices=(await client.query(`SELECT s.id,s.session_id,s.encrypted_subscription,s.encryption_iv,s.encryption_tag
    FROM user_push_subscriptions s JOIN sessions a ON a.id=s.session_id AND a.user_id=s.user_id AND a.expires_at>clock_timestamp()
    WHERE s.user_id=$1 AND NOT EXISTS(SELECT FROM user_push_subscriptions other
      WHERE other.endpoint_hash=s.endpoint_hash AND other.user_id<>s.user_id)`,[recipient.user_id])).rows;
  const local=event.allDay ? {date:event.start.slice(0,10),time:null} : getCalendarFieldsAtInstant(event.start,settings?.time_zone);
  const snapshot:ReminderSnapshot={
    coupleId:ctx.pair,
    members:ctx.members.map(m=>({userId:m.user_id,membershipId:m.membership_id,pushEnabled:enabled!==false,
      deviceIds:m===recipient?devices.map(d=>d.id):[],showDetails:settings?.partner_reminder_details===true})),
    event:{id:ref.eventId,coupleId:ctx.pair,occurrenceId:ref.occurrenceId,kind:birthday?"birthday":"event",title:event.title,
      saved:true,visibility:"shared",visibleToBoth:true,surprise:false,...local}
  };
  return {devices,settings,snapshot};
}

export const transactReminder:TransactReminder = async (input,work) => calendarTransaction(async client=>{
  if (!uuid.test(input.requestId)) return {status:"invalid"};
  const {senderId,requestId,eventId,occurrenceId}=input;
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,346))",[senderId+":"+requestId]);
  // Pair-wide lock also serializes first inserts, both directions and membership transitions.
  const ctx=await currentPair(client,senderId,true);
  await client.query("SELECT set_config('app.notification_worker','1',true)");
  const receipt=(await client.query("SELECT * FROM partner_reminder_requests WHERE sender_id=$1 AND request_id=$2",[senderId,requestId])).rows[0];
  if (receipt && (!ctx || !membershipMatches(receipt,ctx) || receipt.event_id!==eventId || receipt.occurrence_id!==occurrenceId)) return {status:"conflict"};
  if (!ctx || ctx.members.length!==2) return {status:"unavailable"};
  const target=await audience(client,ctx,senderId,input);
  const recipient=ctx.members.find(m=>m.user_id!==senderId)!;
  const clock=(await client.query(`SELECT clock_timestamp() AS current_time_db,max(queued_at) AS prior FROM partner_reminder_requests
    WHERE couple_id=$1 AND event_id=$2 AND occurrence_id=$3 AND sender_id=$4 AND recipient_id=$5`,
    [ctx.pair,eventId,occurrenceId,senderId,recipient.user_id])).rows[0];
  return work({
    snapshot:target?.snapshot??null,requestSeen:Boolean(receipt),nowMs:clock.current_time_db.getTime(),
    lastQueuedMs:clock.prior?.getTime()??null,
    async enqueue(job) {
      const id=randomUUID();
      const key="partner:"+id;
      await client.query(`INSERT INTO partner_reminder_requests(id,request_id,couple_id,sender_id,recipient_id,sender_join,recipient_join,
        event_id,occurrence_id,tag,queued_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id,requestId,ctx.pair,senderId,job.recipientId,job.senderMembershipId,job.recipientMembershipId,
          eventId,occurrenceId,notificationDeliveryTag(key),clock.current_time_db]);
      const outbox=await client.query(`INSERT INTO notification_delivery_outbox(user_id,kind,delivery_key,scheduled_at,partner_request_id)
        VALUES($1,'partner_reminder',$2,$3,$4) RETURNING id`,[job.recipientId,key,clock.current_time_db,id]);
      for (const device of target!.devices) {
        await client.query("INSERT INTO partner_reminder_devices(task_id,subscription_id,session_id) VALUES($1,$2,$3)",
          [outbox.rows[0].id,device.id,device.session_id]);
      }
    }
  });
});

export async function resolvePartnerTag(userId:string,tag:string) {
  return calendarTransaction(async client=>{
    const row=(await client.query(`SELECT * FROM partner_reminder_requests WHERE recipient_id=$1 AND tag=$2
      AND NOT cancelled AND queued_at>now()-interval '30 days'`,[userId,tag])).rows[0];
    if (!row) return null;
    const ctx=await currentPair(client,userId);
    if (!ctx || !membershipMatches(row,ctx)) return null;
    const event=await sharedEvent(client,ctx.pair,{eventId:row.event_id,occurrenceId:row.occurrence_id});
    return event ? {tab:"calendar",event:row.event_id,eventDate:event.start,instance:row.occurrence_id.split("@")[0]} : null;
  });
}

// Worker has already applied the recipient's current user and pair GUCs.
export async function partnerTarget(client:PoolClient,deviceId:string,lease:string,userId:string) {
  const row=(await client.query(`SELECT r.*,d.subscription_id,d.session_id FROM partner_reminder_devices d
    JOIN notification_delivery_outbox o ON o.id=d.task_id
    JOIN partner_reminder_requests r ON r.id=o.partner_request_id
    WHERE d.id=$1 AND d.lease_token=$2 AND d.lease_until>now() AND r.recipient_id=$3 AND o.user_id=$3
      AND NOT r.cancelled AND r.queued_at>now()-interval '24 hours'`,[deviceId,lease,userId])).rows[0];
  if (!row) return null;
  const ctx=await currentPair(client,userId);
  if (!ctx || !membershipMatches(row,ctx)) return null;
  const job={eventId:row.event_id,occurrenceId:row.occurrence_id,coupleId:ctx.pair,
    senderId:row.sender_id,senderMembershipId:row.sender_join,recipientId:userId,recipientMembershipId:row.recipient_join};
  await client.query("SELECT set_config('app.user_id',$1,true),set_config('app.is_owner','0',true)",[job.senderId]);
  const target=await audience(client,ctx,job.senderId,job);
  const device=target?.devices.find(d=>d.id===row.subscription_id && d.session_id===row.session_id);
  if (!target || !device) return null;
  const push=preparePartnerPush(job,target.snapshot,()=>"/space?tab=calendar&reminder="+row.tag);
  if (!push?.deviceIds.includes(device.id)) return null;
  return {device,settings:target.settings,payload:JSON.stringify({type:"partner_reminder",tag:row.tag,...push.payload})};
}
