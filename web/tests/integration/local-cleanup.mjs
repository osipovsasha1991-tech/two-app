import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { assertLocalIntegrationTestTarget, LOCAL_INTEGRATION_S3 } from "../../src/lib/local-integration-config-core.mjs";
import { processObjectDeletionBatch } from "../../src/lib/storage-cleanup-core.mjs";

// Called inside the disposable PostgreSQL fixture before its owner leaves.
export async function exerciseLocalCleanup(pool, user, couple, chat, setContext) {
  const env = process.env;
  assertLocalIntegrationTestTarget(env);
  const s3 = new S3Client({
    endpoint: LOCAL_INTEGRATION_S3.endpoint, region: LOCAL_INTEGRATION_S3.region,
    credentials: { accessKeyId: env.TWO_TEST_S3_ACCESS_KEY_ID, secretAccessKey: env.TWO_TEST_S3_SECRET_ACCESS_KEY },
    forcePathStyle: true, requestChecksumCalculation: "WHEN_REQUIRED",
  });
  const targets = new Set();
  const target = key => {
    assert.ok(targets.has(key), "Only synthetic fixture objects may be touched");
    return { Bucket: LOCAL_INTEGRATION_S3.bucket, Key: key };
  };
  const remove = key => s3.send(new DeleteObjectCommand(target(key)));
  const exists = async key => {
    try { await s3.send(new HeadObjectCommand(target(key))); return true; }
    catch (error) { if (error?.$metadata?.httpStatusCode === 404) return false; throw Error("RustFS HEAD failed"); }
  };
  const active = [`avatars/${user}/${randomUUID()}`, `couples/${couple}/${randomUUID()}`,
    `trips/${couple}/bookings/${randomUUID()}/${randomUUID()}`];
  const expired = `pending/couples/${couple}/${randomUUID()}`;
  const due = `couples/${couple}/${randomUUID()}`;
  const ids = ["pending","ready","discard","linked","fresh"].map(()=>randomUUID());
  const keys = id => ["thumb","body"].map(part=>`messaging/${id}/${part}`);
  const deleted = [expired, due, ...ids.slice(0,3).flatMap(keys)];
  const retained = [...active, ...ids.slice(3).flatMap(keys)];
  const setup = await pool.connect();
  try {
    await setup.query("BEGIN");
    await setContext(setup,user,couple,{owner:true});
    await setup.query("INSERT INTO object_storage_deletions(object_key) VALUES($1)",[due]);
    await setup.query(`INSERT INTO couple_photo_uploads(id,couple_id,user_id,pending_key,declared_type,visibility,expires_at)
      VALUES(gen_random_uuid(),$1,$2,$3,'image/png','shared',now()-interval '1 minute')`,[couple,user,expired]);
    for (const [i,id] of ids.entries()) {
      await setup.query(`INSERT INTO messaging.files(id,conversation_id,sender_id,client_id,bytes,metadata,expires)
        VALUES($1,$2,$3,gen_random_uuid(),1,'x',now()+$4::integer*interval '1 hour')`,[id,chat,user,i===4?1:-1]);
    }
    await setup.query("UPDATE messaging.files SET state='ready' WHERE id=$1",[ids[1]]);
    await setup.query("UPDATE messaging.files SET state='discard' WHERE id=$1",[ids[2]]);
    await setup.query(`UPDATE messaging.files SET state='linked',expires=NULL,position=0,
      message_id=(SELECT id FROM messaging.messages WHERE conversation_id=$2 AND seq=1) WHERE id=$1`,[ids[3],chat]);
    await setup.query("COMMIT");
  } catch(error) { await setup.query("ROLLBACK"); throw error; }
  finally { setup.release(); }

  const cleanup = async enabled => processObjectDeletionBatch(await pool.connect(),
    {deleteStoredImage:remove},10,enabled ? async id=>{ for(const k of keys(id)) await remove(k); } : undefined);
  try {
    for(const key of [...deleted,...retained]){
      targets.add(key);
      await s3.send(new PutObjectCommand({...target(key),Body:Buffer.from("x")}));
    }
    assert.deepEqual(await cleanup(false),{deleted:2,failed:0});
    for(const key of ids.flatMap(keys)) assert.ok(await exists(key));
    assert.deepEqual(await cleanup(true),{deleted:3,failed:0});
    for(const key of deleted) assert.equal(await exists(key),false);
    for(const key of retained) assert.ok(await exists(key));
    return async () => {
      try {
        assert.deepEqual(await cleanup(true),{deleted:0,failed:0});
        for(const key of retained) assert.ok(await exists(key),"archived and live objects must survive");
      } finally {
        for(const key of retained) await remove(key);
        s3.destroy();
      }
    };
  } catch(error) {
    for(const key of targets) await remove(key).catch(()=>{});
    s3.destroy();
    if (error instanceof assert.AssertionError) throw error;
    throw Error("Local storage cleanup fixture failed");
  }
}
