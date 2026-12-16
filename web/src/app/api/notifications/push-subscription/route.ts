import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { messengerPushEnabled, enqueueTest } from "@/lib/messaging/push";
import { getCurrentSessionTokenHash, getCurrentUser } from "@/lib/session";
import { consumeRateLimit, isSameOriginRequest, jsonTooManyRequests } from "@/lib/security";
import {
  encryptPushSubscription,
  hashPushEndpoint,
  isAllowedPushEndpoint,
  isValidVapidConfig,
  matchingVapidKeys,
  normalizePushSubscription,
  parseNotificationSubscriptionSecret,
} from "@/lib/notification-push-core.mjs";
import { assertLocalIntegrationAppConfig } from "@/lib/local-integration-config-core.mjs";
import { safeDatabaseDiagnostic } from "@/lib/db-diagnostics-core.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store, private", Vary: "Cookie", "X-Robots-Tag": "noindex, nofollow" };

function localPushOptions() {
  if (process.env.TWO_DEPLOYMENT_ENV !== "local-integration") return {};
  assertLocalIntegrationAppConfig(process.env);
  return { allowLocalTestTransport: true };
}

function pushAvailable() {
  return Boolean(parseNotificationSubscriptionSecret(process.env.NOTIFICATION_SUBSCRIPTION_SECRET))
    && isValidVapidConfig(process.env)
    && typeof process.env.NOTIFICATION_WORKER_SECRET === "string"
    && Buffer.byteLength(process.env.NOTIFICATION_WORKER_SECRET, "utf8") >= 32;
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > 8192) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 8192) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } catch { return null; }
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

async function authorizedUser() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!(await consumeRateLimit(`notifications:push:user:${user.id}`, 30, 3600))) return false;
  return user;
}

