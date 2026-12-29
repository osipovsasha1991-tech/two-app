import { chatHint, messengerPushEnabled } from "@/lib/messaging/push";
import { sendNotification } from "web-push";
import type { PoolClient } from "pg";
import { db } from "@/lib/db";
import { partnerTarget } from "@/lib/calendar-reminder";
import { birthdaySources } from "@/lib/birthday-sources";
import { buildVehicleEvents, vehicleSelect } from "@/lib/vehicle-core.mjs";
import { addCalendarDays, buildAutomaticCalendarEvents } from "@/lib/calendar-core.mjs";
import { uuid } from "@/lib/calendar-transaction";
import { loadNotificationSourceData, persistNotificationCandidates, persistNotificationDeliveryCandidates } from "@/lib/notification-data";
import { buildNotificationCandidates } from "@/lib/notification-core.mjs";
import {
  buildNotificationDeliveryCandidates,
  notificationDeliveryTag, buildMessagePushPayload, providerAuth, pushFailure,
  decryptPushSubscription,
  isValidVapidConfig,
  parseNotificationSubscriptionSecret,
  processNotificationDeliveries,
  isAllowedPushEndpoint,
  type PushSubscriptionRecord,
} from "@/lib/notification-push-core.mjs";
import { deferDuringQuietHours, isValidTimeZone } from "@/lib/notification-time-core.mjs";
import { assertLocalIntegrationAppConfig } from "@/lib/local-integration-config-core.mjs";

const MAX_USERS_PER_RUN = 25;
const MAX_DELIVERIES_PER_RUN = 10;

type QueryClient = Pick<PoolClient, "query">;
type ClaimedUser = { userId: string; leaseToken: string; failures: number };
type ClaimedDelivery = {
  id: string;
  userId: string;
  subscriptionId: string;
  leaseToken: string;
  attempts: number;
  kind: "event" | "birthday" | "anniversary" | "trip" | "task" | "message" | "push_test";
  deliveryKey: string;
  subscription: PushSubscriptionRecord | null;
};

function pushConfigReady() {
  return Boolean(parseNotificationSubscriptionSecret(process.env.NOTIFICATION_SUBSCRIPTION_SECRET))
    && isValidVapidConfig(process.env)
    && typeof process.env.NOTIFICATION_WORKER_SECRET === "string"
    && Buffer.byteLength(process.env.NOTIFICATION_WORKER_SECRET, "utf8") >= 32;
}

async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  let inTransaction = false;
  let destroy = false;
  try {
    await client.query("BEGIN");
    inTransaction = true;
    await client.query("SELECT set_config('app.notification_worker', '1', true), set_config('app.vehicle_worker', '1', true)");
    const result = await work(client);
    await client.query("COMMIT");
    inTransaction = false;
    return result;
  } catch (error) {
    if (inTransaction) {
      try { await client.query("ROLLBACK"); inTransaction = false; }
      catch { destroy = true; }
    }
    throw error;
  } finally {
    client.release(destroy || inTransaction);
  }
}

async function setUserScope(client: QueryClient, userId: string) {
  await client.query("SELECT set_config('app.user_id', $1::text, true)", [userId]);
  await client.query("SELECT set_config('app.couple_id', '', true)");
  await client.query("SELECT set_config('app.is_owner', '0', true)");
  const membership = await client.query("SELECT couple_id, role FROM couple_members WHERE user_id=$1::uuid LIMIT 1", [userId]);
  if (membership.rows[0]) {
    await client.query("SELECT set_config('app.couple_id', $1::text, true)", [String(membership.rows[0].couple_id)]);
    await client.query("SELECT set_config('app.is_owner', $1::text, true)", [membership.rows[0].role === "owner" ? "1" : "0"]);
  }
}

async function claimUsers(limit: number): Promise<ClaimedUser[]> {
  return transaction(async (client) => {
    const result = await client.query(`WITH due AS (
        SELECT user_id FROM notification_user_queue
        WHERE next_run_at <= NOW() AND (lease_until IS NULL OR lease_until < NOW())
        ORDER BY next_run_at, user_id
        FOR UPDATE SKIP LOCKED
        LIMIT $1::integer
      )
      UPDATE notification_user_queue q
      SET lease_until=NOW() + INTERVAL '10 minutes', lease_token=gen_random_uuid(), updated_at=NOW()
      FROM due WHERE q.user_id=due.user_id
      RETURNING q.user_id::text, q.lease_token::text, q.failures`, [limit]);
    return result.rows.map((row) => ({ userId: row.user_id, leaseToken: row.lease_token, failures: Number(row.failures) }));
  });
}

