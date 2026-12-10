CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Пользователи TWO
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    email_verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique
ON users (LOWER(email));

-- Личные профили
CREATE TABLE IF NOT EXISTS profiles (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    display_name TEXT,
    avatar_url TEXT,
    avatar_key TEXT,
    birthday DATE,
    birthday_visibility TEXT NOT NULL DEFAULT 'partner' CONSTRAINT profiles_birthday_visibility_allowed CHECK (birthday_visibility IN ('private', 'partner')),
    gender TEXT,
    city TEXT,
    CONSTRAINT profiles_gender_allowed CHECK (gender IS NULL OR gender IN ('woman', 'man', 'non_binary', 'unspecified')),
    CONSTRAINT profiles_city_length CHECK (city IS NULL OR char_length(city) <= 120),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS birthday_visibility TEXT NOT NULL DEFAULT 'partner';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_birthday_visibility_allowed' AND conrelid = 'public.profiles'::regclass) THEN
    ALTER TABLE profiles ADD CONSTRAINT profiles_birthday_visibility_allowed CHECK (birthday_visibility IN ('private', 'partner'));
  END IF;
END $$;

-- Общие пространства пары
CREATE TABLE IF NOT EXISTS couples (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL DEFAULT 'Our TWO',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Участники пары: максимум два человека
CREATE TABLE IF NOT EXISTS couple_members (
    couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member'
        CHECK (role IN ('owner', 'member')),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (couple_id, user_id)
);

CREATE INDEX IF NOT EXISTS couple_members_user_id_idx
ON couple_members(user_id);

-- Приглашения в пару
CREATE TABLE IF NOT EXISTS couple_invites (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL UNIQUE,
    link_token_hash TEXT,
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    redeemed_by UUID REFERENCES users(id) ON DELETE SET NULL,
    redeemed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS couple_invites_link_token_hash_unique
ON couple_invites (link_token_hash) WHERE link_token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS rate_limits (
    key_hash TEXT PRIMARY KEY,
    window_started_at TIMESTAMPTZ NOT NULL,
    hits INTEGER NOT NULL CHECK (hits > 0)
);

CREATE OR REPLACE FUNCTION enforce_couple_member_limit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    affected_couple UUID;
    member_count INTEGER;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.couple_id IS NOT DISTINCT FROM OLD.couple_id THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        FOR affected_couple IN
            SELECT id FROM couples WHERE id IN (OLD.couple_id, NEW.couple_id) ORDER BY id FOR UPDATE
        LOOP
            NULL;
        END LOOP;
    ELSE
        PERFORM 1 FROM couples WHERE id = NEW.couple_id FOR UPDATE;
    END IF;

    SELECT count(*) INTO member_count FROM couple_members WHERE couple_id = NEW.couple_id;
    IF member_count >= 2 THEN
        RAISE EXCEPTION 'A TWO space can have at most two members' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS couple_members_limit ON couple_members;
CREATE TRIGGER couple_members_limit
BEFORE INSERT OR UPDATE OF couple_id ON couple_members
FOR EACH ROW EXECUTE FUNCTION enforce_couple_member_limit();

-- Сессии пользователей
CREATE TABLE IF NOT EXISTS sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS sessions_user_id_idx
ON sessions(user_id);

-- Токены подтверждения почты
CREATE TABLE IF NOT EXISTS email_verification_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Токены восстановления пароля
CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS password_reset_tokens_user_id_idx
ON password_reset_tokens(user_id);

-- Совместные записи пространства: планы, коллекция, заметки, цели, привычки.
CREATE TABLE IF NOT EXISTS couple_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('plan', 'memory', 'collection', 'note', 'goal', 'habit')),
    title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
    body TEXT NOT NULL DEFAULT '' CHECK (char_length(body) <= 10000),
    url TEXT CHECK (url IS NULL OR char_length(url) <= 2048),
    starts_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    collection_category TEXT,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    calendar_event_id UUID,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS couple_entries_couple_kind_created_idx
ON couple_entries (couple_id, kind, created_at DESC);

CREATE INDEX IF NOT EXISTS couple_entries_couple_plan_date_idx
ON couple_entries (couple_id, starts_at)
WHERE kind = 'plan' AND starts_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS couple_photos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    entry_id UUID REFERENCES couple_entries(id) ON DELETE SET NULL,
    object_key TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
    byte_size BIGINT NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
    caption TEXT NOT NULL DEFAULT '' CHECK (char_length(caption) <= 500),
    taken_at TIMESTAMPTZ,
    is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS couple_photos_couple_created_idx
ON couple_photos (couple_id, created_at DESC);

CREATE INDEX IF NOT EXISTS couple_photos_entry_idx
ON couple_photos (entry_id) WHERE entry_id IS NOT NULL;

-- Transactional outbox: PostgreSQL changes are committed before retryable S3 cleanup.
CREATE TABLE IF NOT EXISTS object_storage_deletions (
    object_key TEXT PRIMARY KEY CHECK (object_key LIKE 'avatars/%' OR object_key LIKE 'couples/%' OR object_key LIKE 'wishlists/%'),
    enqueued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_attempt_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS object_storage_deletions_retry_idx
ON object_storage_deletions (next_attempt_at, object_key);

CREATE TABLE IF NOT EXISTS user_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_key TEXT NOT NULL CHECK (char_length(category_key) BETWEEN 1 AND 64),
  category_label TEXT NOT NULL CHECK (char_length(category_label) BETWEEN 1 AND 100),
  answer TEXT NOT NULL CHECK (char_length(answer) BETWEEN 1 AND 1000),
  visibility TEXT NOT NULL DEFAULT 'partner' CHECK (visibility IN ('private', 'partner')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS user_preferences_owner_idx ON user_preferences(user_id, category_key, created_at);

CREATE TABLE IF NOT EXISTS wishlist_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 180), url TEXT CHECK (url IS NULL OR char_length(url) <= 2048),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 3000),
  image_key TEXT CHECK (image_key IS NULL OR image_key ~ ('^wishlists/' || owner_user_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')),
  price NUMERIC(12,2) CHECK (price IS NULL OR price >= 0), currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency ~ '^[A-Z]{3}$'),
  priority SMALLINT NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3), category TEXT NOT NULL DEFAULT 'other' CHECK (char_length(category) <= 60),
  status TEXT NOT NULL DEFAULT 'want' CHECK (status IN ('want', 'received', 'archived')),
  visibility TEXT NOT NULL DEFAULT 'partner' CHECK (visibility IN ('private', 'partner')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS wishlist_items_owner_created_idx ON wishlist_items(owner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS wishlist_surprises (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), wishlist_item_id UUID NOT NULL REFERENCES wishlist_items(id) ON DELETE CASCADE,
  planner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (wishlist_item_id, planner_user_id)
);
CREATE INDEX IF NOT EXISTS wishlist_surprises_planner_idx ON wishlist_surprises(planner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS relationship_dates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('relationship_start', 'first_kiss', 'first_sex', 'wedding', 'custom')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120), event_date DATE NOT NULL,
  show_in_calendar BOOLEAN NOT NULL DEFAULT TRUE, show_on_home BOOLEAN NOT NULL DEFAULT TRUE,
  sensitive BOOLEAN NOT NULL DEFAULT FALSE, created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS relationship_dates_couple_date_idx ON relationship_dates(couple_id, event_date);
CREATE UNIQUE INDEX IF NOT EXISTS relationship_dates_unique_standard_kind_idx ON relationship_dates(couple_id, kind) WHERE kind <> 'custom';

CREATE TABLE IF NOT EXISTS couple_children (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  display_name TEXT CHECK (display_name IS NULL OR char_length(display_name) <= 80), birthday DATE NOT NULL,
  show_in_calendar BOOLEAN NOT NULL DEFAULT TRUE, created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS couple_children_couple_birthday_idx ON couple_children(couple_id, birthday);

CREATE TABLE IF NOT EXISTS calendar_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  couple_id UUID REFERENCES couples(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 180), description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 5000),
  category TEXT NOT NULL DEFAULT 'other' CHECK (char_length(category) <= 60), starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ,
  all_day BOOLEAN NOT NULL DEFAULT FALSE, location TEXT CHECK (location IS NULL OR char_length(location) <= 240),
  url TEXT CHECK (url IS NULL OR char_length(url) <= 2048), recurrence JSONB NOT NULL DEFAULT '{"frequency":"none"}'::jsonb,
  reminders JSONB NOT NULL DEFAULT '[]'::jsonb, time_zone TEXT NOT NULL DEFAULT 'UTC', visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'partner')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((owner_user_id IS NOT NULL AND couple_id IS NULL) OR (owner_user_id IS NULL AND couple_id IS NOT NULL)),
  CHECK (ends_at IS NULL OR ends_at >= starts_at)
);
CREATE INDEX IF NOT EXISTS calendar_events_owner_start_idx ON calendar_events(owner_user_id, starts_at) WHERE owner_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS calendar_events_couple_start_idx ON calendar_events(couple_id, starts_at) WHERE couple_id IS NOT NULL;
ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS time_zone TEXT NOT NULL DEFAULT 'UTC';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_events_time_zone_format' AND conrelid = 'public.calendar_events'::regclass) THEN
    ALTER TABLE calendar_events ADD CONSTRAINT calendar_events_time_zone_format CHECK (
      char_length(time_zone) BETWEEN 1 AND 100 AND time_zone ~ '^[A-Za-z0-9._+-]+(/[A-Za-z0-9._+-]+)*$' AND position('..' IN time_zone) = 0
    );
  END IF;
END $$;
ALTER TABLE couple_entries ADD COLUMN IF NOT EXISTS collection_category TEXT;
ALTER TABLE couple_entries ADD COLUMN IF NOT EXISTS details JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE couple_entries ADD COLUMN IF NOT EXISTS calendar_event_id UUID;
ALTER TABLE couple_entries ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_entries_collection_category_allowed' AND conrelid = 'public.couple_entries'::regclass AND position('custom' IN pg_get_constraintdef(oid)) = 0) THEN
    ALTER TABLE couple_entries DROP CONSTRAINT couple_entries_collection_category_allowed;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_entries_collection_category_allowed' AND conrelid = 'public.couple_entries'::regclass) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_collection_category_allowed
      CHECK ((kind = 'collection' AND (collection_category IS NULL OR collection_category IN ('recipe', 'travel', 'shopping', 'date_idea', 'media', 'task', 'goal', 'custom', 'other'))) OR (kind <> 'collection' AND collection_category IS NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_entries_details_object' AND conrelid = 'public.couple_entries'::regclass) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_details_object CHECK (jsonb_typeof(details) = 'object' AND pg_column_size(details) <= 12288);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_entries_sort_order_range' AND conrelid = 'public.couple_entries'::regclass) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_sort_order_range CHECK (sort_order BETWEEN -1000000 AND 1000000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_events_couple_id_unique' AND conrelid = 'public.calendar_events'::regclass) THEN
    ALTER TABLE calendar_events ADD CONSTRAINT calendar_events_couple_id_unique UNIQUE (couple_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_entries_calendar_event_scope_fk' AND conrelid = 'public.couple_entries'::regclass) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_calendar_event_scope_fk
      FOREIGN KEY (couple_id, calendar_event_id) REFERENCES calendar_events(couple_id, id) ON DELETE SET NULL (calendar_event_id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS couple_entries_collection_order_idx ON couple_entries(couple_id, collection_category, sort_order, created_at DESC) WHERE kind = 'collection';
ALTER TABLE couple_photos ADD COLUMN IF NOT EXISTS calendar_event_id UUID;
ALTER TABLE couple_photos ADD COLUMN IF NOT EXISTS is_favorite BOOLEAN NOT NULL DEFAULT FALSE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_photos_calendar_event_fk') THEN
    ALTER TABLE couple_photos ADD CONSTRAINT couple_photos_calendar_event_fk
      FOREIGN KEY (calendar_event_id) REFERENCES calendar_events(id) ON DELETE SET NULL;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS couple_photos_calendar_event_idx ON couple_photos(calendar_event_id) WHERE calendar_event_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS couple_albums (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120), description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 3000),
  starts_on DATE, ends_on DATE, cover_photo_id UUID, calendar_event_id UUID,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on), UNIQUE (couple_id, id)
);
ALTER TABLE couple_albums ADD COLUMN IF NOT EXISTS calendar_event_id UUID;
ALTER TABLE couple_photos ADD COLUMN IF NOT EXISTS album_id UUID;
ALTER TABLE couple_photos ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_photos_couple_id_unique') THEN
    ALTER TABLE couple_photos ADD CONSTRAINT couple_photos_couple_id_unique UNIQUE (couple_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_photos_album_couple_fk') THEN
    ALTER TABLE couple_photos ADD CONSTRAINT couple_photos_album_couple_fk
      FOREIGN KEY (couple_id, album_id) REFERENCES couple_albums(couple_id, id) ON DELETE SET NULL (album_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_albums_cover_photo_couple_fk') THEN
    ALTER TABLE couple_albums ADD CONSTRAINT couple_albums_cover_photo_couple_fk
      FOREIGN KEY (couple_id, cover_photo_id) REFERENCES couple_photos(couple_id, id) ON DELETE SET NULL (cover_photo_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_albums_calendar_event_scope_fk' AND conrelid = 'public.couple_albums'::regclass) THEN
    ALTER TABLE couple_albums ADD CONSTRAINT couple_albums_calendar_event_scope_fk
      FOREIGN KEY (couple_id, calendar_event_id) REFERENCES calendar_events(couple_id, id) ON DELETE SET NULL (calendar_event_id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS couple_albums_couple_created_idx ON couple_albums(couple_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS couple_albums_event_unique_idx ON couple_albums(couple_id, calendar_event_id) WHERE calendar_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS couple_photos_album_order_idx ON couple_photos(album_id, sort_order, created_at) WHERE album_id IS NOT NULL;
INSERT INTO couple_albums (id, couple_id, title, description, starts_on, created_by, created_at, updated_at)
SELECT id, couple_id, title, body, starts_at::date, created_by, created_at, updated_at FROM couple_entries WHERE kind='memory'
ON CONFLICT (id) DO NOTHING;
UPDATE couple_photos p SET album_id=p.entry_id
WHERE p.album_id IS NULL AND p.entry_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM couple_albums a WHERE a.id=p.entry_id AND a.couple_id=p.couple_id);
UPDATE couple_albums a SET cover_photo_id=(SELECT p.id FROM couple_photos p WHERE p.album_id=a.id ORDER BY p.created_at DESC, p.id LIMIT 1)
WHERE a.cover_photo_id IS NULL AND EXISTS (SELECT 1 FROM couple_photos p WHERE p.album_id=a.id);
CREATE TABLE IF NOT EXISTS calendar_event_exceptions (
  event_id UUID NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
  occurrence_start TIMESTAMPTZ NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (event_id, occurrence_start)
);
CREATE INDEX IF NOT EXISTS calendar_event_exceptions_created_by_idx ON calendar_event_exceptions(created_by, created_at DESC);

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
  ON user_notifications(owner_user_id, created_at DESC) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS user_notifications_history_idx
  ON user_notifications(owner_user_id, created_at DESC);

-- Row-level security for application-facing pair and profile data.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_roles r
    WHERE (r.rolsuper OR r.rolbypassrls)
      AND (r.rolname = current_user OR pg_has_role(current_user, r.oid, 'MEMBER'))
  ) THEN
    RAISE EXCEPTION 'RLS migration refused: the migration role can bypass row-level security';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION two_set_created_couple_context()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM set_config('app.couple_id', NEW.id::text, true);
  PERFORM set_config('app.space_created', '1', true);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION two_set_owner_member_context()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.role = 'owner'
     AND NEW.user_id::text = NULLIF(current_setting('app.user_id', true), '') THEN
    PERFORM set_config('app.couple_id', NEW.couple_id::text, true);
    PERFORM set_config('app.is_owner', '1', true);
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION two_prevent_member_identity_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'A couple membership cannot be reassigned to another user';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS two_created_couple_context ON couples;
CREATE TRIGGER two_created_couple_context
BEFORE INSERT ON couples
FOR EACH ROW EXECUTE FUNCTION two_set_created_couple_context();

DROP TRIGGER IF EXISTS two_owner_member_context ON couple_members;
CREATE TRIGGER two_owner_member_context
AFTER INSERT ON couple_members
FOR EACH ROW EXECUTE FUNCTION two_set_owner_member_context();

DROP TRIGGER IF EXISTS two_owner_role_update_context ON couple_members;
CREATE TRIGGER two_owner_role_update_context
AFTER UPDATE OF role ON couple_members
FOR EACH ROW EXECUTE FUNCTION two_set_owner_member_context();

DROP TRIGGER IF EXISTS two_prevent_member_identity_change ON couple_members;
CREATE TRIGGER two_prevent_member_identity_change
BEFORE UPDATE OF user_id ON couple_members
FOR EACH ROW EXECUTE FUNCTION two_prevent_member_identity_change();

ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE profiles FORCE ROW LEVEL SECURITY;
ALTER TABLE couples ENABLE ROW LEVEL SECURITY;
ALTER TABLE couples FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_members FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_invites FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_photos FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_albums ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_albums FORCE ROW LEVEL SECURITY;
ALTER TABLE object_storage_deletions ENABLE ROW LEVEL SECURITY;
ALTER TABLE object_storage_deletions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS two_profiles_select ON profiles;
CREATE POLICY two_profiles_select ON profiles
FOR SELECT
USING (
  user_id::text = NULLIF(current_setting('app.user_id', true), '')
  OR EXISTS (
    SELECT 1 FROM couple_members cm
    WHERE cm.user_id = profiles.user_id
      AND cm.couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  )
);

DROP POLICY IF EXISTS two_profiles_insert ON profiles;
CREATE POLICY two_profiles_insert ON profiles
FOR INSERT
WITH CHECK (
  user_id::text = NULLIF(current_setting('app.user_id', true), '')
  OR user_id::text = NULLIF(current_setting('app.signup_user_id', true), '')
);

DROP POLICY IF EXISTS two_profiles_update ON profiles;
CREATE POLICY two_profiles_update ON profiles
FOR UPDATE
USING (user_id::text = NULLIF(current_setting('app.user_id', true), ''))
WITH CHECK (user_id::text = NULLIF(current_setting('app.user_id', true), ''));

DROP POLICY IF EXISTS two_profiles_delete ON profiles;
CREATE POLICY two_profiles_delete ON profiles
FOR DELETE
USING (user_id::text = NULLIF(current_setting('app.user_id', true), ''));

DROP POLICY IF EXISTS two_couples_select ON couples;
CREATE POLICY two_couples_select ON couples
FOR SELECT
USING (
  id::text = NULLIF(current_setting('app.couple_id', true), '')
  OR current_setting('app.space_created', true) = '1'
);

DROP POLICY IF EXISTS two_couples_insert ON couples;
CREATE POLICY two_couples_insert ON couples
FOR INSERT
WITH CHECK (
  NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM couple_members cm
    WHERE cm.user_id::text = NULLIF(current_setting('app.user_id', true), '')
  )
);

DROP POLICY IF EXISTS two_couples_update ON couples;
CREATE POLICY two_couples_update ON couples
FOR UPDATE
USING (
  id::text = NULLIF(current_setting('app.couple_id', true), '')
  AND current_setting('app.is_owner', true) = '1'
)
WITH CHECK (
  id::text = NULLIF(current_setting('app.couple_id', true), '')
  AND current_setting('app.is_owner', true) = '1'
);

DROP POLICY IF EXISTS two_couples_delete ON couples;
CREATE POLICY two_couples_delete ON couples
FOR DELETE
USING (
  id::text = NULLIF(current_setting('app.couple_id', true), '')
  AND current_setting('app.is_owner', true) = '1'
);

DROP POLICY IF EXISTS two_members_select ON couple_members;
CREATE POLICY two_members_select ON couple_members
FOR SELECT
USING (
  user_id::text = NULLIF(current_setting('app.user_id', true), '')
  OR couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
);

DROP POLICY IF EXISTS two_members_insert ON couple_members;
CREATE POLICY two_members_insert ON couple_members
FOR INSERT
WITH CHECK (
  couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  AND (
    (role = 'owner'
      AND user_id::text = NULLIF(current_setting('app.user_id', true), '')
      AND current_setting('app.space_created', true) = '1')
    OR
    (role = 'member'
      AND user_id::text = NULLIF(current_setting('app.user_id', true), '')
      AND EXISTS (
        SELECT 1 FROM couple_invites ci
        WHERE ci.couple_id = couple_members.couple_id
          AND current_setting('app.invitation_hash', true) IN (ci.code_hash, ci.link_token_hash)
          AND ci.redeemed_at IS NULL
          AND ci.expires_at > NOW()
      ))
  )
);

DROP POLICY IF EXISTS two_members_update ON couple_members;
CREATE POLICY two_members_update ON couple_members
FOR UPDATE
USING (
  couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  AND current_setting('app.is_owner', true) = '1'
)
WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), ''));

DROP POLICY IF EXISTS two_members_delete ON couple_members;
CREATE POLICY two_members_delete ON couple_members
FOR DELETE
USING (
  user_id::text = NULLIF(current_setting('app.user_id', true), '')
  OR (
    couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
    AND current_setting('app.is_owner', true) = '1'
  )
);

DROP POLICY IF EXISTS two_invites_select ON couple_invites;
CREATE POLICY two_invites_select ON couple_invites
FOR SELECT
USING (
  (couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
    AND current_setting('app.is_owner', true) = '1')
  OR (
    current_setting('app.invitation_hash', true) IN (code_hash, link_token_hash)
  )
);

DROP POLICY IF EXISTS two_invites_insert ON couple_invites;
CREATE POLICY two_invites_insert ON couple_invites
FOR INSERT
WITH CHECK (
  couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  AND created_by::text = NULLIF(current_setting('app.user_id', true), '')
  AND current_setting('app.is_owner', true) = '1'
);

DROP POLICY IF EXISTS two_invites_update ON couple_invites;
CREATE POLICY two_invites_update ON couple_invites
FOR UPDATE
USING (
  couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  AND (current_setting('app.is_owner', true) = '1'
    OR current_setting('app.invitation_hash', true) IN (code_hash, link_token_hash))
)
WITH CHECK (
  couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  AND (current_setting('app.is_owner', true) = '1'
    OR (current_setting('app.invitation_hash', true) IN (code_hash, link_token_hash)
      AND redeemed_by::text = NULLIF(current_setting('app.user_id', true), '')))
);

DROP POLICY IF EXISTS two_invites_delete ON couple_invites;
CREATE POLICY two_invites_delete ON couple_invites
FOR DELETE
USING (
  couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  AND current_setting('app.is_owner', true) = '1'
);

DROP POLICY IF EXISTS two_entries_isolation ON couple_entries;
CREATE POLICY two_entries_isolation ON couple_entries
FOR ALL
USING (
  couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
)
WITH CHECK (
  couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
);

DROP POLICY IF EXISTS two_photos_isolation ON couple_photos;
CREATE POLICY two_photos_isolation ON couple_photos
FOR ALL
USING (
  couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
)
WITH CHECK (
  couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
);

DROP POLICY IF EXISTS two_couple_albums_access ON couple_albums;
CREATE POLICY two_couple_albums_access ON couple_albums FOR ALL
USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);

