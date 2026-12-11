/**
 * Drain one bounded transactional-outbox batch. Failed S3 deletes stay queued.
 * @param {{ query(sql: string, values?: unknown[]): Promise<{ rows: Array<{ object_key: string }> }> ; release(destroy?: boolean): void }} client
 * @param {{ deleteStoredImage(key: string): Promise<void> }} storage
 * @param {number} limit
 */
export async function processObjectDeletionBatch(client, storage, limit = 10) {
  let destroy = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.storage_worker', '1', true)");
    await client.query("SELECT two_enqueue_expired_photo_uploads()");
    const queued = await client.query(
      `SELECT object_key FROM object_storage_deletions
       WHERE next_attempt_at <= NOW()
       ORDER BY next_attempt_at, object_key LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [Math.max(1, Math.min(100, Math.trunc(limit)))]
    );
    let deleted = 0;
    let failed = 0;
    for (const { object_key: key } of queued.rows) {
      try {
        await storage.deleteStoredImage(key);
        await client.query("DELETE FROM object_storage_deletions WHERE object_key = $1", [key]);
        deleted += 1;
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
