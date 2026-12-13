import { db } from "@/lib/db";
import { chatObject,objectStorage } from "@/lib/object-storage";
import { processObjectDeletionBatch } from "@/lib/storage-cleanup-core.mjs";
import type { PoolClient } from "pg";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const OBJECT_KEY_PATTERN = new RegExp(`^(?:avatars/${UUID}/${UUID}|wishlists/${UUID}/${UUID}|couples/${UUID}/${UUID}|couples/${UUID}/thumbnails/${UUID}\\.webp|pending/couples/${UUID}/${UUID}|trips/${UUID}/bookings/${UUID}/${UUID})$`, "iu");

/** Record server-generated private keys in the same DB transaction as metadata deletion/replacement. */
export async function enqueueObjectDeletions(client: PoolClient, keys: string[], delaySeconds = 0) {
  const uniqueKeys = [...new Set(keys)];
  if (uniqueKeys.some((key) => !OBJECT_KEY_PATTERN.test(key))) throw new Error("Invalid private object key.");
  if (!Number.isInteger(delaySeconds) || delaySeconds < 0 || delaySeconds > 86400) throw new Error("Invalid object deletion delay.");
  if (!uniqueKeys.length) return;
  await client.query(
    `INSERT INTO object_storage_deletions (object_key, next_attempt_at)
     SELECT object_key, NOW() + ($2::integer * INTERVAL '1 second') FROM unnest($1::text[]) AS deletion_keys(object_key)
     ON CONFLICT DO NOTHING`,
    [uniqueKeys, delaySeconds]
  );
}

export async function processObjectDeletionQueue(limit = 10) {
  if (!objectStorage.isConfigured()) return { deleted: 0, failed: 0, unavailable: true };
  const client = await db.connect();
  const result = await processObjectDeletionBatch(client, objectStorage, limit);
  if(process.env.TWO_MESSAGING_ENABLED==="1"){
    const worker=await db.connect();
    try{
      await worker.query("BEGIN");
      await worker.query("SELECT set_config('app.storage_worker','1',true)");
      const {rows}=await worker.query("SELECT id FROM messaging.files WHERE expires<=now() ORDER BY expires LIMIT $1 FOR UPDATE SKIP LOCKED",[Math.min(limit,10)]);
      for(const row of rows){
        try{
          await chatObject(row.id,true,null);
          await chatObject(row.id,false,null);
        }catch{
          await worker.query("UPDATE messaging.files SET attempts=attempts+1,expires=now()+interval '30 seconds'*power(2,least(attempts,7)) WHERE id=$1",[row.id]);
          result.failed++;
          continue;
        }
        await worker.query("DELETE FROM messaging.files WHERE id=$1",[row.id]);
        result.deleted++;
      }
      await worker.query("COMMIT");
    }catch(error){await worker.query("ROLLBACK");throw error;}
    finally{worker.release();}
  }
  return { ...result, unavailable: false };
}
