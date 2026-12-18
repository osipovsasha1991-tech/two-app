-- Existing child identities, dates, ACL defaults and legacy API stay intact.
ALTER TABLE couple_children
  ADD COLUMN relative_membership_id uuid,
  ADD COLUMN visibility text NOT NULL DEFAULT 'partner' CHECK (visibility IN ('private','partner')),
  ADD COLUMN reminders_enabled boolean NOT NULL DEFAULT true;
CREATE POLICY child_birthdays_visibility ON couple_children AS RESTRICTIVE
  USING (visibility='partner' OR created_by::text=current_setting('app.user_id',true))
  WITH CHECK (visibility='partner' OR created_by::text=current_setting('app.user_id',true));

CREATE TABLE close_birthdays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id uuid NOT NULL REFERENCES couples ON DELETE CASCADE,
  created_by uuid REFERENCES users ON DELETE SET NULL,
  -- A historical membership, deliberately not re-attached to a replacement member.
  relative_membership_id uuid,
  display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 80),
  relation text NOT NULL CHECK (relation IN ('mother','father','brother','sister','grandmother','grandfather','aunt','uncle','cousin','nephew','niece','friend_m','friend_f','other')),
  custom_label text CHECK (relation='other' AND char_length(custom_label)<=60 OR custom_label IS NULL),
  birth_day smallint NOT NULL, birth_month smallint NOT NULL,
  birth_year smallint CHECK (birth_year BETWEEN 1 AND 9999),
  CHECK (make_date(coalesce(birth_year,2000),birth_month,birth_day) IS NOT NULL),
  visibility text NOT NULL CHECK (visibility IN ('private','partner')),
  show_in_calendar boolean NOT NULL,
  reminders_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX close_birthdays_couple ON close_birthdays(couple_id);
ALTER TABLE close_birthdays ENABLE ROW LEVEL SECURITY;
ALTER TABLE close_birthdays FORCE ROW LEVEL SECURITY;
CREATE POLICY close_birthdays_scope ON close_birthdays FOR ALL
  USING (couple_id::text=current_setting('app.couple_id',true) AND
    created_by::text=current_setting('app.user_id',true))
  WITH CHECK (couple_id::text=current_setting('app.couple_id',true) AND
    created_by::text=current_setting('app.user_id',true));
CREATE POLICY close_birthdays_shared ON close_birthdays FOR SELECT
  USING (couple_id::text=current_setting('app.couple_id',true) AND visibility='partner'
    AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL);

CREATE TABLE birthday_operations (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  operation_id uuid NOT NULL, person_id uuid NOT NULL, fingerprint text NOT NULL,
  PRIMARY KEY (user_id, operation_id)
);
ALTER TABLE birthday_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE birthday_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY birthday_operation_owner ON birthday_operations
  USING (user_id::text=current_setting('app.user_id',true));

ALTER TABLE user_notification_settings ADD COLUMN partner_reminder_details boolean NOT NULL DEFAULT false;
-- Keep receipts beyond the lifetime of a push. No names, titles, URLs or subscription keys.
CREATE TABLE partner_reminder_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL, couple_id uuid NOT NULL REFERENCES couples ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  sender_join uuid NOT NULL, recipient_join uuid NOT NULL,
  event_id varchar(160) NOT NULL, occurrence_id varchar(160) NOT NULL,
  tag text NOT NULL UNIQUE, queued_at timestamptz NOT NULL, cancelled boolean NOT NULL DEFAULT false,
  CHECK (sender_id<>recipient_id AND sender_join<>recipient_join),
  UNIQUE(sender_id,request_id)
);
CREATE INDEX partner_reminder_cooldown ON partner_reminder_requests
  (couple_id,event_id,occurrence_id,sender_id,recipient_id,queued_at DESC);
ALTER TABLE partner_reminder_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE partner_reminder_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY partner_reminder_worker ON partner_reminder_requests
  USING (current_setting('app.notification_worker',true)='1');
CREATE POLICY partner_reminder_click ON partner_reminder_requests FOR SELECT
  USING (recipient_id::text=current_setting('app.user_id',true) AND couple_id::text=current_setting('app.couple_id',true));

