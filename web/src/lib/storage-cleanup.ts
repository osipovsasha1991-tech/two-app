import { db } from "@/lib/db";
import { objectStorage } from "@/lib/object-storage";
import { processObjectDeletionBatch } from "@/lib/storage-cleanup-core.mjs";
import type { PoolClient } from "pg";

const OBJECT_KEY_PATTERN = /^(?:avatars|couples)\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

/** Record server-generated private keys in the same DB transaction as metadata deletion/replacement. */
export async function enqueueObjectDeletions(client: PoolClient, keys: string[]) {
  const uniqueKeys = [...new Set(keys)];
  if (uniqueKeys.some((key) => !OBJECT_KEY_PATTERN.test(key))) throw new Error("Invalid private object key.");
  if (!uniqueKeys.length) return;
  await client.query(
    `INSERT INTO object_storage_deletions (object_key)
     SELECT object_key FROM unnest($1::text[]) AS deletion_keys(object_key)
     ON CONFLICT (object_key) DO NOTHING`,
    [uniqueKeys]
  );
}

export async function processObjectDeletionQueue(limit = 10) {
  if (!objectStorage.isConfigured()) return { deleted: 0, failed: 0, unavailable: true };
  const client = await db.connect();
  const result = await processObjectDeletionBatch(client, objectStorage, limit);
  return { ...result, unavailable: false };
}
