import { sendNotification } from "web-push";
import type { PoolClient } from "pg";
import { db } from "@/lib/db";
import { loadNotificationSourceData, persistNotificationCandidates, persistNotificationDeliveryCandidates } from "@/lib/notification-data";
import { buildNotificationCandidates } from "@/lib/notification-core.mjs";
import {
  buildNotificationDeliveryCandidates,
  notificationDeliveryTag,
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
  kind: "event" | "birthday" | "anniversary" | "trip" | "task";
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
    await client.query("SELECT set_config('app.notification_worker', '1', true)");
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
        AND delivery_key <> ALL($2::text[])`, [item.userId, validKeys]);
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

async function claimDeliveries(limit: number): Promise<ClaimedDelivery[]> {
  return transaction(async (client) => {
    const result = await client.query(`WITH due AS (
        SELECT id FROM notification_delivery_outbox
        WHERE next_attempt_at <= NOW() AND scheduled_at <= NOW()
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
    return sendNotification(subscription, payload, { vapidDetails, TTL: 3600, urgency: "normal", topic: notificationDeliveryTag(deliveryKey), timeout: 10000 });
  }
  const options = localPushOptions();
  if (!isAllowedPushEndpoint(subscription.endpoint, options)) throw Object.assign(new Error("Local push endpoint rejected"), { statusCode: 400 });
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

async function getDeliverySettings(userId: string) {
  return transaction(async (client) => {
    await setUserScope(client, userId);
    const result = await client.query(`SELECT events_enabled, birthdays_enabled, anniversaries_enabled, travel_enabled, tasks_enabled,
      time_zone, quiet_hours_start, quiet_hours_end FROM user_notification_settings WHERE user_id=$1::uuid`, [userId]);
    return mapSettings(result.rows[0]);
  });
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

export async function runNotificationWorker(now = new Date()) {
  if (!pushConfigReady()) throw new Error("Notification delivery is not configured.");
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
      if (!subscription) throw Object.assign(new Error("Invalid stored subscription"), { statusCode: 410 });
      const settings = await getDeliverySettings(item.userId);
      if (!settingAllows(item.kind, settings)) return { cancel: true };
      const nextAllowed = deferDuringQuietHours(now, settings);
      if (!nextAllowed) return { cancel: true };
      if (nextAllowed.getTime() > now.getTime()) return { deferUntil: nextAllowed.toISOString() };
      const response = await dispatchPush(subscription, payload, _deliveryKey, vapidDetails);
      return { statusCode: response.statusCode };
    },
    settle: async (id, plan) => {
      const item = claimed.get(id);
      if (item) await settleDelivery(item, plan);
    },
  });
  return { usersClaimed: userItems.length, usersCompleted, usersFailed, ...deliveries };
}
