/**
 * Drain one bounded transactional-outbox batch. Failed S3 deletes stay queued.
 * @param {import("pg").PoolClient} client
 * @param {{ deleteStoredImage(key: string): Promise<void> }} storage
 * @param {number} limit
 * @param {((id: string) => Promise<void>) | undefined} deleteChatFile
 */
export async function processObjectDeletionBatch(client, storage, limit = 10, deleteChatFile = undefined) {
  let destroy = false;
  try {
    await client.query("BEGIN");
    // Both queues share the transaction lock, including after an HTTP disconnect.
    const busy = await client.query("SELECT 1 WHERE NOT pg_try_advisory_xact_lock(341, 300)");
    if (busy.rows.length) {
      await client.query("ROLLBACK");
      return { busy: true, deleted: 0, failed: 0 };
    }
    const size = Math.max(1, Math.min(10, Math.trunc(limit)));
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SELECT set_config('app.storage_worker', '1', true)");
    // Atomically transfer only expired pending keys, never promoted originals.
    await client.query(`WITH expired AS (
      DELETE FROM couple_photo_uploads WHERE id IN (
        SELECT id FROM couple_photo_uploads WHERE expires_at < NOW() ORDER BY expires_at,id LIMIT $1
      ) AND expires_at < NOW() RETURNING pending_key
    ) INSERT INTO object_storage_deletions(object_key)
      SELECT pending_key FROM expired WHERE pending_key LIKE 'pending/couples/%'
      ON CONFLICT DO NOTHING`, [size]);
    const queued = await client.query(
      `SELECT object_key FROM object_storage_deletions
       WHERE next_attempt_at <= NOW() AND NOT EXISTS (
         SELECT FROM couple_photo_uploads WHERE pending_key=object_key AND expires_at >= NOW()
       )
       ORDER BY next_attempt_at, object_key LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [size]
    );
    // Reserve time for a final pair of 20s S3 operations and transaction cleanup.
    const deadline = performance.now() + 60_000;
    let deleted = 0;
    let failed = 0;
    for (const { object_key: key } of queued.rows) {
      if (performance.now() >= deadline) break;
      try {
        await storage.deleteStoredImage(key);
      } catch {
        await client.query(
          `UPDATE object_storage_deletions
           SET attempts = attempts + 1,
               last_attempt_at = NOW(),
               next_attempt_at = NOW() + LEAST(INTERVAL '1 hour', INTERVAL '15 seconds' * power(2, LEAST(attempts, 8)))
           WHERE object_key = $1`,
          [key]
        );
        failed += 1;
        continue;
      }
      await client.query("DELETE FROM object_storage_deletions WHERE object_key = $1", [key]);
      deleted += 1;
    }
    if (deleteChatFile) {
      const { rows } = await client.query(`SELECT id FROM messaging.files
        WHERE expires <= NOW() AND state IN ('pending','ready','discard')
        ORDER BY expires,id LIMIT $1 FOR UPDATE SKIP LOCKED`, [size]);
      for (const { id } of rows) {
        if (performance.now() >= deadline) break;
        try {
          await deleteChatFile(id);
        } catch {
          await client.query(`UPDATE messaging.files SET attempts=attempts+1,
            expires=NOW()+interval '30 seconds'*power(2,least(attempts,7)) WHERE id=$1`, [id]);
          failed++;
          continue;
        }
        await client.query("DELETE FROM messaging.files WHERE id=$1", [id]);
        deleted++;
      }
    }
    await client.query("COMMIT");
    return { deleted, failed };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { destroy = true; }
    throw error;
  } finally {
    client.release(destroy);
  }
}
