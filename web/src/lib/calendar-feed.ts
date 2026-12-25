import { createHash, hkdfSync } from "node:crypto";
import { EncryptJWT, jwtDecrypt } from "jose";
import type { PoolClient } from "pg";
import { cookies } from "next/headers";
import { hashToken } from "./auth";
import { currentPair, uuid } from "./calendar-transaction";
import { initializeDatabaseContext } from "./db-context-core.mjs";
import { parseNotificationSubscriptionSecret } from "./notification-push-core.mjs";
import { selectedGroups } from "./apple-calendar.mjs";

export const digest = (s:string) => createHash("sha256").update(s).digest("hex");
const audience="only-two:calendar-feed:v1";
function key() {
  const secret=parseNotificationSubscriptionSecret(process.env.NOTIFICATION_SUBSCRIPTION_SECRET ?? "");
  if (!secret) return null;
  return new Uint8Array(hkdfSync("sha256",secret,"two.calendar",audience,32));
}
type Pair=NonNullable<Awaited<ReturnType<typeof currentPair>>>;
const binding=(pair:Pair)=>digest([pair.pair,...pair.members.map(m=>m.membership_id).sort()].join(":"));

// A link contains a sealed reference, never a login credential. Recheck the
// session and exact membership on each read, including requests without cookies.
export async function makeFeed(client:PoolClient,pair:Pair,groups:string[]) {
  const secret=key();
  const cookie=(await cookies()).get("two_session")?.value;
  if (!secret || !cookie) return null;
  const session=(await client.query("SELECT id,expires_at FROM sessions WHERE token_hash=$1 AND user_id=$2 AND expires_at>now()",
    [hashToken(cookie),pair.self.user_id])).rows[0];
  if (!session) return null;
  const ticket=await new EncryptJWT({groups,pair:binding(pair)}).setProtectedHeader({alg:"dir",enc:"A256GCM"})
    .setSubject(session.id).setAudience(audience).setExpirationTime(Math.floor(new Date(session.expires_at).getTime()/1000))
    .encrypt(secret);
  return {path:"/api/calendar/events?feed="+encodeURIComponent(ticket),expires:session.expires_at};
}

export async function openFeed(client:PoolClient,ticket:string) {
  const secret=key();
  if (!secret || !ticket || ticket.length>1600) return null;
  const jwt=await jwtDecrypt(ticket,secret,{audience,keyManagementAlgorithms:["dir"],contentEncryptionAlgorithms:["A256GCM"]}).catch(()=>null);
  const claims=jwt?.payload;
  const groups=selectedGroups(claims?.groups);
  if (!claims?.sub || !uuid.test(claims.sub) || !groups) return null;
  const session=(await client.query("SELECT token_hash,user_id FROM sessions WHERE id=$1 AND expires_at>now()",[claims.sub])).rows[0];
  if (!session) return null;
  await initializeDatabaseContext(client,session.token_hash);
  const pair=await currentPair(client,session.user_id);
  return pair && binding(pair)===claims.pair ? {id:session.user_id,groups} : null;
}
