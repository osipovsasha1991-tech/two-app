import { createHash, randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { assertExplicitProductionReadOnlyPreflightTarget } from "./db-target-guard.mjs";
import { validateProductionSchedulerConfig } from "./production-supervisor.mjs";
import { keyring, wrap, unwrap } from "../src/lib/messaging/crypto.mjs";

const pushHash="10b0e275f3be9a954867ed753837babe63388507af2f488dec9276cdc902cd51";
const hashes = [
  "6de33bc1535dc34a3d8f8ccc10ed714be16f03959eefa1cfc1b5748b0d61a1db",
  "6563acbd56e8860af5cde14d341430be5971b0767741881b0183ba828e6253dc",
  "3f654f17dad25131da8d99e14b66c7b73d5ef5b5cd624ac0ac7a6e199e5d5476",
];
function check(ok, stage) {
  if (!ok) throw new Error(stage);
}
export async function releaseFiles() {
  const dir = new URL("../database/migrations/", import.meta.url);
  const files = (await readdir(dir)).filter(f => f.endsWith(".sql")).sort();
  return verifyMessengerQueue(files);
}
// The old release script applies the whole directory. Never let it silently
// approve a later migration when asked for the 29 -> 30 transition.
export async function verifyMessengerQueue(files) {
  const dir = new URL("../database/migrations/", import.meta.url);
  check(files.length === 30, "queue");
  for (const [i, file] of files.slice(26,29).entries()) {
    const sql = await readFile(new URL(file, dir), "utf8");
    check(file.startsWith("202612130"+(i+1)+"_") &&
      createHash("sha256").update(sql.replaceAll("\r\n","\n")).digest("hex") === hashes[i], "migration checksum");
  }
  check(files[29]==="2026121401_messenger_push.sql" && createHash("sha256").update((await readFile(new URL(files[29],dir),"utf8")).replaceAll("\r\n","\n")).digest("hex")===pushHash,"push checksum");
  return files;
}
export function checkKeys(env) {
  const ring = keyring(env);
  check(String(ring.version) === env.TWO_MESSAGING_KEY_VERSION, "version");
  const keys = new Set();
  for (const v of [...Object.keys(JSON.parse(env.TWO_MESSAGING_OLD_KEYS ?? "{}")), String(ring.version)]) {
    check(/^[1-9]\d*$/.test(v) && Number(v)<=ring.version, "old version");
    const key = ring.get(Number(v)).toString("base64url");
    check(!keys.has(key) && new Set(key).size>=12, "invalid or reused key");
    keys.add(key);
    const dek = randomBytes(32);
    check(unwrap(ring,"probe",Number(v),wrap({...ring,version:Number(v)},"probe",dek)).equals(dek), "AES");
  }
}
export function checkLedger(files, rows, phase) {
  check(["before","after","rollback"].includes(phase),"phase");
  const count = phase==="before" ? 29 : 30;
  check(files.length===30 && rows.length===count && rows.every((r,i)=>r.version===files[i]), "ledger");
}
const updates = {
  conversations:"last_seq revision", conversation_members:"delivered seen typing_until",
  conversation_settings:"hidden muted", conversation_keys:"", messages:"changed version sealed deleted",
  actions:"", files:"state expires attempts position message_id metadata bytes"
};
export async function inspect(client, files, phase, database, user, log=console.info) {
  let stage;
  async function one(name, sql, args=[]) {
    stage=name;
    const {rows}=await client.query(sql,args);
    check(rows.length===1 && rows[0].ok, stage);
    log("PASS "+stage);
  }
  await client.query("BEGIN READ ONLY");
  try {
    await one("identity/TLS/RLS", `SELECT current_database()=$1 AND current_user=$2
      AND current_setting('transaction_read_only')='on' AND current_setting('row_security')='on'
      AND NOT rolsuper AND NOT rolbypassrls AND (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid())
      AND has_table_privilege('public.couple_members','SELECT')
      AND has_function_privilege('pg_catalog.pg_advisory_xact_lock(bigint)','EXECUTE')
      AND has_function_privilege('pg_catalog.hashtextextended(text,bigint)','EXECUTE')
      AND has_function_privilege('pg_catalog.gen_random_uuid()','EXECUTE') AS ok
      FROM pg_roles WHERE rolname=current_user`,[database,user]);
    stage="ledger";
    checkLedger(files,(await client.query("SELECT version FROM public.schema_migrations ORDER BY version")).rows,phase);
    log("PASS ledger "+(phase==="before"?"29, pending 2026121401":"30"));
    if(phase==="before") {
      await one("migration permissions",`SELECT count(*)=4 AND bool_and(pg_has_role(relowner,'USAGE')) AND has_table_privilege('public.sessions','REFERENCES') AS ok
        FROM pg_class WHERE oid IN ('public.user_notification_settings'::regclass,'public.user_push_subscriptions'::regclass,
        'public.notification_delivery_outbox'::regclass,'messaging.conversation_settings'::regclass)`);
      await one("no partial installation",`SELECT EXISTS(SELECT FROM pg_constraint WHERE
        conrelid='public.notification_delivery_outbox'::regclass AND conname='notification_delivery_outbox_kind_check'
        AND contype='c' AND convalidated) AND NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid IN
        ('public.user_notification_settings'::regclass,'public.user_push_subscriptions'::regclass,'messaging.conversation_settings'::regclass)
        AND attname IN ('messages_enabled','message_sounds','session_id','muted_until') AND NOT attisdropped) AS ok`);
    } else {
      await one("membership push",`SELECT has_column_privilege('messaging.conversation_settings','muted_until','UPDATE')
        AND has_column_privilege('public.user_push_subscriptions','session_id','UPDATE')
        AND has_column_privilege('public.user_notification_settings','messages_enabled','UPDATE')
        AND has_column_privilege('public.user_notification_settings','message_sounds','UPDATE')
        AND to_regclass('public.push_chat_due') IS NOT NULL
        AND to_regclass('public.push_chat_expiry') IS NOT NULL
        AND EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.user_push_subscriptions'::regclass
          AND confrelid='public.sessions'::regclass AND confdeltype='c' AND convalidated
          AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.user_push_subscriptions'::regclass AND attname='session_id')]) AS ok`);
      if(phase==="rollback"){
        await one("outbox visibility",`SELECT set_config('app.notification_worker','1',true)='1'
          AND EXISTS(SELECT FROM pg_policies WHERE schemaname='public' AND tablename='notification_delivery_outbox'
            AND policyname='two_notification_delivery_outbox_worker' AND cmd='ALL'
            AND qual LIKE '%app.notification_worker%') AS ok`);
        await one("legacy worker compatibility",`SELECT NOT EXISTS(SELECT FROM public.notification_delivery_outbox
          WHERE kind IN ('message','push_test') AND dead_at IS NULL AND delivered_at IS NULL) AS ok`);
      }
    }
    await one("membership",`SELECT has_schema_privilege('messaging','USAGE') AND
      EXISTS(SELECT FROM pg_attribute a JOIN pg_constraint c ON c.conrelid=a.attrelid AND c.conkey=ARRAY[a.attnum]
        WHERE a.attrelid='public.couple_members'::regclass AND a.attname='membership_id'
        AND a.attnotnull AND a.atttypid='uuid'::regtype AND c.contype='u' AND c.convalidated)
      AND (SELECT count(*)=2 FROM pg_trigger WHERE tgenabled IN ('O','A') AND
        ((tgrelid='public.couple_members'::regclass AND tgname='messaging_membership' AND tgfoid='messaging.membership_change()'::regprocedure)
        OR (tgrelid='messaging.messages'::regclass AND tgname='check_change' AND tgfoid='messaging.guard_change()'::regprocedure)))
      AND has_function_privilege('messaging.actor()','EXECUTE')
      AND has_function_privilege('messaging.current_pair(messaging.conversations)','EXECUTE')
      AND has_function_privilege('messaging.can_access(uuid,boolean)','EXECUTE') AS ok`);
    for(const [table,cols] of Object.entries(updates)) {
      await one(table,`SELECT relrowsecurity AND relforcerowsecurity AND row_security_active(oid)
        AND has_table_privilege(oid,'SELECT') AND has_table_privilege(oid,'INSERT')
        AND (relname NOT IN ('actions','files') OR has_table_privilege(oid,'DELETE'))
        AND NOT EXISTS(SELECT FROM unnest($2::text[]) col WHERE NOT has_column_privilege(c.oid,col,'UPDATE'))
        AND NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid=c.oid AND NOT convalidated)
        AND NOT EXISTS(SELECT FROM pg_index WHERE indrelid=c.oid AND NOT indisvalid)
        AND EXISTS(SELECT FROM pg_index WHERE indrelid=c.oid AND indisprimary)
        AS ok FROM pg_class c WHERE oid=$1::regclass`,["messaging."+table,cols?cols.split(" "):[]]);
    }
    await one("policies/indexes",`SELECT
      (SELECT count(*)=20 FROM pg_policies WHERE schemaname='messaging' AND policyname=ANY($1::text[]))
      AND (SELECT count(*)=12 FROM pg_indexes WHERE schemaname='messaging' AND indexname=ANY($2::text[])) AS ok`,
      ["chat_view chat_create chat_advance close_lookup close_chat receipts_view receipts_self own_preferences key_read key_create history send message_change actions_read actions_add actions_remove files_view files_new files_write files_cleanup".split(" "),
       "one_live_couple_chat first_chats second_chats unique_wrap_nonce unique_message_nonce unread_range chat_changes chat_replies single_pin chat_actions files_cleanup files_quota".split(" ")]);
  } catch {
    throw Error(stage);
  } finally { await client.query("ROLLBACK"); }
}

async function run(env,phase) {
  let stage="guard";
  try {
    check(process.argv.length===3 && ["config","before","after","rollback","s3"].includes(phase),stage);
    const target=assertExplicitProductionReadOnlyPreflightTarget(env);
    check(!env.ALLOW_PRODUCTION_MIGRATIONS && !env.ALLOW_PRODUCTION_MIGRATION_ONCE &&
      (!env.TWO_DEPLOYMENT_ENV || env.TWO_DEPLOYMENT_ENV==="production") &&
      env.TWO_MESSAGING_ENABLED==="1" && (env.TWO_MESSENGER_PUSH_ENABLED??"0")==="0" &&
      env.TWO_STORAGE_CLEANUP_ENABLED==="0" && env.DB_USER && env.DB_PASSWORD && !env.TWO_LOCAL_PUSH_TRANSPORT,stage);
    stage="worker configuration";
    validateProductionSchedulerConfig(env);
    check(/^\S+$/.test(env.STORAGE_CLEANUP_SECRET??"") && Buffer.byteLength(env.STORAGE_CLEANUP_SECRET)>=32,stage);
    stage="keyring/AES";
    checkKeys(env);
    stage="storage configuration";
    check(env.S3_ENDPOINT==="https://s3.twcstorage.ru" && env.S3_REGION==="ru-1" && env.S3_BUCKET==="two-photos"
      && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY,stage);
    stage="migration files";
    const files=await releaseFiles();
    console.info("PASS configuration, AES, release files");
    if(phase==="config") return;
    if(phase==="s3") {
      stage="HeadBucket";
      const s3=new S3Client({endpoint:env.S3_ENDPOINT,region:env.S3_REGION,forcePathStyle:true,maxAttempts:1,
        credentials:{accessKeyId:env.S3_ACCESS_KEY_ID,secretAccessKey:env.S3_SECRET_ACCESS_KEY}});
      try {
        await s3.send(new HeadBucketCommand({Bucket:env.S3_BUCKET}),{abortSignal:AbortSignal.timeout(8000)});
        console.info("PASS HeadBucket only");
      } finally {s3.destroy();}
      return;
    }
    stage="database connection";
    const client=new Client({...target,user:env.DB_USER,password:env.DB_PASSWORD,
      ssl:{ca:await readFile(new URL("../certs/root.crt",import.meta.url),"utf8"),rejectUnauthorized:true},
      connectionTimeoutMillis:5000,statement_timeout:8000,query_timeout:10000});
    try {
      await client.connect();
      stage="transaction";
      await inspect(client,files,phase,target.database,env.DB_USER,line=>console.info(line));
      console.info("PASS rollback");
    } catch(error) {
      if(["identity/TLS/RLS","ledger","migration permissions","no partial installation","membership","membership push","outbox visibility","legacy worker compatibility","policies/indexes",...Object.keys(updates)].includes(error?.message)) stage=error.message;
      throw Error();
    } finally { await client.end(); }
  } catch {
    console.error("FAIL "+stage+"; stop release. Details suppressed.");
    process.exitCode=1;
  }
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await run(process.env,process.argv[2]);