ALTER TABLE notification_delivery_outbox
  DROP CONSTRAINT notification_delivery_outbox_kind_check,
  ADD CONSTRAINT notification_delivery_outbox_kind_check CHECK (kind IN
    ('event','birthday','anniversary','trip','task','message','push_test','partner_reminder')),
  ALTER COLUMN subscription_id DROP NOT NULL,
  ADD COLUMN partner_request_id uuid UNIQUE REFERENCES partner_reminder_requests ON DELETE CASCADE,
  ADD CONSTRAINT partner_reminder_shape CHECK (
    (kind='partner_reminder')=(subscription_id IS NULL) AND
    (kind='partner_reminder')=(partner_request_id IS NOT NULL));
CREATE TABLE partner_reminder_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES notification_delivery_outbox ON DELETE CASCADE,
  subscription_id uuid NOT NULL, session_id uuid NOT NULL,
  attempts smallint NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 8),
  next_attempt_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz, lease_token uuid,
  delivered_at timestamptz, dead_at timestamptz, last_status smallint,
  UNIQUE(task_id,subscription_id)
);
CREATE INDEX partner_reminder_due ON partner_reminder_devices(next_attempt_at,id)
  WHERE delivered_at IS NULL AND dead_at IS NULL;
ALTER TABLE partner_reminder_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE partner_reminder_devices FORCE ROW LEVEL SECURITY;
CREATE POLICY partner_device_worker ON partner_reminder_devices
  USING (current_setting('app.notification_worker',true)='1');

-- Invalidate pending work atomically for legacy writes as well. Never grant worker
-- visibility to the caller beyond this trigger. Keep delivered keys for deduplication.
CREATE POLICY birthday_trigger_select ON user_notifications FOR SELECT USING (
  pg_trigger_depth()>0 AND current_setting('app.notification_worker',true)='1'
  AND starts_with(dedupe_key,'automatic:auto-birthday-'));
CREATE POLICY birthday_trigger_delete ON user_notifications FOR DELETE USING (
  pg_trigger_depth()>0 AND current_setting('app.notification_worker',true)='1'
  AND starts_with(dedupe_key,'automatic:auto-birthday-'));
CREATE FUNCTION invalidate_birthday_jobs() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public AS $$
DECLARE prefix text := 'auto-birthday-'||OLD.id::text||'-';
        prior_worker text := current_setting('app.notification_worker',true);
        ignored text[] := ARRAY['updated_at','relative_membership_id','relation','custom_label'];
BEGIN
  -- Re-saving or changing only the relationship label must not reset a read
  -- notification, discard a pending delivery or invalidate an existing link.
  IF TG_OP='UPDATE' AND (to_jsonb(NEW)-ignored) IS NOT DISTINCT FROM (to_jsonb(OLD)-ignored) THEN
    RETURN NULL;
  END IF;
  PERFORM set_config('app.notification_worker','1',true);
  DELETE FROM public.user_notifications WHERE starts_with(dedupe_key,'automatic:'||prefix);
  DELETE FROM public.notification_delivery_outbox
    WHERE kind='birthday' AND starts_with(delivery_key,'automatic:'||prefix)
      AND delivered_at IS NULL AND dead_at IS NULL;
  UPDATE public.partner_reminder_requests SET cancelled=true
    WHERE couple_id=OLD.couple_id AND starts_with(event_id,prefix) AND NOT cancelled;
  DELETE FROM public.notification_delivery_outbox o USING public.partner_reminder_requests r
    WHERE o.partner_request_id=r.id AND r.couple_id=OLD.couple_id AND starts_with(r.event_id,prefix)
      AND o.delivered_at IS NULL;
  PERFORM set_config('app.notification_worker',coalesce(prior_worker,'0'),true);
  RETURN NULL;
END $$;
CREATE TRIGGER invalidate_child_jobs AFTER UPDATE OR DELETE ON couple_children
  FOR EACH ROW EXECUTE FUNCTION invalidate_birthday_jobs();
CREATE TRIGGER invalidate_close_jobs AFTER UPDATE OR DELETE ON close_birthdays
  FOR EACH ROW EXECUTE FUNCTION invalidate_birthday_jobs();