function mapSettings(row: Record<string, unknown> | undefined) {
  const zone = typeof row?.time_zone === "string" && isValidTimeZone(row.time_zone) ? row.time_zone : "UTC";
  return {
    eventsEnabled: row?.events_enabled !== false,
    birthdaysEnabled: row?.birthdays_enabled !== false,
    anniversariesEnabled: row?.anniversaries_enabled !== false,
    travelEnabled: row?.travel_enabled !== false,
    tasksEnabled: row?.tasks_enabled !== false,
    timeZone: zone,
    quietHoursStart: typeof row?.quiet_hours_start === "string" ? row.quiet_hours_start.slice(0, 5) : null,
    quietHoursEnd: typeof row?.quiet_hours_end === "string" ? row.quiet_hours_end.slice(0, 5) : null,
  };
}

async function processUserQueueItem(item: ClaimedUser, now: Date) {
  await transaction(async (client) => {
    await setUserScope(client, item.userId);
    const subscriptions = await client.query("SELECT 1 FROM user_push_subscriptions WHERE user_id=$1::uuid LIMIT 1", [item.userId]);
    if (!subscriptions.rowCount) {
      await client.query("DELETE FROM notification_user_queue WHERE user_id=$1::uuid AND lease_token=$2::uuid", [item.userId, item.leaseToken]);
      return;
    }
    await client.query("INSERT INTO user_notification_settings (user_id) VALUES ($1::uuid) ON CONFLICT (user_id) DO NOTHING", [item.userId]);
    const settingsResult = await client.query(`SELECT events_enabled, birthdays_enabled, anniversaries_enabled, travel_enabled, tasks_enabled,
      time_zone, quiet_hours_start, quiet_hours_end FROM user_notification_settings WHERE user_id=$1::uuid`, [item.userId]);
    const settings = mapSettings(settingsResult.rows[0]);
    const sources = await loadNotificationSourceData(client, item.userId, now, 366);
    const inbox = buildNotificationCandidates({ ...sources, now, settings });
    const deliveries = buildNotificationDeliveryCandidates({ ...sources, now, settings });
    await persistNotificationCandidates(client, item.userId, inbox);
    await persistNotificationDeliveryCandidates(client, item.userId, deliveries);
    const validKeys = deliveries.map((delivery) => delivery.deliveryKey);
    await client.query(`DELETE FROM notification_delivery_outbox
      WHERE user_id=$1::uuid AND delivered_at IS NULL AND dead_at IS NULL
        AND (lease_until IS NULL OR lease_until < NOW())
        AND kind <> 'partner_reminder' AND kind NOT IN ('message','push_test') AND delivery_key <> ALL($2::text[])`, [item.userId, validKeys]);
    await client.query(`UPDATE notification_user_queue
      SET failures=0, next_run_at=NOW() + INTERVAL '1 minute', lease_until=NULL, lease_token=NULL, updated_at=NOW()
      WHERE user_id=$1::uuid AND lease_token=$2::uuid`, [item.userId, item.leaseToken]);
  });
}

async function deferUserQueueItem(item: ClaimedUser) {
  await transaction(async (client) => {
    await client.query(`UPDATE notification_user_queue
      SET failures=LEAST(failures + 1, 12),
          next_run_at=NOW() + make_interval(mins => LEAST(60, power(2::numeric, LEAST(failures, 6))::integer)),
          lease_until=NULL, lease_token=NULL, updated_at=NOW()
      WHERE user_id=$1::uuid AND lease_token=$2::uuid`, [item.userId, item.leaseToken]);
  });
}

