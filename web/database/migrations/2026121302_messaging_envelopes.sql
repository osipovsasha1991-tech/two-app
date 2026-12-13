CREATE TABLE messaging.conversation_keys (
 conversation_id uuid PRIMARY KEY REFERENCES messaging.conversations(id),
 format smallint NOT NULL DEFAULT 1 CHECK(format=1),
 kek_version integer NOT NULL CHECK(kek_version>=1),
 wrapped bytea NOT NULL CHECK(octet_length(wrapped)=60),
 UNIQUE (kek_version,wrapped)
);
CREATE UNIQUE INDEX unique_wrap_nonce ON messaging.conversation_keys(kek_version,substring(wrapped from 1 for 12));
CREATE TABLE messaging.messages (
 id uuid PRIMARY KEY, conversation_id uuid NOT NULL REFERENCES messaging.conversation_keys(conversation_id),
 sender_id uuid NOT NULL, client_message_id uuid NOT NULL, seq bigint NOT NULL CHECK(seq>0),
 format smallint NOT NULL DEFAULT 1 CHECK(format=1),
 sealed bytea NOT NULL CHECK(octet_length(sealed) BETWEEN 29 AND 32028),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(conversation_id,seq), UNIQUE(conversation_id,sender_id,client_message_id)
);
CREATE UNIQUE INDEX unique_message_nonce ON messaging.messages(conversation_id,substring(sealed from 1 for 12));
CREATE INDEX unread_range ON messaging.messages(conversation_id,sender_id,seq);
ALTER TABLE messaging.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.messages FORCE ROW LEVEL SECURITY;
ALTER TABLE messaging.conversation_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.conversation_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY key_read ON messaging.conversation_keys FOR SELECT USING (messaging.can_access(conversation_id,false));
CREATE POLICY key_create ON messaging.conversation_keys FOR INSERT WITH CHECK (messaging.can_access(conversation_id,true));
CREATE POLICY history ON messaging.messages FOR SELECT USING (messaging.can_access(conversation_id,false));
CREATE POLICY send ON messaging.messages FOR INSERT WITH CHECK (
 sender_id=messaging.actor() AND EXISTS(SELECT FROM messaging.conversations c WHERE c.id=conversation_id
   AND c.closed_at IS NULL AND c.last_seq=seq AND sender_id IN(c.first_user,c.second_user)));

-- Grant only to the fixed, disposable test runtime. Other deployments require
-- explicit provisioning for their actual role before enabling messaging.
DO $$
BEGIN
 IF current_database()='two_local_test' AND current_user='two_test_migrator' THEN
  GRANT USAGE ON SCHEMA messaging TO two_test_runtime;
  GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA messaging TO two_test_runtime;
  GRANT UPDATE(last_seq) ON messaging.conversations TO two_test_runtime;
  GRANT UPDATE(delivered,seen,typing_until) ON messaging.conversation_members TO two_test_runtime;
  GRANT UPDATE(hidden,muted) ON messaging.conversation_settings TO two_test_runtime;
 END IF;
END $$;
