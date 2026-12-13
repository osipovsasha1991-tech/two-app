-- Volatile default is evaluated separately for every existing membership.
ALTER TABLE public.couple_members ADD COLUMN membership_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE;
CREATE SCHEMA messaging;
REVOKE ALL ON SCHEMA messaging FROM PUBLIC;

CREATE FUNCTION messaging.actor() RETURNS uuid LANGUAGE sql STABLE
AS $$ SELECT nullif(current_setting('app.user_id',true),'')::uuid $$;

-- Two immutable seats for the only supported kind. No cascading FK to a live
-- couple/user: the original UUIDs are historical principals, never reassigned.
CREATE TABLE messaging.conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL DEFAULT 'couple' CHECK(kind='couple'),
  couple_id uuid NOT NULL,
  first_user uuid NOT NULL, second_user uuid NOT NULL,
  first_join uuid NOT NULL, second_join uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz,
  last_seq bigint NOT NULL DEFAULT 0 CHECK(last_seq>=0),
  CHECK(first_user < second_user AND first_join <> second_join),
  UNIQUE(first_join,second_join)
);
CREATE UNIQUE INDEX one_live_couple_chat ON messaging.conversations(couple_id) WHERE closed_at IS NULL;
CREATE INDEX first_chats ON messaging.conversations(first_user,created_at DESC,id);
CREATE INDEX second_chats ON messaging.conversations(second_user,created_at DESC,id);
ALTER TABLE messaging.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.conversations FORCE ROW LEVEL SECURITY;

CREATE FUNCTION messaging.current_pair(c messaging.conversations) RETURNS boolean
LANGUAGE sql STABLE AS $$
 SELECT c.kind='couple' AND c.closed_at IS NULL
 AND messaging.actor() IN (c.first_user,c.second_user)
 AND c.couple_id::text=current_setting('app.couple_id',true)
 AND EXISTS (SELECT FROM public.couple_members a JOIN public.couple_members b USING(couple_id)
   WHERE a.couple_id=c.couple_id AND a.user_id=c.first_user AND a.membership_id=c.first_join
     AND b.user_id=c.second_user AND b.membership_id=c.second_join)
$$;
CREATE POLICY chat_view ON messaging.conversations FOR SELECT USING (
  (closed_at IS NOT NULL AND messaging.actor() IN (first_user,second_user))
  OR messaging.current_pair(conversations));
CREATE POLICY chat_create ON messaging.conversations FOR INSERT WITH CHECK (
  messaging.current_pair(conversations) AND last_seq=0);
CREATE POLICY chat_advance ON messaging.conversations FOR UPDATE USING (messaging.current_pair(conversations))
  WITH CHECK (messaging.current_pair(conversations));

-- Only the table owner's trigger can close rows during cascades, including
-- deletion without a request GUC. No EXECUTE granted to application roles.
CREATE POLICY close_lookup ON messaging.conversations FOR SELECT USING
  (pg_trigger_depth()>0 AND current_user=pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid='messaging.conversations'::regclass)));
CREATE POLICY close_chat ON messaging.conversations FOR UPDATE USING
  (pg_trigger_depth()>0 AND current_user=pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid='messaging.conversations'::regclass)))
  WITH CHECK (pg_trigger_depth()>0 AND closed_at IS NOT NULL);
CREATE FUNCTION messaging.membership_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   NEW.membership_id:=gen_random_uuid();
   RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' THEN
   IF (NEW.membership_id,NEW.couple_id,NEW.user_id) IS DISTINCT FROM (OLD.membership_id,OLD.couple_id,OLD.user_id)
     THEN RAISE EXCEPTION 'Immutable membership'; END IF;
   RETURN NEW;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(OLD.couple_id::text,340));
 UPDATE messaging.conversations SET closed_at=clock_timestamp()
 WHERE couple_id=OLD.couple_id AND closed_at IS NULL AND OLD.membership_id IN (first_join,second_join);
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION messaging.membership_change() FROM PUBLIC;
CREATE TRIGGER messaging_membership BEFORE INSERT OR UPDATE OR DELETE ON public.couple_members
FOR EACH ROW EXECUTE FUNCTION messaging.membership_change();

CREATE FUNCTION messaging.can_access(chat uuid, live boolean) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS (SELECT FROM messaging.conversations c WHERE c.id=chat
   AND messaging.actor() IN (c.first_user,c.second_user) AND (NOT live OR c.closed_at IS NULL))
$$;

-- Sparse per-member state; the seats above are the sole source of authorization.
CREATE TABLE messaging.conversation_members (
 conversation_id uuid NOT NULL REFERENCES messaging.conversations(id), user_id uuid NOT NULL,
 delivered bigint NOT NULL DEFAULT 0, seen bigint NOT NULL DEFAULT 0,
 typing_until timestamptz, PRIMARY KEY(conversation_id,user_id), CHECK(seen>=0 AND delivered>=seen)
);
CREATE TABLE messaging.conversation_settings (
 conversation_id uuid NOT NULL REFERENCES messaging.conversations(id), user_id uuid NOT NULL,
 muted boolean NOT NULL DEFAULT false, hidden boolean NOT NULL DEFAULT false,
 PRIMARY KEY(conversation_id,user_id)
);
ALTER TABLE messaging.conversation_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.conversation_members FORCE ROW LEVEL SECURITY;
ALTER TABLE messaging.conversation_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.conversation_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY receipts_view ON messaging.conversation_members FOR SELECT USING (messaging.can_access(conversation_id,true));
CREATE POLICY receipts_self ON messaging.conversation_members FOR ALL USING (
 user_id=messaging.actor() AND messaging.can_access(conversation_id,true))
 WITH CHECK (user_id=messaging.actor() AND EXISTS(SELECT FROM messaging.conversations c
   WHERE c.id=conversation_id AND c.closed_at IS NULL AND delivered<=c.last_seq));
CREATE POLICY own_preferences ON messaging.conversation_settings FOR ALL USING (
 user_id=messaging.actor() AND messaging.can_access(conversation_id,false))
 WITH CHECK (user_id=messaging.actor() AND EXISTS(SELECT FROM messaging.conversations c
   WHERE c.id=conversation_id AND (c.closed_at IS NOT NULL OR NOT hidden)));