async function claimDeliveries(limit: number, chat=false): Promise<ClaimedDelivery[]> {
  return transaction(async (client) => {
    const result = await client.query(`WITH due AS (
        SELECT id FROM notification_delivery_outbox
        WHERE kind <> 'partner_reminder' AND kind ${chat?'':'NOT'} IN ('message','push_test') AND next_attempt_at <= NOW() AND scheduled_at <= NOW()
          AND delivered_at IS NULL AND dead_at IS NULL
          AND attempts < 8 AND (lease_until IS NULL OR lease_until < NOW())
        ORDER BY next_attempt_at, id
        FOR UPDATE SKIP LOCKED
        LIMIT $1::integer
      ), claimed AS (
        UPDATE notification_delivery_outbox o
        SET lease_until=NOW() + INTERVAL '5 minutes', lease_token=gen_random_uuid(), updated_at=NOW()
        FROM due WHERE o.id=due.id
        RETURNING o.id::text, o.user_id::text, o.subscription_id::text, o.lease_token::text, o.attempts, o.kind, o.delivery_key
      )
      SELECT c.*, s.encrypted_subscription, s.encryption_iv, s.encryption_tag
      FROM claimed c JOIN user_push_subscriptions s ON s.user_id::text=c.user_id AND s.id::text=c.subscription_id`, [limit]);
    return result.rows.map((row) => {
      let subscription: PushSubscriptionRecord | null = null;
      try {
        subscription = decryptPushSubscription({ ciphertext: row.encrypted_subscription, iv: row.encryption_iv, tag: row.encryption_tag }, process.env.NOTIFICATION_SUBSCRIPTION_SECRET ?? "", localPushOptions());
      } catch { /* Corrupt or undecryptable records are revoked by the normal 410 path. */ }
      return {
        id: row.id, userId: row.user_id, subscriptionId: row.subscription_id, leaseToken: row.lease_token,
        attempts: Number(row.attempts) + 1, kind: row.kind, deliveryKey: row.delivery_key, subscription,
      };
    });
  });
}

function localPushOptions() {
  if (process.env.TWO_DEPLOYMENT_ENV !== "local-integration") return {};
  assertLocalIntegrationAppConfig(process.env);
  return { allowLocalTestTransport: true };
}

async function dispatchPush(subscription: PushSubscriptionRecord, payload: string, deliveryKey: string, vapidDetails: { subject: string; publicKey: string; privateKey: string }) {
  if (process.env.TWO_DEPLOYMENT_ENV !== "local-integration") {
    const immediate=deliveryKey.startsWith("chat:")||deliveryKey.startsWith("test:");
    try {
      return await sendNotification(subscription, payload, { ...providerAuth(subscription.endpoint,vapidDetails), TTL: immediate ? 120 : 3600, urgency: immediate ? "high" : "normal", topic: notificationDeliveryTag(deliveryKey), timeout: 10000 });
    } catch(error) {
      console.warn("[push] provider",pushFailure(error));
      throw error;
    }
  }
  const options = localPushOptions();
  if (new URL(subscription.endpoint).origin!=="http://push-sink:8765" || !isAllowedPushEndpoint(subscription.endpoint, options)) throw Object.assign(new Error("Local push endpoint rejected"), { statusCode: 400 });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(subscription.endpoint, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: payload, signal: controller.signal, redirect: "error" });
    if (!response.ok) throw Object.assign(new Error("Local push sink rejected delivery"), { statusCode: response.status });
    return { statusCode: response.status };
  } catch (error) {
    if (typeof error === "object" && error !== null && "statusCode" in error) throw error;
    throw Object.assign(new Error("Local push sink is unavailable"), { statusCode: 503 });
  } finally { clearTimeout(timeout); }
}

function settingAllows(kind: ClaimedDelivery["kind"], settings: ReturnType<typeof mapSettings>) {
  if (kind === "birthday") return settings.birthdaysEnabled;
  if (kind === "anniversary") return settings.anniversariesEnabled;
  if (kind === "trip") return settings.travelEnabled;
  if (kind === "task") return settings.tasksEnabled;
  return settings.eventsEnabled;
}