DROP POLICY IF EXISTS two_storage_deletions_select ON object_storage_deletions;
CREATE POLICY two_storage_deletions_select ON object_storage_deletions
FOR SELECT
USING (current_setting('app.storage_worker', true) = '1');

DROP POLICY IF EXISTS two_storage_deletions_insert ON object_storage_deletions;
CREATE POLICY two_storage_deletions_insert ON object_storage_deletions
FOR INSERT
WITH CHECK (
  (object_key LIKE 'couples/' || NULLIF(current_setting('app.couple_id', true), '') || '/%'
    AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  OR object_key LIKE 'avatars/' || NULLIF(current_setting('app.user_id', true), '') || '/%'
  OR object_key LIKE 'wishlists/' || NULLIF(current_setting('app.user_id', true), '') || '/%'
);

DROP POLICY IF EXISTS two_storage_deletions_update ON object_storage_deletions;
CREATE POLICY two_storage_deletions_update ON object_storage_deletions
FOR UPDATE
USING (current_setting('app.storage_worker', true) = '1')
WITH CHECK (current_setting('app.storage_worker', true) = '1');

DROP POLICY IF EXISTS two_storage_deletions_delete ON object_storage_deletions;
CREATE POLICY two_storage_deletions_delete ON object_storage_deletions
FOR DELETE
USING (current_setting('app.storage_worker', true) = '1');

ALTER TABLE user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE wishlist_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE wishlist_items FORCE ROW LEVEL SECURITY;
ALTER TABLE wishlist_surprises ENABLE ROW LEVEL SECURITY;
ALTER TABLE wishlist_surprises FORCE ROW LEVEL SECURITY;
ALTER TABLE relationship_dates ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_children ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_event_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_notification_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE relationship_dates FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_children FORCE ROW LEVEL SECURITY;
ALTER TABLE calendar_events FORCE ROW LEVEL SECURITY;
ALTER TABLE calendar_event_exceptions FORCE ROW LEVEL SECURITY;
ALTER TABLE user_notification_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE user_notifications FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS two_preferences_select ON user_preferences;
CREATE POLICY two_preferences_select ON user_preferences FOR SELECT USING (
  user_id::text = NULLIF(current_setting('app.user_id', true), '') OR (
    visibility = 'partner' AND EXISTS (SELECT 1 FROM couple_members cm WHERE cm.user_id = user_preferences.user_id AND cm.couple_id::text = NULLIF(current_setting('app.couple_id', true), ''))
  )
);
DROP POLICY IF EXISTS two_preferences_owner_write ON user_preferences;
CREATE POLICY two_preferences_owner_write ON user_preferences FOR ALL
USING (user_id::text = NULLIF(current_setting('app.user_id', true), ''))
WITH CHECK (user_id::text = NULLIF(current_setting('app.user_id', true), ''));

DROP POLICY IF EXISTS two_wishlist_select ON wishlist_items;
CREATE POLICY two_wishlist_select ON wishlist_items FOR SELECT USING (
  owner_user_id::text = NULLIF(current_setting('app.user_id', true), '') OR (
    visibility = 'partner' AND EXISTS (SELECT 1 FROM couple_members cm WHERE cm.user_id = wishlist_items.owner_user_id AND cm.couple_id::text = NULLIF(current_setting('app.couple_id', true), ''))
  )
);
DROP POLICY IF EXISTS two_wishlist_owner_write ON wishlist_items;
CREATE POLICY two_wishlist_owner_write ON wishlist_items FOR ALL
USING (owner_user_id::text = NULLIF(current_setting('app.user_id', true), ''))
WITH CHECK (owner_user_id::text = NULLIF(current_setting('app.user_id', true), ''));

DROP POLICY IF EXISTS two_wishlist_surprises_planner ON wishlist_surprises;
CREATE POLICY two_wishlist_surprises_planner ON wishlist_surprises FOR ALL
USING (planner_user_id::text = NULLIF(current_setting('app.user_id', true), ''))
WITH CHECK (
  planner_user_id::text = NULLIF(current_setting('app.user_id', true), '') AND EXISTS (
    SELECT 1 FROM wishlist_items wi JOIN couple_members owner_member ON owner_member.user_id = wi.owner_user_id
    WHERE wi.id = wishlist_item_id AND wi.owner_user_id <> wishlist_surprises.planner_user_id
      AND owner_member.couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  )
);
DROP POLICY IF EXISTS two_relationship_dates_isolation ON relationship_dates;
CREATE POLICY two_relationship_dates_isolation ON relationship_dates FOR ALL
USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_children_isolation ON couple_children;
CREATE POLICY two_children_isolation ON couple_children FOR ALL
USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_calendar_events_isolation ON calendar_events;
CREATE POLICY two_calendar_events_isolation ON calendar_events FOR ALL
USING (owner_user_id::text = NULLIF(current_setting('app.user_id', true), '') OR (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL))
WITH CHECK (
  (owner_user_id::text = NULLIF(current_setting('app.user_id', true), '') AND couple_id IS NULL)
  OR (owner_user_id IS NULL AND couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
);
DROP POLICY IF EXISTS two_calendar_events_partner_select ON calendar_events;
CREATE POLICY two_calendar_events_partner_select ON calendar_events FOR SELECT
USING (
  owner_user_id IS NOT NULL
  AND owner_user_id::text <> NULLIF(current_setting('app.user_id', true), '')
  AND couple_id IS NULL
  AND visibility = 'partner'
  AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
  AND NULLIF(current_setting('app.couple_id', true), '') IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM couple_members cm
    WHERE cm.user_id = calendar_events.owner_user_id
      AND cm.couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  )
);
DROP POLICY IF EXISTS two_calendar_event_exceptions_access ON calendar_event_exceptions;
CREATE POLICY two_calendar_event_exceptions_access ON calendar_event_exceptions FOR ALL
USING (EXISTS (
  SELECT 1 FROM calendar_events e
  WHERE e.id = calendar_event_exceptions.event_id
    AND (
      e.owner_user_id::text = NULLIF(current_setting('app.user_id', true), '')
      OR e.couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
      OR (e.visibility = 'partner' AND e.owner_user_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM couple_members cm WHERE cm.user_id = e.owner_user_id
          AND cm.couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
      ))
    )
))
WITH CHECK (
  created_by::text = NULLIF(current_setting('app.user_id', true), '')
  AND EXISTS (
    SELECT 1 FROM calendar_events e
    WHERE e.id = calendar_event_exceptions.event_id
      AND (e.owner_user_id::text = NULLIF(current_setting('app.user_id', true), '') OR e.couple_id::text = NULLIF(current_setting('app.couple_id', true), ''))
  )
);
DROP POLICY IF EXISTS two_notification_settings_owner ON user_notification_settings;
CREATE POLICY two_notification_settings_owner ON user_notification_settings FOR ALL
USING (user_id::text = NULLIF(current_setting('app.user_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
WITH CHECK (user_id::text = NULLIF(current_setting('app.user_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_user_notifications_owner ON user_notifications;
CREATE POLICY two_user_notifications_owner ON user_notifications FOR ALL
USING (owner_user_id::text = NULLIF(current_setting('app.user_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
WITH CHECK (owner_user_id::text = NULLIF(current_setting('app.user_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
