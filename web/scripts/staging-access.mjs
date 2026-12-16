// Match the existing Web 3.4.5 messenger contract. The historical GRANTs run only on two_local_test.
const updates = {
  conversations: ["last_seq", "revision"],
  conversation_members: ["delivered", "seen", "typing_until"],
  conversation_settings: ["hidden", "muted", "muted_until"],
  messages: ["changed", "version", "sealed", "deleted"],
  files: ["state", "expires", "attempts", "position", "message_id", "metadata", "bytes"],
  conversation_keys: [], actions: [],
};
const tables = Object.keys(updates);
const deletable = ["actions", "files"];

export function messagingRuntimeGrants(runtime) {
  if (!/^[a-z][a-z0-9_]{2,62}$/u.test(runtime) || runtime === "public") throw new Error("Invalid runtime role.");
  return [
    "USAGE ON SCHEMA messaging",
    ...tables.map(name => "SELECT, INSERT ON TABLE messaging." + name),
    ...deletable.map(name => "DELETE ON TABLE messaging." + name),
    ...tables.filter(name => updates[name].length).map(name => `UPDATE (${updates[name].join(", ")}) ON TABLE messaging.${name}`),
  ].map(spec => `GRANT ${spec} TO "${runtime}"`);
}

export async function inspectRuntimeAccess(client, runtime, migrator) {
  const fail = () => { throw Object.assign(new Error("Staging application privileges or forced RLS differ from the reviewed scope."), { safeDiagnosticCategory: "PERMISSIONS" }); };
  const privileges = await client.query(`
    SELECT has_schema_privilege($1,'public','USAGE') AND NOT has_schema_privilege($1,'public','CREATE')
      AND has_schema_privilege($1,'messaging','USAGE') AND NOT has_schema_privilege($1,'messaging','CREATE')
      AND (SELECT pg_get_userbyid(nspowner)=$2 FROM pg_namespace WHERE nspname='messaging')
      AND NOT has_table_privilege($1,'public.schema_migrations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND NOT has_any_column_privilege($1,'public.schema_migrations','SELECT,INSERT,UPDATE,REFERENCES')
      AND NOT has_schema_privilege($1,'two_staging_meta','USAGE,CREATE')
      AND has_function_privilege($1,'public.two_enqueue_expired_photo_uploads()','EXECUTE')
      AND has_function_privilege($1,'messaging.actor()','EXECUTE')
      AND has_function_privilege($1,'messaging.current_pair(messaging.conversations)','EXECUTE')
      AND has_function_privilege($1,'messaging.can_access(uuid,boolean)','EXECUTE')
      AND NOT has_function_privilege($1,'messaging.membership_change()','EXECUTE')
      AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname IN ('public','messaging') AND (
          (c.relkind='S' AND (NOT has_sequence_privilege($1,c.oid,'USAGE') OR has_sequence_privilege($1,c.oid,'UPDATE')))
          OR (c.relkind IN ('r','p') AND has_table_privilege($1,c.oid,'TRUNCATE,TRIGGER,REFERENCES'))))
      AS ok`, [runtime, migrator]);
  if (privileges.rows[0]?.ok !== true) fail();
  const result = await client.query(`
    SELECT c.relname, c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner)=$2
      AND has_table_privilege($1,c.oid,'SELECT') AND has_table_privilege($1,c.oid,'INSERT')
      AND NOT has_table_privilege($1,c.oid,'UPDATE')
      AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid) AS ok,
      has_table_privilege($1,c.oid,'DELETE') AS can_delete,
      ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
            AND has_column_privilege($1,c.oid,a.attnum,'UPDATE')) AS writable
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='messaging' AND c.relkind IN ('r','p')`, [runtime, migrator]);
  if (result.rowCount !== tables.length) fail();
  for (const name of tables) {
    const row = result.rows.find(item => item.relname === name);
    if (!row?.ok || row.can_delete !== deletable.includes(name) ||
        row.writable.sort().join(",") !== [...updates[name]].sort().join(",")) fail();
  }
  return { messagingTablesVerified: result.rowCount };
}