async function getDeliverySettings(userId: string, deliveryKey: string) {
  return transaction(async (client) => {
    await setUserScope(client, userId);
    // Finance entries are all-day UTC. A push may already be leased when
    // someone checks a bill, so recheck its exact occurrence before dispatch.
    const occurrence = /^calendar:([0-9a-f-]{36}):(\d{4}-\d{2}-\d{2}T00:00:00\.000Z):\d+$/i.exec(deliveryKey);
    if (occurrence && uuid.test(occurrence[1])) {
      const current = await client.query(`SELECT 1 FROM calendar_events e WHERE e.id=$1
        AND (e.schedule_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM calendar_event_exceptions x
          WHERE x.event_id=e.id AND x.occurrence_start=$2::timestamptz AND x.override IS NULL
        ))`, [occurrence[1], occurrence[2]]);
      if (!current.rowCount) return null;
    }
    const result = await client.query(`SELECT events_enabled, birthdays_enabled, anniversaries_enabled, travel_enabled, tasks_enabled,
      time_zone, quiet_hours_start, quiet_hours_end FROM user_notification_settings WHERE user_id=$1::uuid`, [userId]);
    return mapSettings(result.rows[0]);
  });
}

const vehicleKeyPrefix = "automatic:auto-vehicle-";

// Reconcile the claimed job with the currently visible vehicle on every try.
// A changed deadline, revoked sharing or stale lease invalidates the old key.
async function vehicleDeliveryTime(item: ClaimedDelivery, settings: ReturnType<typeof mapSettings>, now: Date) {
  const sourceId = item.deliveryKey.slice(vehicleKeyPrefix.length, vehicleKeyPrefix.length + 36);
  if (!uuid.test(sourceId) || item.kind !== "event") return null;
  const rows = await transaction(async (client) => {
    await setUserScope(client, item.userId);
    const source = await client.query(`SELECT v.* FROM (${vehicleSelect}) v
      WHERE v.id=$1 AND EXISTS (
        SELECT FROM notification_delivery_outbox o
        JOIN user_push_subscriptions s ON s.id=o.subscription_id AND s.user_id=o.user_id
        JOIN sessions a ON a.id=s.session_id AND a.user_id=s.user_id AND a.expires_at>now()
        WHERE o.id=$2 AND o.lease_token=$3 AND o.lease_until>now()
          AND o.user_id=$4 AND o.delivery_key=$5 AND o.delivered_at IS NULL AND o.dead_at IS NULL
      )`, [sourceId, item.id, item.leaseToken, item.userId, item.deliveryKey]);
    return source.rows;
  });
  if (!rows.length) return null;
  // The longest lead is thirty days. Allow for quiet hours and both edges of UTC.
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const automaticEvents = buildVehicleEvents(rows, new Date(day - 2*86400000), new Date(day + 32*86400000));
  const deliveries = buildNotificationDeliveryCandidates({ automaticEvents, settings, now });
  return deliveries.find((delivery) => delivery.deliveryKey === item.deliveryKey)?.scheduledAt ?? null;
}

async function settleDelivery(item: ClaimedDelivery, plan: { action: string; statusCode?: number | null; nextAttemptAt?: string | null }) {
  await transaction(async (client) => {
    if (plan.action === "remove-subscription") {
      const current = await client.query("SELECT 1 FROM notification_delivery_outbox WHERE id=$1::uuid AND lease_token=$2::uuid", [item.id, item.leaseToken]);
      if (current.rowCount) await client.query("DELETE FROM user_push_subscriptions WHERE user_id=$1::uuid AND id=$2::uuid", [item.userId, item.subscriptionId]);
      return;
    }
    if (plan.action === "delivered") {
      await client.query(`UPDATE notification_delivery_outbox SET attempts=$3, delivered_at=NOW(), last_status=$4,
        lease_until=NULL, lease_token=NULL, updated_at=NOW()
        WHERE id=$1::uuid AND lease_token=$2::uuid`, [item.id, item.leaseToken, item.attempts, plan.statusCode ?? 201]);
      return;
    }
    if (plan.action === "defer") {
      await client.query(`UPDATE notification_delivery_outbox SET next_attempt_at=$3::timestamptz,
        lease_until=NULL, lease_token=NULL, updated_at=NOW()
        WHERE id=$1::uuid AND lease_token=$2::uuid`, [item.id, item.leaseToken, plan.nextAttemptAt]);
      return;
    }
    const dead = plan.action === "dead-letter" || plan.action === "cancel";
    await client.query(`UPDATE notification_delivery_outbox SET attempts=$3, dead_at=CASE WHEN $4::boolean THEN NOW() ELSE NULL END,
      next_attempt_at=CASE WHEN $4::boolean THEN next_attempt_at ELSE $5::timestamptz END,
      last_status=$6, lease_until=NULL, lease_token=NULL, updated_at=NOW()
      WHERE id=$1::uuid AND lease_token=$2::uuid`,
    [item.id, item.leaseToken, plan.action === "retry" ? item.attempts : Math.min(item.attempts, 8), dead, plan.nextAttemptAt, plan.statusCode ?? null]);
  });
}

