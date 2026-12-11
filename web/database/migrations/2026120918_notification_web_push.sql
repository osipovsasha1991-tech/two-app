-- Add optional, user-owned Web Push subscriptions and a retryable delivery queue.
-- The public inbox remains usable when push credentials or a scheduler are absent.

ALTER TABLE user_notification_settings
  ADD COLUMN IF NOT EXISTS time_zone TEXT NOT NULL DEFAULT 'UTC',
  ADD COLUMN IF NOT EXISTS quiet_hours_start TIME,
  ADD COLUMN IF NOT EXISTS quiet_hours_end TIME;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.user_notification_settings'::regclass AND conname='user_notification_settings_time_zone_check') THEN
    ALTER TABLE user_notification_settings ADD CONSTRAINT user_notification_settings_time_zone_check CHECK (
      char_length(time_zone) BETWEEN 1 AND 100
      AND time_zone ~ '^[A-Za-z0-9._+-]+(/[A-Za-z0-9._+-]+)*$'
      AND position('..' IN time_zone) = 0
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.user_notification_settings'::regclass AND conname='user_notification_settings_quiet_hours_check') THEN
    ALTER TABLE user_notification_settings ADD CONSTRAINT user_notification_settings_quiet_hours_check CHECK (
      (quiet_hours_start IS NULL AND quiet_hours_end IS NULL)
      OR (quiet_hours_start IS NOT NULL AND quiet_hours_end IS NOT NULL AND quiet_hours_start <> quiet_hours_end)
    );
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS user_push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint_hash BYTEA NOT NULL CHECK (octet_length(endpoint_hash) = 32),
  encrypted_subscription BYTEA NOT NULL CHECK (octet_length(encrypted_subscription) BETWEEN 1 AND 8192),
  encryption_iv BYTEA NOT NULL CHECK (octet_length(encryption_iv) = 12),
  encryption_tag BYTEA NOT NULL CHECK (octet_length(encryption_tag) = 16),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, endpoint_hash),
  UNIQUE (user_id, id)
);

CREATE INDEX IF NOT EXISTS user_push_subscriptions_user_idx
  ON user_push_subscriptions(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS notification_user_queue (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_until TIMESTAMPTZ,
  lease_token UUID,
  failures SMALLINT NOT NULL DEFAULT 0 CHECK (failures BETWEEN 0 AND 12),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((lease_until IS NULL AND lease_token IS NULL) OR (lease_until IS NOT NULL AND lease_token IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS notification_user_queue_due_idx
  ON notification_user_queue(next_run_at, user_id)
  WHERE lease_until IS NULL;
CREATE INDEX IF NOT EXISTS notification_user_queue_lease_idx
  ON notification_user_queue(lease_until, user_id)
  WHERE lease_until IS NOT NULL;

CREATE TABLE IF NOT EXISTS notification_delivery_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subscription_id UUID NOT NULL,
  delivery_key TEXT NOT NULL CHECK (char_length(delivery_key) BETWEEN 1 AND 240),
  kind TEXT NOT NULL CHECK (kind IN ('event', 'birthday', 'anniversary', 'trip', 'task')),
  scheduled_at TIMESTAMPTZ NOT NULL,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 12),
  lease_until TIMESTAMPTZ,
  lease_token UUID,
  delivered_at TIMESTAMPTZ,
  dead_at TIMESTAMPTZ,
  last_status SMALLINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (user_id, subscription_id) REFERENCES user_push_subscriptions(user_id, id) ON DELETE CASCADE,
  UNIQUE (user_id, subscription_id, delivery_key),
  CHECK ((lease_until IS NULL AND lease_token IS NULL) OR (lease_until IS NOT NULL AND lease_token IS NOT NULL)),
  CHECK (delivered_at IS NULL OR dead_at IS NULL),
  CHECK (last_status IS NULL OR last_status BETWEEN 100 AND 599)
);

CREATE INDEX IF NOT EXISTS notification_delivery_outbox_due_idx
  ON notification_delivery_outbox(next_attempt_at, id)
  WHERE delivered_at IS NULL AND dead_at IS NULL;
CREATE INDEX IF NOT EXISTS notification_delivery_outbox_lease_idx
  ON notification_delivery_outbox(lease_until, id)
  WHERE delivered_at IS NULL AND dead_at IS NULL AND lease_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS notification_delivery_outbox_user_idx
  ON notification_delivery_outbox(user_id, created_at DESC);

ALTER TABLE user_push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_push_subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_user_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_user_queue FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_delivery_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_delivery_outbox FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS two_push_subscriptions_owner ON user_push_subscriptions;
CREATE POLICY two_push_subscriptions_owner ON user_push_subscriptions FOR ALL
  USING (user_id::text = NULLIF(current_setting('app.user_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (user_id::text = NULLIF(current_setting('app.user_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_push_subscriptions_worker ON user_push_subscriptions;
CREATE POLICY two_push_subscriptions_worker ON user_push_subscriptions FOR ALL
  USING (current_setting('app.notification_worker', true) = '1')
  WITH CHECK (current_setting('app.notification_worker', true) = '1');

DROP POLICY IF EXISTS two_notification_user_queue_worker ON notification_user_queue;
CREATE POLICY two_notification_user_queue_worker ON notification_user_queue FOR ALL
  USING (current_setting('app.notification_worker', true) = '1')
  WITH CHECK (current_setting('app.notification_worker', true) = '1');
DROP POLICY IF EXISTS two_notification_user_queue_self_insert ON notification_user_queue;
CREATE POLICY two_notification_user_queue_self_insert ON notification_user_queue FOR INSERT
  WITH CHECK (user_id::text = NULLIF(current_setting('app.user_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);

DROP POLICY IF EXISTS two_notification_delivery_outbox_worker ON notification_delivery_outbox;
CREATE POLICY two_notification_delivery_outbox_worker ON notification_delivery_outbox FOR ALL
  USING (current_setting('app.notification_worker', true) = '1')
  WITH CHECK (current_setting('app.notification_worker', true) = '1');
