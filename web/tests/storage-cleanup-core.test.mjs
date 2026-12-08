import assert from "node:assert/strict";
import test from "node:test";
import { processObjectDeletionBatch } from "../src/lib/storage-cleanup-core.mjs";

function clientHarness({ failRollback = false } = {}) {
  const calls = [];
  return {
    calls,
    released: undefined,
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.startsWith("SELECT object_key FROM object_storage_deletions")) return { rows: [{ object_key: "couples/one/photo-a" }, { object_key: "couples/one/photo-b" }] };
      if (sql === "ROLLBACK" && failRollback) throw new Error("rollback failed");
      return { rows: [], rowCount: 1 };
    },
    release(destroy) { this.released = Boolean(destroy); },
  };
}

test("cleanup worker claims with SKIP LOCKED, retries failures with backoff, and continues the batch", async () => {
  const client = clientHarness();
  const attempted = [];
  const result = await processObjectDeletionBatch(client, {
    async deleteStoredImage(key) { attempted.push(key); if (key.endsWith("photo-a")) throw new Error("temporary S3 failure"); },
  }, 1000);

  assert.deepEqual(result, { deleted: 1, failed: 1 });
  assert.deepEqual(attempted, ["couples/one/photo-a", "couples/one/photo-b"]);
  assert.match(client.calls.find((call) => call.sql.startsWith("SELECT object_key"))?.sql ?? "", /FOR UPDATE SKIP LOCKED/u);
  assert.match(client.calls.find((call) => call.sql.startsWith("UPDATE object_storage_deletions"))?.sql ?? "", /LEAST\(INTERVAL '1 hour'/u);
  assert.ok(client.calls.some((call) => call.sql === "COMMIT"));
  assert.equal(client.released, false);
});

test("a failed rollback destroys the database connection", async () => {
  const client = clientHarness({ failRollback: true });
  client.query = async (sql, values) => {
    client.calls.push({ sql, values });
    if (sql === "BEGIN") return { rows: [] };
    if (sql.startsWith("SELECT object_key")) throw new Error("query failure");
    if (sql === "ROLLBACK") throw new Error("rollback failure");
    return { rows: [] };
  };
  await assert.rejects(processObjectDeletionBatch(client, { async deleteStoredImage() {} }), /query failure/u);
  assert.equal(client.released, true);
});