async function chatTarget(item:ClaimedDelivery) {
  return transaction(async client=>{
    await setUserScope(client,item.userId);
    const test=item.kind==="push_test";
    const result=await client.query(`SELECT n.time_zone,n.quiet_hours_start,n.quiet_hours_end,
        s.encrypted_subscription,s.encryption_iv,s.encryption_tag,${test?"NULL::uuid":"c.id"} AS chat
      FROM notification_delivery_outbox o
      JOIN user_push_subscriptions s ON s.id=o.subscription_id AND s.user_id=o.user_id
      JOIN sessions a ON a.id=s.session_id AND a.user_id=s.user_id AND a.expires_at>now()
      LEFT JOIN user_notification_settings n ON n.user_id=o.user_id
      ${test?"":`JOIN messaging.messages m ON m.id=$4::uuid AND m.sender_id<>o.user_id AND NOT m.deleted
        JOIN messaging.conversations c ON c.id=m.conversation_id AND messaging.current_pair(c)
        LEFT JOIN messaging.conversation_settings pref ON pref.conversation_id=c.id AND pref.user_id=o.user_id
        LEFT JOIN messaging.conversation_members r ON r.conversation_id=c.id AND r.user_id=o.user_id`}
      WHERE o.id=$1 AND o.lease_token=$2 AND o.user_id=$3 AND o.created_at>now()-interval '24 hours'
        AND NOT EXISTS(SELECT FROM user_push_subscriptions other WHERE other.endpoint_hash=s.endpoint_hash AND other.user_id<>s.user_id)
      ${test?"":`AND n.messages_enabled IS NOT FALSE AND pref.muted IS NOT TRUE
        AND (pref.muted_until IS NULL OR pref.muted_until<=o.created_at)
        AND coalesce(r.seen,0)<m.seq
        AND NOT EXISTS(SELECT FROM messaging.actions h WHERE h.message_id=m.id AND h.kind='hide')`}`,
      [item.id,item.leaseToken,item.userId,...(test?[]:[item.deliveryKey.slice(5)])]);
    return result.rows[0];
  });
}

async function chatBatch(vapid:Parameters<typeof dispatchPush>[3]) {
  const batch=await claimDeliveries(32,true);
  async function lane(){
    while(batch.length){
      const job=batch.shift()!;
      await processNotificationDeliveries({
        claim:async()=>[job],
        send:async()=>{
          const row=await chatTarget(job);
          if(!row){console.info("[push] ineligible or already read");return {cancel:true};}
          const now=new Date();
          const allowed=deferDuringQuietHours(now,mapSettings(row));
          if(!allowed)return {cancel:true};
          if(allowed>now&&job.kind!=="push_test")return {deferUntil:allowed.toISOString()};
          const subscription=decryptPushSubscription({ciphertext:row.encrypted_subscription,iv:row.encryption_iv,tag:row.encryption_tag},process.env.NOTIFICATION_SUBSCRIPTION_SECRET??"",localPushOptions());
          const payload=buildMessagePushPayload(job.deliveryKey,row.chat?chatHint(row.chat):null);
          const response=await dispatchPush(subscription,payload,job.deliveryKey,vapid);
          console.info("[push] accepted",job.kind,response.statusCode);
          return {statusCode:response.statusCode};
        },
        settle:async(_,plan)=>settleDelivery(job,plan)
      });
    }
  }
  const count=batch.length;
  const lanes=await Promise.allSettled(Array.from({length:Math.min(count,6)},lane));
  if(lanes.some(l=>l.status==="rejected"))throw Error("Chat batch failed");
  return count;
}

