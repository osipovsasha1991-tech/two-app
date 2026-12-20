import type { PoolClient } from "pg";
import { db } from "./db";
import { publicPrice } from "./ozon-source.mjs";
import { savePrice } from "./shopping-prices";

// Use the owner's current membership for each transaction, including after network I/O.
async function scoped<T>(owner: string, work: (client: PoolClient) => Promise<T>) {
  const client = await db.connect();
  let destroy = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id',$1,true)", [owner]);
    const member = await client.query("SELECT couple_id FROM couple_members WHERE user_id=$1 AND role='owner'", [owner]);
    if (member.rowCount) await client.query("SELECT set_config('app.couple_id',$1,true)", [member.rows[0].couple_id]);
    const result = member.rowCount ? await work(client) : undefined;
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { destroy = true; }
    throw error;
  } finally { client.release(destroy); }
}

const active = `kind='collection' AND collection_category='shopping' AND completed_at IS NULL
  AND details->>'watchPrice'='true' AND details->>'purchased' IS DISTINCT FROM 'true'
  AND details ? 'ozonUrl' AND COALESCE((details->>'checkedAt')::bigint,0) < $1`;

async function checkPrices() {
  const cutoff = Date.now() - 86400000;
  const cache = new Map<string, number | null>();
  // Stage is small. Only verified accounts can own a shopping list.
  const users = await db.query("SELECT id FROM users WHERE email_verified_at IS NOT NULL ORDER BY id");
  for (const { id } of users.rows) {
    const due = await scoped(id, async client => (await client.query(
      `SELECT id, details->>'ozonUrl' AS link FROM couple_entries WHERE ${active}
       ORDER BY COALESCE((details->>'checkedAt')::bigint,0), id LIMIT 10`, [cutoff])).rows);
    for (const row of due ?? []) {
      if (!cache.has(row.link)) {
        if (cache.size >= 30) return;
        cache.set(row.link, await publicPrice(row.link).catch(() => null));
      }
      await scoped(id, async client => {
        const { rows } = await client.query(
          `SELECT id,title,details FROM couple_entries WHERE ${active} AND id=$2 AND details->>'ozonUrl'=$3 FOR UPDATE`,
          [cutoff, row.id, row.link]);
        if (rows[0]) await savePrice(client, rows[0], cache.get(row.link) ?? null, "ozon");
      });
    }
  }
}

let started = false;
export function startPriceChecks() {
  if (started || process.env.TWO_DEPLOYMENT_ENV !== "staging" || process.env.NODE_ENV !== "production") return;
  started = true;
  async function run() {
    try { await checkPrices(); }
    catch { console.error("Staging shopping price check failed."); }
    finally { setTimeout(run, 15 * 60_000).unref(); }
  }
  setTimeout(run, 30_000).unref();
}
