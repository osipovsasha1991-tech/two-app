import type { PoolClient } from "pg";
import { createHash, randomUUID } from "node:crypto";

export function messengerPushEnabled() {
  return process.env.TWO_DEPLOYMENT_ENV !== "staging" &&
    process.env.TWO_MESSAGING_ENABLED === "1" && process.env.TWO_MESSENGER_PUSH_ENABLED === "1";
}

export function chatHint(id:string) {
  return createHash("sha256").update("two-chat:"+id).digest("hex").slice(0,32);
}

// Caller owns the transaction. Only the server-derived other seat is eligible.
export async function enqueueChatPush(client:PoolClient, messageId:string) {
  if (!messengerPushEnabled()) return;
  const {rows}=await client.query(`SELECT CASE WHEN c.first_user=m.sender_id THEN c.second_user ELSE c.first_user END recipient
    FROM messaging.messages m JOIN messaging.conversations c ON c.id=m.conversation_id
    WHERE m.id=$1 AND m.sender_id=messaging.actor() AND messaging.current_pair(c) AND NOT m.deleted`,[messageId]);
  if(!rows[0]) throw Error("Missing live recipient");
  await enqueue(client,rows[0].recipient,"message","chat:"+messageId);
}

export async function enqueueTest(client:PoolClient,user:string,device:string) {
  const testId=randomUUID();
  return await enqueue(client,user,"push_test","test:"+testId,device) ? testId : null;
}

async function enqueue(client:PoolClient,user:string,kind:string,key:string,device?:string){
  if(kind==="push_test"&&!device)throw Error("Missing test device");
  await client.query("SELECT set_config('app.notification_worker','1',true)");
  const result=await client.query(`INSERT INTO notification_delivery_outbox
      (user_id,subscription_id,delivery_key,kind,scheduled_at)
    SELECT s.user_id,s.id,$2::text,$3::text,now()+interval '1 second'
    FROM user_push_subscriptions s JOIN sessions a ON a.id=s.session_id AND a.user_id=s.user_id
    WHERE s.user_id=$1 AND a.expires_at>now() ${device?"AND s.id=$4::uuid":""} AND
      (SELECT count(*) FROM notification_delivery_outbox o WHERE o.user_id=s.user_id
        AND o.kind IN ('message','push_test') AND o.dead_at IS NULL AND o.delivered_at IS NULL)<500
    ORDER BY s.updated_at DESC LIMIT 10 ON CONFLICT DO NOTHING`,[user,key,kind,...(device?[device]:[])]);
  if(!result.rowCount)console.info("[push] no eligible device or queue full");
  await client.query("SELECT set_config('app.notification_worker','0',true)");
  return result.rowCount;
}