// One logical outbox item. Each device has its own lease, attempts and terminal state.
async function partnerBatch(vapid:Parameters<typeof dispatchPush>[3]) {
  const rows=await transaction(async client=>(await client.query(`WITH due AS (
    SELECT id FROM partner_reminder_devices WHERE delivered_at IS NULL AND dead_at IS NULL
      AND (lease_until IS NULL OR lease_until<now()) AND next_attempt_at<=now() AND attempts<8
    ORDER BY next_attempt_at,id LIMIT 16 FOR UPDATE SKIP LOCKED)
    UPDATE partner_reminder_devices d SET lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes'
      FROM due, notification_delivery_outbox o WHERE d.id=due.id AND o.id=d.task_id
      RETURNING d.*,o.user_id,o.delivery_key`)).rows);
  const byId=new Map(rows.map(d=>[d.id,d]));
  return processNotificationDeliveries({
    claim:async()=>rows.map(d=>({id:d.id,attempts:d.attempts+1,subscription:null,deliveryKey:d.delivery_key})),
    send:async(_sub,_body,key,job)=>{
      const d=byId.get(job.id)!;
      const target=await transaction(async client=>{
        await setUserScope(client,d.user_id);
        return partnerTarget(client,d.id,d.lease_token,d.user_id);
      });
      if (!target) return {cancel:true};
      const now=new Date();
      const allowed=deferDuringQuietHours(now,mapSettings(target.settings));
      if (!allowed) return {cancel:true};
      if (allowed>now) return {deferUntil:allowed.toISOString()};
      const s=target.device;
      const sub=decryptPushSubscription({ciphertext:s.encrypted_subscription,iv:s.encryption_iv,tag:s.encryption_tag},
        process.env.NOTIFICATION_SUBSCRIPTION_SECRET??"",localPushOptions());
      const response=await dispatchPush(sub,target.payload,key,vapid);
      return {statusCode:response.statusCode};
    },
    settle:async(id,plan)=>transaction(async client=>{
      const d=byId.get(id)!;
      // Serialize completion across replicas, including partial success.
      if (!(await client.query("SELECT id FROM notification_delivery_outbox WHERE id=$1 FOR UPDATE",[d.task_id])).rowCount) return;
      const updated=await client.query(`UPDATE partner_reminder_devices SET
        lease_token=NULL,lease_until=NULL,attempts=attempts+CASE WHEN $3='defer' THEN 0 ELSE 1 END,
        delivered_at=CASE WHEN $3='delivered' THEN now() END,
        dead_at=CASE WHEN $3 IN ('cancel','remove-subscription','dead-letter') THEN now() END,
        last_status=$4,next_attempt_at=coalesce($5::timestamptz,now())
        WHERE id=$1 AND lease_token=$2`,[id,d.lease_token,plan.action,plan.statusCode??null,plan.nextAttemptAt??null]);
      if (!updated.rowCount) return;
      if (plan.action==="remove-subscription") {
        await client.query("DELETE FROM user_push_subscriptions WHERE id=$1 AND session_id=$2 AND user_id=$3",
          [d.subscription_id,d.session_id,d.user_id]);
      }
      await client.query(`UPDATE notification_delivery_outbox SET updated_at=now(),
        delivered_at=CASE WHEN summary.sent THEN now() END,dead_at=CASE WHEN NOT summary.sent THEN now() END
        FROM (SELECT bool_or(delivered_at IS NOT NULL) AS sent,
          bool_and(delivered_at IS NOT NULL OR dead_at IS NOT NULL) AS done
          FROM partner_reminder_devices WHERE task_id=$1) summary WHERE id=$1 AND summary.done`,[d.task_id]);
    })
  });
}

