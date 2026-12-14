-- Existing subscriptions are unbound until a device renews its authenticated session.
ALTER TABLE public.user_push_subscriptions ADD COLUMN session_id uuid REFERENCES public.sessions(id) ON DELETE CASCADE;
CREATE INDEX push_session_idx ON public.user_push_subscriptions(session_id);
CREATE INDEX push_device_idx ON public.user_push_subscriptions(endpoint_hash);
ALTER TABLE public.user_notification_settings
 ADD COLUMN messages_enabled boolean NOT NULL DEFAULT true,
 ADD COLUMN message_sounds boolean NOT NULL DEFAULT false;
ALTER TABLE messaging.conversation_settings ADD COLUMN muted_until timestamptz;
ALTER TABLE public.notification_delivery_outbox
 DROP CONSTRAINT notification_delivery_outbox_kind_check,
 ADD CONSTRAINT notification_delivery_outbox_kind_check CHECK (kind IN ('event','birthday','anniversary','trip','task','message','push_test'));
CREATE INDEX push_chat_due ON public.notification_delivery_outbox(next_attempt_at,id)
 WHERE kind IN ('message','push_test') AND delivered_at IS NULL AND dead_at IS NULL;
CREATE INDEX push_chat_expiry ON public.notification_delivery_outbox(created_at)
 WHERE kind IN ('message','push_test');
DO $$
BEGIN
 IF current_database()='two_local_test' AND current_user='two_test_migrator' THEN
  GRANT UPDATE(muted_until) ON messaging.conversation_settings TO two_test_runtime;
 END IF;
END $$;
