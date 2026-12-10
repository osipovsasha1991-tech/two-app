-- Persist in-app reminders and user notification preferences; Web Push is a separate delivery layer.
CREATE TABLE IF NOT EXISTS user_notification_settings (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  events_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  birthdays_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  anniversaries_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  travel_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  tasks_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dedupe_key TEXT NOT NULL CHECK (char_length(dedupe_key) BETWEEN 1 AND 240),
  kind TEXT NOT NULL CHECK (kind IN ('event', 'birthday', 'anniversary', 'trip', 'task')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 180),
  body TEXT NOT NULL DEFAULT '' CHECK (char_length(body) <= 500),
  calendar_event_id UUID REFERENCES calendar_events(id) ON DELETE CASCADE,
  entry_id UUID REFERENCES couple_entries(id) ON DELETE CASCADE,
  target_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at TIMESTAMPTZ,
  UNIQUE (owner_user_id, dedupe_key),
  CHECK (calendar_event_id IS NULL OR entry_id IS NULL)
);

CREATE INDEX IF NOT EXISTS user_notifications_unread_idx
  ON user_notifications(owner_user_id, created_at DESC)
  WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS user_notifications_history_idx
  ON user_notifications(owner_user_id, created_at DESC);

ALTER TABLE user_notification_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_notification_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE user_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_notifications FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS two_notification_settings_owner ON user_notification_settings;
CREATE POLICY two_notification_settings_owner ON user_notification_settings FOR ALL
USING (user_id::text = NULLIF(current_setting('app.user_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
WITH CHECK (user_id::text = NULLIF(current_setting('app.user_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);

DROP POLICY IF EXISTS two_user_notifications_owner ON user_notifications;
CREATE POLICY two_user_notifications_owner ON user_notifications FOR ALL
USING (owner_user_id::text = NULLIF(current_setting('app.user_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
WITH CHECK (owner_user_id::text = NULLIF(current_setting('app.user_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
