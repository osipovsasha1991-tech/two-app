import type { PoolClient } from "pg";
import { db } from "@/lib/db";

// BEGIN on the managed client establishes the authenticated session GUCs.
export async function calendarTransaction<T>(work: (client: PoolClient) => Promise<T>) {
  const client = await db.connect();
  let destroy = false;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { destroy = true; }
    throw error;
  } finally { client.release(destroy); }
}

export async function currentPair(client: PoolClient, viewer: string, lock = false) {
  const pair = (await client.query(`SELECT couple_id FROM couple_members WHERE user_id=$1
    AND user_id::text=current_setting('app.user_id',true)`,[viewer])).rows[0]?.couple_id as string | undefined;
  if (!pair) return null;
  if (lock) await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,340))",[pair]);
  const members = (await client.query<{user_id:string; membership_id:string; display_name:string | null}>(
    `SELECT m.user_id,m.membership_id,p.display_name FROM couple_members m LEFT JOIN profiles p ON p.user_id=m.user_id
      WHERE m.couple_id=$1 ORDER BY m.joined_at`,[pair])).rows;
  const self = members.find(m=>m.user_id===viewer);
  return self ? { pair, members, self } : null;
}

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