export async function GET() {
  try {
    const user = await authorizedUser();
    if (user === false) return jsonTooManyRequests();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers });
    return NextResponse.json({ keysMatch:matchingVapidKeys(process.env), messagesAvailable: messengerPushEnabled(), available: pushAvailable(), publicKey: pushAvailable() ? process.env.WEB_PUSH_VAPID_PUBLIC_KEY : null }, { headers });
  } catch {
    return NextResponse.json({ error: "Не удалось проверить push-настройки." }, { status: 503, headers });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers });
  const requestId = randomUUID();
  try {
    const body = await readJson(request);
    const user = body?.action==="status" ? await getCurrentUser() : await authorizedUser();
    if (user === false) return jsonTooManyRequests();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers });
    if (!pushAvailable()) return NextResponse.json({ error: "Push-уведомления пока не настроены." }, { status: 503, headers });
    const account=request.headers.get("x-two-account");
    if(account && account!==user.id)return new NextResponse(null,{status:409,headers});
    if(body?.action==="status"&&!await consumeRateLimit("push-status:"+user.id,120,3600))return jsonTooManyRequests();
    const options = localPushOptions();
    if(body?.action==="status" || body?.action==="test"){
      const test=body.action==="test";
      if((test&&!messengerPushEnabled())||typeof body.endpoint!=="string"||!isAllowedPushEndpoint(body.endpoint,options))
        return NextResponse.json({registered:false},{status:400,headers});
      if(test&&!await consumeRateLimit("push-test:"+user.id,3,600))return jsonTooManyRequests();
      const hash=hashPushEndpoint(body.endpoint,process.env.NOTIFICATION_SUBSCRIPTION_SECRET??"",options);
      const token=await getCurrentSessionTokenHash();
      const client=await db.connect();
      let done=false;
      try{
        await client.query("BEGIN");
        const device=(await client.query(`SELECT s.id FROM user_push_subscriptions s JOIN sessions a
          ON a.id=s.session_id AND a.user_id=s.user_id WHERE s.user_id=$1 AND s.endpoint_hash=$2
          AND a.token_hash=$3 AND a.expires_at>now() FOR UPDATE OF s`,[user.id,hash,token])).rows[0];
        const testId=device&&test?await enqueueTest(client,user.id,device.id):null;
        let report;
        if(device&&!test&&messengerPushEnabled()){
          await client.query("SELECT set_config('app.notification_worker','1',true)");
          const key=typeof body.testId==="string"&&/^[a-f0-9-]{36}$/.test(body.testId)?"test:"+body.testId:null;
          report=(await client.query(`SELECT
            count(*) FILTER(WHERE kind='message')::int AS messages,
            count(*) FILTER(WHERE kind='message' AND delivered_at IS NOT NULL)::int AS accepted,
            count(*) FILTER(WHERE kind='message' AND dead_at IS NOT NULL)::int AS stopped,
            max(CASE WHEN delivered_at IS NOT NULL THEN 'accepted' WHEN dead_at IS NOT NULL THEN 'failed'
              WHEN attempts>0 THEN 'retry' WHEN next_attempt_at>scheduled_at THEN 'deferred' ELSE 'queued' END)
              FILTER(WHERE delivery_key=$3) AS state,
            max(last_status) FILTER(WHERE delivery_key=$3) AS status
            FROM notification_delivery_outbox WHERE user_id=$1 AND subscription_id=$2
              AND kind IN ('message','push_test') AND created_at>now()-interval '24 hours'`,[user.id,device.id,key])).rows[0];
        }
        await client.query("COMMIT");done=true;
        return NextResponse.json({registered:!!device,queued:!!testId,testId,report},{headers});
      }finally{client.release(!done)}
    }
    const subscription = normalizePushSubscription(body?.subscription, options);
    if (!subscription) return NextResponse.json({ error: "Проверьте данные подписки." }, { status: 400, headers });
    const secret = process.env.NOTIFICATION_SUBSCRIPTION_SECRET ?? "";
    const sealed = encryptPushSubscription(subscription, secret, undefined, options);
    const token=await getCurrentSessionTokenHash();
    const client=await db.connect();
    let done=false;
    try{
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended(encode($1::bytea,'hex'),343))",[sealed.endpointHash]);
    await client.query("SELECT set_config('app.notification_worker','1',true)");
    await client.query("DELETE FROM user_push_subscriptions WHERE endpoint_hash=$1 AND user_id<>$2",[sealed.endpointHash,user.id]);
    await client.query("SELECT set_config('app.notification_worker','0',true)");
    await client.query(`WITH saved_subscription AS (
      INSERT INTO user_push_subscriptions
        (user_id, endpoint_hash, encrypted_subscription, encryption_iv, encryption_tag, updated_at)
      VALUES ($1::uuid, $2::bytea, $3::bytea, $4::bytea, $5::bytea, NOW())
      ON CONFLICT (user_id, endpoint_hash) DO UPDATE SET encrypted_subscription=EXCLUDED.encrypted_subscription,
        encryption_iv=EXCLUDED.encryption_iv, encryption_tag=EXCLUDED.encryption_tag, updated_at=NOW()
      RETURNING user_id
    )
    INSERT INTO notification_user_queue (user_id)
    SELECT user_id FROM saved_subscription
    ON CONFLICT DO NOTHING`,
    [user.id, sealed.endpointHash, sealed.ciphertext, sealed.iv, sealed.tag]);
    // Schema 30 binds this device even when only calendar reminders are enabled.
    const bound=await client.query(`UPDATE user_push_subscriptions s SET session_id=a.id FROM sessions a
      WHERE s.user_id=$1 AND s.endpoint_hash=$2 AND a.user_id=s.user_id AND a.token_hash=$3 AND a.expires_at>now()`,[user.id,sealed.endpointHash,token]);
    if(!bound.rowCount)throw Error("Session changed");
    await client.query("COMMIT");done=true;
    }finally{client.release(!done)}
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    console.error("Push subscription could not be saved.", safeDatabaseDiagnostic(error, "persist_push_subscription", requestId));
    return NextResponse.json({ error: "Не удалось включить push-уведомления.", requestId }, { status: 503, headers });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Запрос отклонён." }, { status: 403, headers });
  const requestId = randomUUID();
  try {
    const user = await authorizedUser();
    if (user === false) return jsonTooManyRequests();
    if (!user) return NextResponse.json({ error: "Сначала войдите в аккаунт." }, { status: 401, headers });
    if (!parseNotificationSubscriptionSecret(process.env.NOTIFICATION_SUBSCRIPTION_SECRET)) {
      return NextResponse.json({ error: "Push-уведомления пока не настроены." }, { status: 503, headers });
    }
    const account=request.headers.get("x-two-account");
    if(account && account!==user.id)return new NextResponse(null,{status:409,headers});
    const body = await readJson(request);
    const options = localPushOptions();
    if (typeof body?.endpoint !== "string" || !isAllowedPushEndpoint(body.endpoint, options)) {
      return NextResponse.json({ error: "Проверьте данные подписки." }, { status: 400, headers });
    }
    const endpointHash = hashPushEndpoint(body.endpoint, process.env.NOTIFICATION_SUBSCRIPTION_SECRET ?? "", options);
    await db.query("DELETE FROM user_push_subscriptions WHERE user_id=$1::uuid AND endpoint_hash=$2::bytea", [user.id, endpointHash]);
    await db.query(`DELETE FROM notification_user_queue q WHERE q.user_id=$1::uuid
      AND NOT EXISTS (SELECT 1 FROM user_push_subscriptions s WHERE s.user_id=q.user_id)`, [user.id]);
    return NextResponse.json({ ok: true }, { headers });
  } catch {
    console.error("Push subscription could not be removed.", { requestId, stage: "remove" });
    return NextResponse.json({ error: "Не удалось выключить push-уведомления.", requestId }, { status: 503, headers });
  }
}
