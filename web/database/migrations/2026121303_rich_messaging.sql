ALTER TABLE messaging.conversations ADD COLUMN revision bigint NOT NULL DEFAULT 0;
ALTER TABLE messaging.messages
 ADD COLUMN reply_id uuid,
 ADD COLUMN version integer NOT NULL DEFAULT 1,
 ADD COLUMN changed bigint NOT NULL DEFAULT 0,
 ADD COLUMN deleted boolean NOT NULL DEFAULT false,
 ADD COLUMN has_files boolean NOT NULL DEFAULT false,
 ADD UNIQUE(conversation_id,id),
 ADD FOREIGN KEY(conversation_id,reply_id) REFERENCES messaging.messages(conversation_id,id);
CREATE INDEX chat_changes ON messaging.messages(conversation_id,changed) WHERE changed>0;
CREATE INDEX chat_replies ON messaging.messages(conversation_id,reply_id);
CREATE POLICY message_change ON messaging.messages FOR UPDATE
 USING (messaging.can_access(conversation_id,true))
 WITH CHECK (messaging.can_access(conversation_id,true));

-- Only the sender may change content. Other participants can bump the
-- synchronization watermark for a reaction, pin or personal hide.
CREATE FUNCTION messaging.guard_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.deleted OR ((NEW.sealed,NEW.version,NEW.deleted) IS DISTINCT FROM
    (OLD.sealed,OLD.version,OLD.deleted) AND OLD.sender_id<>messaging.actor())
    OR NEW.changed<=OLD.changed THEN RAISE EXCEPTION 'Invalid change'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER check_change BEFORE UPDATE ON messaging.messages
 FOR EACH ROW EXECUTE FUNCTION messaging.guard_change();

CREATE TABLE messaging.actions(
 conversation_id uuid NOT NULL, message_id uuid NOT NULL,
 actor uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('hide','reaction','pin')),
 symbol text NOT NULL DEFAULT '' CHECK(length(symbol)<=16),
 FOREIGN KEY(conversation_id,message_id) REFERENCES messaging.messages(conversation_id,id),
 PRIMARY KEY(message_id,kind,actor)
);
CREATE UNIQUE INDEX single_pin ON messaging.actions(message_id) WHERE kind='pin';
CREATE INDEX chat_actions ON messaging.actions(conversation_id,kind,message_id);
ALTER TABLE messaging.actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.actions FORCE ROW LEVEL SECURITY;
CREATE POLICY actions_read ON messaging.actions FOR SELECT USING (
 messaging.can_access(conversation_id,false) AND (kind<>'hide' OR actor=messaging.actor()));
CREATE POLICY actions_add ON messaging.actions FOR INSERT WITH CHECK (
 messaging.can_access(conversation_id,true) AND actor=messaging.actor());
CREATE POLICY actions_remove ON messaging.actions FOR DELETE USING (
 messaging.can_access(conversation_id,true) AND (kind='pin' OR actor=messaging.actor()
 OR EXISTS(SELECT FROM messaging.messages m WHERE m.id=message_id AND m.sender_id=messaging.actor() AND m.deleted)));

-- Upload session, final attachment and durable disposal job share one identity.
CREATE TABLE messaging.files(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid NOT NULL REFERENCES messaging.conversations(id),
 sender_id uuid NOT NULL, client_id uuid NOT NULL, message_id uuid, position smallint CHECK(position BETWEEN 0 AND 9),
 bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 8388608),
 metadata bytea NOT NULL, format smallint NOT NULL DEFAULT 1 CHECK(format=1),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','ready','linked','discard')),
 expires timestamptz DEFAULT now()+interval '1 hour', attempts integer NOT NULL DEFAULT 0,
 FOREIGN KEY(conversation_id,message_id) REFERENCES messaging.messages(conversation_id,id),
 CHECK((state='linked')=(expires IS NULL)),
 CHECK(state<>'linked' OR (message_id IS NOT NULL AND position IS NOT NULL)),
 UNIQUE(message_id,position)
);
CREATE INDEX files_cleanup ON messaging.files(expires) WHERE expires IS NOT NULL;
CREATE INDEX files_quota ON messaging.files(sender_id);
ALTER TABLE messaging.files ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.files FORCE ROW LEVEL SECURITY;
CREATE POLICY files_view ON messaging.files FOR SELECT USING (
 messaging.can_access(conversation_id,false) AND (sender_id=messaging.actor() OR state='linked' AND
 EXISTS(SELECT FROM messaging.messages m WHERE m.id=message_id AND NOT m.deleted AND NOT EXISTS
 (SELECT FROM messaging.actions a WHERE a.message_id=m.id AND a.kind='hide'))));
CREATE POLICY files_new ON messaging.files FOR INSERT WITH CHECK(
 sender_id=messaging.actor() AND messaging.can_access(conversation_id,true) AND state='pending');
CREATE POLICY files_write ON messaging.files FOR UPDATE USING(
 sender_id=messaging.actor() AND messaging.can_access(conversation_id,true))
 WITH CHECK(sender_id=messaging.actor() AND messaging.can_access(conversation_id,true));
CREATE POLICY files_cleanup ON messaging.files FOR ALL USING(
 current_setting('app.storage_worker',true)='1' AND expires<=now())
 WITH CHECK(current_setting('app.storage_worker',true)='1' AND expires IS NOT NULL);

DO $$
BEGIN
 IF current_database()='two_local_test' AND current_user='two_test_migrator' THEN
  GRANT SELECT,INSERT,DELETE ON messaging.actions,messaging.files TO two_test_runtime;
  GRANT UPDATE(state,expires,attempts,position,message_id,metadata,bytes) ON messaging.files TO two_test_runtime;
  GRANT UPDATE(revision) ON messaging.conversations TO two_test_runtime;
  GRANT UPDATE(changed,version,sealed,deleted) ON messaging.messages TO two_test_runtime;
 END IF;
END $$;