export async function runNotificationWorker(now = new Date(), fast=false) {
  if (!pushConfigReady()) throw new Error("Notification delivery is not configured.");
  let chatFailed=false;
  const chatCount=messengerPushEnabled()?await chatBatch({
    subject:process.env.WEB_PUSH_CONTACT??"", publicKey:process.env.WEB_PUSH_VAPID_PUBLIC_KEY??"", privateKey:process.env.WEB_PUSH_VAPID_PRIVATE_KEY??""
  }).catch(()=>{chatFailed=true;return 0;}):0;
  if(fast && chatFailed)throw Error("Chat batch failed");
  if(fast)return {chatCount};
  if(messengerPushEnabled())await transaction(client=>client.query(`DELETE FROM notification_delivery_outbox WHERE id IN (
    SELECT id FROM notification_delivery_outbox WHERE kind IN ('message','push_test') AND created_at<now()-interval '24 hours'
    ORDER BY created_at LIMIT 1000 FOR UPDATE SKIP LOCKED)`)).catch(()=>{chatFailed=true;});
  const userItems = await claimUsers(MAX_USERS_PER_RUN);
  let usersCompleted = 0;
  let usersFailed = 0;
  for (const item of userItems) {
    try { await processUserQueueItem(item, now); usersCompleted += 1; }
    catch {
      usersFailed += 1;
      try { await deferUserQueueItem(item); } catch { /* Lease expires and is safely recoverable. */ }
    }
  }

  const vapidDetails = {
    subject: process.env.WEB_PUSH_CONTACT ?? "",
    publicKey: process.env.WEB_PUSH_VAPID_PUBLIC_KEY ?? "",
    privateKey: process.env.WEB_PUSH_VAPID_PRIVATE_KEY ?? "",
  };
  const claimed = new Map<string, ClaimedDelivery>();
  const deliveries = await processNotificationDeliveries({
    claim: async (limit) => {
      claimed.clear();
      const batch = await claimDeliveries(limit);
      for (const item of batch) claimed.set(item.id, item);
      return batch;
    },
    limit: MAX_DELIVERIES_PER_RUN,
    now,
    send: async (subscription, payload, _deliveryKey, rawJob) => {
      const item = rawJob as ClaimedDelivery;
      if (item.deliveryKey.startsWith("automatic:auto-birthday-")) {
        const valid = await transaction(async client=>{
          await setUserScope(client,item.userId);
          // Revalidate this specific birthday and its lease. Do not fetch a
          // user's whole calendar, activity and collections for each device.
          const sourceId=item.deliveryKey.slice("automatic:auto-birthday-".length).slice(0,36);
          if (!uuid.test(sourceId)) return false;
          const source=await client.query(`SELECT b.* FROM (
            SELECT * FROM (${birthdaySources(true)}) dates WHERE id=$1
            UNION ALL SELECT user_id,display_name,birthday,birthday_visibility,NULL,NULL,NULL,NULL
              FROM profiles WHERE user_id=$1 AND birthday IS NOT NULL
          ) b WHERE EXISTS (SELECT FROM notification_delivery_outbox o WHERE o.id=$2 AND o.lease_token=$3
            AND o.user_id=$4 AND o.lease_until>now() AND public.two_birthday_source(o.delivery_key,o.user_id) IS NOT NULL)`,
          [sourceId,item.id,item.leaseToken,item.userId]);
          const today=Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate());
          return buildAutomaticCalendarEvents({children:source.rows},new Date(today-2*86400000),new Date(today+32*86400000))
            .some(e=>"automatic:"+e.id+":"+addCalendarDays(e.startsAt.slice(0,10),-(source.rows[0]?.reminder_days ?? 0))===item.deliveryKey);
        });
        if (!valid) return {cancel:true};
      }
      if (!subscription) throw Object.assign(new Error("Invalid stored subscription"), { statusCode: 410 });
      const settings = await getDeliverySettings(item.userId, item.deliveryKey);
      if (!settings || !settingAllows(item.kind, settings)) return { cancel: true };
      const nextAllowed = deferDuringQuietHours(now, settings);
      if (!nextAllowed) return { cancel: true };
      if (nextAllowed.getTime() > now.getTime()) return { deferUntil: nextAllowed.toISOString() };
      if (item.deliveryKey.startsWith(vehicleKeyPrefix)) {
        const scheduledAt = await vehicleDeliveryTime(item, settings, now);
        if (!scheduledAt) return { cancel: true };
        if (Date.parse(scheduledAt) > now.getTime()) return { deferUntil: scheduledAt };
      }
      const response = await dispatchPush(subscription, payload, _deliveryKey, vapidDetails);
      return { statusCode: response.statusCode };
    },
    settle: async (id, plan) => {
      const item = claimed.get(id);
      if (item) await settleDelivery(item, plan);
    },
  });
  // A failure in the optional lane must not prevent the regular calendar run.
  const partner = await partnerBatch(vapidDetails);
  if(chatFailed)throw Error("Chat batch failed");
  return { chatCount, partner, usersClaimed: userItems.length, usersCompleted, usersFailed, ...deliveries };
}
