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
    cover_photo_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE couples ADD COLUMN IF NOT EXISTS cover_photo_id UUID;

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
ALTER TABLE couple_entries ADD COLUMN IF NOT EXISTS shopping_list_id UUID;
ALTER TABLE couple_entries ADD COLUMN IF NOT EXISTS task_list_id UUID;
CREATE TABLE IF NOT EXISTS couple_shopping_lists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100), created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (couple_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS couple_shopping_lists_name_ci_unique ON couple_shopping_lists(couple_id, lower(name));
CREATE TABLE IF NOT EXISTS couple_task_lists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100), created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (couple_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS couple_task_lists_name_ci_unique ON couple_task_lists(couple_id, lower(name));
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_entries_collection_category_allowed' AND conrelid = 'public.couple_entries'::regclass AND (position('place' IN pg_get_constraintdef(oid)) = 0 OR position('link' IN pg_get_constraintdef(oid)) = 0)) THEN
    ALTER TABLE couple_entries DROP CONSTRAINT couple_entries_collection_category_allowed;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_entries_collection_category_allowed' AND conrelid = 'public.couple_entries'::regclass) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_collection_category_allowed
      CHECK ((kind = 'collection' AND (collection_category IS NULL OR collection_category IN ('recipe', 'travel', 'shopping', 'date_idea', 'media', 'task', 'goal', 'place', 'link', 'custom', 'other'))) OR (kind <> 'collection' AND collection_category IS NULL));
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
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_entries_couple_id_unique' AND conrelid = 'public.couple_entries'::regclass) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_couple_id_unique UNIQUE (couple_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_entries_calendar_event_scope_fk' AND conrelid = 'public.couple_entries'::regclass) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_calendar_event_scope_fk
      FOREIGN KEY (couple_id, calendar_event_id) REFERENCES calendar_events(couple_id, id) ON DELETE SET NULL (calendar_event_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_entries_shopping_list_scope_fk' AND conrelid = 'public.couple_entries'::regclass) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_shopping_list_scope_fk
      FOREIGN KEY (couple_id, shopping_list_id) REFERENCES couple_shopping_lists(couple_id, id) ON DELETE SET NULL (shopping_list_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_entries_task_list_scope_fk' AND conrelid = 'public.couple_entries'::regclass) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_task_list_scope_fk
      FOREIGN KEY (couple_id, task_list_id) REFERENCES couple_task_lists(couple_id, id) ON DELETE SET NULL (task_list_id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS couple_entries_collection_order_idx ON couple_entries(couple_id, collection_category, sort_order, created_at DESC) WHERE kind = 'collection';
INSERT INTO couple_shopping_lists (couple_id, name)
SELECT DISTINCT couple_id, left(btrim(COALESCE(NULLIF(details->>'listName', ''), 'Покупки')), 100)
FROM couple_entries WHERE kind='collection' AND collection_category='shopping' ON CONFLICT DO NOTHING;
UPDATE couple_entries AS entry SET shopping_list_id=list.id FROM couple_shopping_lists AS list
WHERE entry.kind='collection' AND entry.collection_category='shopping' AND entry.shopping_list_id IS NULL
  AND entry.couple_id=list.couple_id
  AND lower(left(btrim(COALESCE(NULLIF(entry.details->>'listName', ''), 'Покупки')), 100))=lower(list.name);
INSERT INTO couple_task_lists (couple_id,name)
SELECT DISTINCT couple_id,left(btrim(COALESCE(NULLIF(details->>'listName', ''),'Задачи')),100)
FROM couple_entries WHERE kind='collection' AND collection_category='task' ON CONFLICT DO NOTHING;
UPDATE couple_entries AS entry SET task_list_id=list.id FROM couple_task_lists AS list
WHERE entry.kind='collection' AND entry.collection_category='task' AND entry.task_list_id IS NULL
  AND entry.couple_id=list.couple_id
  AND lower(left(btrim(COALESCE(NULLIF(entry.details->>'listName', ''),'Задачи')),100))=lower(list.name);
CREATE INDEX IF NOT EXISTS couple_entries_shopping_list_order_idx ON couple_entries(couple_id, shopping_list_id, completed_at, created_at DESC) WHERE kind='collection' AND collection_category='shopping';
CREATE INDEX IF NOT EXISTS couple_entries_task_list_order_idx ON couple_entries(couple_id, task_list_id, starts_at, completed_at, created_at DESC) WHERE kind='collection' AND collection_category='task';
CREATE TABLE IF NOT EXISTS couple_habit_completions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), couple_id UUID NOT NULL, habit_id UUID NOT NULL, user_id UUID NOT NULL,
  completion_date DATE NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (habit_id, user_id, completion_date),
  FOREIGN KEY (couple_id, habit_id) REFERENCES couple_entries(couple_id, id) ON DELETE CASCADE,
  FOREIGN KEY (couple_id, user_id) REFERENCES couple_members(couple_id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS couple_habit_completions_couple_date_idx ON couple_habit_completions(couple_id, completion_date DESC, habit_id);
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
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couples_cover_photo_scope_fk' AND conrelid = 'public.couples'::regclass) THEN
    ALTER TABLE couples ADD CONSTRAINT couples_cover_photo_scope_fk
      FOREIGN KEY (id, cover_photo_id) REFERENCES couple_photos(couple_id, id) ON DELETE SET NULL (cover_photo_id);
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
  override JSONB CONSTRAINT calendar_event_exceptions_override_object CHECK (override IS NULL OR jsonb_typeof(override) = 'object'),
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
ALTER TABLE couple_shopping_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_shopping_lists FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_task_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_task_lists FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_habit_completions ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_habit_completions FORCE ROW LEVEL SECURITY;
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

DROP POLICY IF EXISTS two_partner_rename ON public.couples;
DROP TRIGGER IF EXISTS two_guard_space_name ON public.couples;
CREATE POLICY two_partner_rename ON public.couples FOR UPDATE
USING (
  current_setting('app.rename_space', true) = '1'
  AND id::text = current_setting('app.couple_id', true)
  AND EXISTS (
    SELECT 1 FROM public.couple_members cm
    WHERE cm.couple_id = couples.id
      AND cm.user_id::text = current_setting('app.user_id', true)
      AND cm.role IN ('owner', 'member')
  )
);

CREATE OR REPLACE FUNCTION public.two_guard_space_name() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $
BEGIN
  IF (to_jsonb(NEW) - ARRAY['name', 'updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['name', 'updated_at']) THEN
    RAISE EXCEPTION 'Only the space name may change' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$;

CREATE TRIGGER two_guard_space_name BEFORE UPDATE ON public.couples
FOR EACH ROW WHEN (current_setting('app.rename_space', true) = '1')
EXECUTE FUNCTION public.two_guard_space_name();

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

DROP POLICY IF EXISTS two_couple_shopping_lists_access ON couple_shopping_lists;
CREATE POLICY two_couple_shopping_lists_access ON couple_shopping_lists FOR ALL
USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_couple_task_lists_access ON couple_task_lists;
CREATE POLICY two_couple_task_lists_access ON couple_task_lists FOR ALL
USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);

DROP POLICY IF EXISTS two_couple_habit_completions_select ON couple_habit_completions;
CREATE POLICY two_couple_habit_completions_select ON couple_habit_completions FOR SELECT
USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_couple_habit_completions_insert ON couple_habit_completions;
CREATE POLICY two_couple_habit_completions_insert ON couple_habit_completions FOR INSERT
WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND user_id::text = NULLIF(current_setting('app.user_id', true), ''));
DROP POLICY IF EXISTS two_couple_habit_completions_update ON couple_habit_completions;
CREATE POLICY two_couple_habit_completions_update ON couple_habit_completions FOR UPDATE
USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND user_id::text = NULLIF(current_setting('app.user_id', true), ''))
WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND user_id::text = NULLIF(current_setting('app.user_id', true), ''));
DROP POLICY IF EXISTS two_couple_habit_completions_delete ON couple_habit_completions;
CREATE POLICY two_couple_habit_completions_delete ON couple_habit_completions FOR DELETE
USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND user_id::text = NULLIF(current_setting('app.user_id', true), ''));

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

-- TWO 3.1 schema additions: structured trips and shared finances
-- Structured pair travel plans. Existing collection entries are upgraded lazily
-- by the authenticated trips API so this migration never scans FORCE-RLS rows.

CREATE TABLE IF NOT EXISTS couple_trips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  source_entry_id UUID,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  country TEXT NOT NULL DEFAULT '' CHECK (char_length(country) <= 100),
  cities TEXT[] NOT NULL DEFAULT '{}',
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 5000),
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'completed', 'archived')),
  cover_photo_id UUID,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_on >= starts_on),
  CHECK (cardinality(cities) <= 20),
  UNIQUE (couple_id, id),
  FOREIGN KEY (couple_id, source_entry_id) REFERENCES couple_entries(couple_id, id) ON DELETE SET NULL (source_entry_id),
  FOREIGN KEY (couple_id, cover_photo_id) REFERENCES couple_photos(couple_id, id) ON DELETE SET NULL (cover_photo_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS couple_trips_source_entry_unique
  ON couple_trips(couple_id, source_entry_id) WHERE source_entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS couple_trips_dates_idx
  ON couple_trips(couple_id, starts_on, ends_on, status);

ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS trip_id UUID;
ALTER TABLE couple_albums ADD COLUMN IF NOT EXISTS trip_id UUID;
ALTER TABLE couple_entries ADD COLUMN IF NOT EXISTS trip_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='calendar_events_trip_scope_fk' AND conrelid='public.calendar_events'::regclass) THEN
    ALTER TABLE calendar_events ADD CONSTRAINT calendar_events_trip_scope_fk
      FOREIGN KEY (couple_id, trip_id) REFERENCES couple_trips(couple_id, id) ON DELETE SET NULL (trip_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='couple_albums_trip_scope_fk' AND conrelid='public.couple_albums'::regclass) THEN
    ALTER TABLE couple_albums ADD CONSTRAINT couple_albums_trip_scope_fk
      FOREIGN KEY (couple_id, trip_id) REFERENCES couple_trips(couple_id, id) ON DELETE SET NULL (trip_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='couple_entries_trip_scope_fk' AND conrelid='public.couple_entries'::regclass) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_trip_scope_fk
      FOREIGN KEY (couple_id, trip_id) REFERENCES couple_trips(couple_id, id) ON DELETE SET NULL (trip_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='couple_entries_trip_tasks_only' AND conrelid='public.couple_entries'::regclass) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_trip_tasks_only
      CHECK (trip_id IS NULL OR (kind='collection' AND collection_category='task'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS calendar_events_trip_unique
  ON calendar_events(couple_id, trip_id) WHERE trip_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS couple_albums_trip_unique
  ON couple_albums(couple_id, trip_id) WHERE trip_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS couple_entries_trip_tasks_idx
  ON couple_entries(couple_id, trip_id, completed_at, created_at DESC)
  WHERE trip_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS trip_itinerary_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL,
  trip_id UUID NOT NULL,
  place_entry_id UUID,
  trip_date DATE NOT NULL,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 180),
  starts_at TIME,
  location TEXT NOT NULL DEFAULT '' CHECK (char_length(location) <= 240),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 3000),
  url TEXT CHECK (url IS NULL OR char_length(url) <= 2048),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 100000),
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  calendar_event_id UUID,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, id),
  FOREIGN KEY (couple_id, trip_id) REFERENCES couple_trips(couple_id, id) ON DELETE CASCADE,
  FOREIGN KEY (couple_id, place_entry_id) REFERENCES couple_entries(couple_id, id) ON DELETE SET NULL (place_entry_id),
  FOREIGN KEY (couple_id, calendar_event_id) REFERENCES calendar_events(couple_id, id) ON DELETE SET NULL (calendar_event_id)
);
CREATE INDEX IF NOT EXISTS trip_itinerary_order_idx
  ON trip_itinerary_items(couple_id, trip_id, trip_date, sort_order, starts_at);

CREATE TABLE IF NOT EXISTS trip_bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL,
  trip_id UUID NOT NULL,
  booking_type TEXT NOT NULL CHECK (booking_type IN ('flight', 'train', 'lodging', 'car', 'transfer', 'tour', 'other')),
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 180),
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  address TEXT NOT NULL DEFAULT '' CHECK (char_length(address) <= 500),
  reference TEXT NOT NULL DEFAULT '' CHECK (char_length(reference) <= 120),
  amount NUMERIC(18,4) CHECK (amount IS NULL OR amount >= 0),
  currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency ~ '^[A-Z]{3}$'),
  url TEXT CHECK (url IS NULL OR char_length(url) <= 2048),
  comment TEXT NOT NULL DEFAULT '' CHECK (char_length(comment) <= 3000),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, id),
  FOREIGN KEY (couple_id, trip_id) REFERENCES couple_trips(couple_id, id) ON DELETE CASCADE,
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at >= starts_at)
);
CREATE INDEX IF NOT EXISTS trip_bookings_trip_dates_idx
  ON trip_bookings(couple_id, trip_id, starts_at);

CREATE TABLE IF NOT EXISTS trip_packing_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL,
  trip_id UUID NOT NULL,
  category TEXT NOT NULL DEFAULT 'Прочее' CHECK (char_length(category) BETWEEN 1 AND 80),
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 180),
  quantity NUMERIC(10,2) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  assignee_id UUID,
  ready BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 100000),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, id),
  FOREIGN KEY (couple_id, trip_id) REFERENCES couple_trips(couple_id, id) ON DELETE CASCADE,
  FOREIGN KEY (couple_id, assignee_id) REFERENCES couple_members(couple_id, user_id) ON DELETE SET NULL (assignee_id)
);
CREATE INDEX IF NOT EXISTS trip_packing_order_idx
  ON trip_packing_items(couple_id, trip_id, ready, sort_order, created_at);

DO $$
DECLARE table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['couple_trips','trip_itinerary_items','trip_bookings','trip_packing_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
  END LOOP;
END $$;

DROP POLICY IF EXISTS two_couple_trips_access ON couple_trips;
CREATE POLICY two_couple_trips_access ON couple_trips FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_trip_itinerary_access ON trip_itinerary_items;
CREATE POLICY two_trip_itinerary_access ON trip_itinerary_items FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_trip_bookings_access ON trip_bookings;
CREATE POLICY two_trip_bookings_access ON trip_bookings FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_trip_packing_access ON trip_packing_items;
CREATE POLICY two_trip_packing_access ON trip_packing_items FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);

-- Exact, currency-separated shared expense tracking and budgets.

CREATE TABLE IF NOT EXISTS couple_finance_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS couple_finance_categories_name_ci_unique
  ON couple_finance_categories(couple_id, lower(name));

CREATE TABLE IF NOT EXISTS couple_finance_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  trip_id UUID,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 180),
  amount NUMERIC(18,4) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  category TEXT NOT NULL CHECK (char_length(btrim(category)) BETWEEN 1 AND 80),
  paid_on DATE NOT NULL DEFAULT CURRENT_DATE,
  paid_by UUID NOT NULL,
  split_method TEXT NOT NULL CHECK (split_method IN ('equal', 'percent', 'amount', 'payer')),
  comment TEXT NOT NULL DEFAULT '' CHECK (char_length(comment) <= 3000),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, id),
  -- Keep the ledger readable after a member leaves; the API validates current
  -- membership when creating a new expense.
  FOREIGN KEY (paid_by) REFERENCES users(id),
  FOREIGN KEY (couple_id, trip_id) REFERENCES couple_trips(couple_id, id) ON DELETE SET NULL (trip_id)
);
CREATE INDEX IF NOT EXISTS couple_finance_expenses_period_idx
  ON couple_finance_expenses(couple_id, paid_on DESC, currency, category);
CREATE INDEX IF NOT EXISTS couple_finance_expenses_trip_idx
  ON couple_finance_expenses(couple_id, trip_id, paid_on) WHERE trip_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS couple_finance_expense_splits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL,
  expense_id UUID NOT NULL,
  user_id UUID NOT NULL,
  amount NUMERIC(18,4) NOT NULL CHECK (amount >= 0),
  share_basis_points INTEGER CHECK (share_basis_points IS NULL OR share_basis_points BETWEEN 0 AND 10000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, expense_id, user_id),
  FOREIGN KEY (couple_id, expense_id) REFERENCES couple_finance_expenses(couple_id, id) ON DELETE CASCADE,
  -- Preserve historical shares when a user leaves a couple.
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS couple_finance_splits_member_idx
  ON couple_finance_expense_splits(couple_id, user_id, expense_id);

CREATE TABLE IF NOT EXISTS couple_finance_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  from_user_id UUID NOT NULL,
  to_user_id UUID NOT NULL,
  amount NUMERIC(18,4) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  settled_on DATE NOT NULL DEFAULT CURRENT_DATE,
  note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 1000),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (from_user_id) REFERENCES users(id),
  FOREIGN KEY (to_user_id) REFERENCES users(id),
  CHECK (from_user_id <> to_user_id)
);
CREATE INDEX IF NOT EXISTS couple_finance_settlements_member_idx
  ON couple_finance_settlements(couple_id, settled_on DESC, currency);

CREATE TABLE IF NOT EXISTS couple_finance_budgets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  trip_id UUID,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  category TEXT CHECK (category IS NULL OR char_length(btrim(category)) BETWEEN 1 AND 80),
  amount NUMERIC(18,4) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, id),
  FOREIGN KEY (couple_id, trip_id) REFERENCES couple_trips(couple_id, id) ON DELETE SET NULL (trip_id),
  CHECK (ends_on >= starts_on)
);
CREATE INDEX IF NOT EXISTS couple_finance_budgets_active_idx
  ON couple_finance_budgets(couple_id, starts_on, ends_on, currency);
CREATE INDEX IF NOT EXISTS couple_finance_budgets_trip_idx
  ON couple_finance_budgets(couple_id, trip_id, currency) WHERE trip_id IS NOT NULL;

-- Validate active participants at write time while retaining the historical
-- user references when a member later leaves the couple.
CREATE OR REPLACE FUNCTION two_validate_finance_member_scope()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE participant UUID;
BEGIN
  IF TG_TABLE_NAME = 'couple_finance_expenses' THEN
    participant := NEW.paid_by;
    SELECT user_id INTO participant FROM couple_members WHERE couple_id=NEW.couple_id AND user_id=NEW.paid_by FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Expense payer must belong to this couple' USING ERRCODE='23514', CONSTRAINT='couple_finance_expense_member_scope';
    END IF;
  ELSIF TG_TABLE_NAME = 'couple_finance_expense_splits' THEN
    SELECT user_id INTO participant FROM couple_members WHERE couple_id=NEW.couple_id AND user_id=NEW.user_id FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Expense participant must belong to this couple' USING ERRCODE='23514', CONSTRAINT='couple_finance_split_member_scope';
    END IF;
  ELSE
    SELECT user_id INTO participant FROM couple_members WHERE couple_id=NEW.couple_id AND user_id=NEW.from_user_id FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Settlement sender must belong to this couple' USING ERRCODE='23514', CONSTRAINT='couple_finance_settlement_member_scope';
    END IF;
    SELECT user_id INTO participant FROM couple_members WHERE couple_id=NEW.couple_id AND user_id=NEW.to_user_id FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Settlement participants must belong to this couple' USING ERRCODE='23514', CONSTRAINT='couple_finance_settlement_member_scope';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS couple_finance_expense_member_guard ON couple_finance_expenses;
CREATE TRIGGER couple_finance_expense_member_guard BEFORE INSERT OR UPDATE OF couple_id,paid_by ON couple_finance_expenses
FOR EACH ROW EXECUTE FUNCTION two_validate_finance_member_scope();
DROP TRIGGER IF EXISTS couple_finance_split_member_guard ON couple_finance_expense_splits;
CREATE TRIGGER couple_finance_split_member_guard BEFORE INSERT OR UPDATE OF couple_id,user_id ON couple_finance_expense_splits
FOR EACH ROW EXECUTE FUNCTION two_validate_finance_member_scope();
DROP TRIGGER IF EXISTS couple_finance_settlement_member_guard ON couple_finance_settlements;
CREATE TRIGGER couple_finance_settlement_member_guard BEFORE INSERT OR UPDATE OF couple_id,from_user_id,to_user_id ON couple_finance_settlements
FOR EACH ROW EXECUTE FUNCTION two_validate_finance_member_scope();

CREATE OR REPLACE FUNCTION two_validate_finance_expense_splits()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_expense UUID;
  target_couple UUID;
  expected_total NUMERIC(18,4);
  actual_total NUMERIC(18,4);
  split_count INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'couple_finance_expenses' THEN
    target_expense := COALESCE(NEW.id, OLD.id);
  ELSE
    target_expense := COALESCE(NEW.expense_id, OLD.expense_id);
  END IF;
  SELECT couple_id, amount INTO target_couple, expected_total
    FROM couple_finance_expenses WHERE id = target_expense;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT COALESCE(SUM(amount), 0), COUNT(*)::integer INTO actual_total, split_count
    FROM couple_finance_expense_splits WHERE couple_id = target_couple AND expense_id = target_expense;
  IF split_count < 1 OR actual_total <> expected_total THEN
    RAISE EXCEPTION 'Expense split does not match the expense total'
      USING ERRCODE = '23514', CONSTRAINT = 'couple_finance_expense_splits_total';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS couple_finance_expense_split_total ON couple_finance_expenses;
CREATE CONSTRAINT TRIGGER couple_finance_expense_split_total
AFTER INSERT OR UPDATE OR DELETE ON couple_finance_expenses
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION two_validate_finance_expense_splits();
DROP TRIGGER IF EXISTS couple_finance_split_total ON couple_finance_expense_splits;
CREATE CONSTRAINT TRIGGER couple_finance_split_total
AFTER INSERT OR UPDATE OR DELETE ON couple_finance_expense_splits
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION two_validate_finance_expense_splits();

DO $$
DECLARE table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'couple_finance_categories','couple_finance_expenses','couple_finance_expense_splits',
    'couple_finance_settlements','couple_finance_budgets'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
  END LOOP;
END $$;

DROP POLICY IF EXISTS two_finance_categories_access ON couple_finance_categories;
CREATE POLICY two_finance_categories_access ON couple_finance_categories FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_finance_expenses_access ON couple_finance_expenses;
CREATE POLICY two_finance_expenses_access ON couple_finance_expenses FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_finance_splits_access ON couple_finance_expense_splits;
CREATE POLICY two_finance_splits_access ON couple_finance_expense_splits FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_finance_settlements_access ON couple_finance_settlements;
CREATE POLICY two_finance_settlements_access ON couple_finance_settlements FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_finance_budgets_access ON couple_finance_budgets;
CREATE POLICY two_finance_budgets_access ON couple_finance_budgets FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);

-- Private memories, multi-album links, recurrence-aware event links and bounded thumbnails.

ALTER TABLE couple_albums
  ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'shared',
  ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE couple_photos
  ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'shared',
  ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS thumbnail_key TEXT;

-- FORCE RLS is active on these tables. The migration role owns them, so disable
-- policies only for the transactional metadata backfill and restore FORCE below.
ALTER TABLE couple_albums DISABLE ROW LEVEL SECURITY;
ALTER TABLE couple_photos DISABLE ROW LEVEL SECURITY;
UPDATE couple_albums SET owner_user_id = created_by WHERE owner_user_id IS NULL AND created_by IS NOT NULL;
UPDATE couple_photos SET owner_user_id = created_by WHERE owner_user_id IS NULL AND created_by IS NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='couple_albums_visibility_check' AND conrelid='public.couple_albums'::regclass) THEN
    ALTER TABLE couple_albums ADD CONSTRAINT couple_albums_visibility_check CHECK (visibility IN ('shared','private'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='couple_albums_private_owner_check' AND conrelid='public.couple_albums'::regclass) THEN
    ALTER TABLE couple_albums ADD CONSTRAINT couple_albums_private_owner_check CHECK (visibility <> 'private' OR owner_user_id IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='couple_photos_visibility_check' AND conrelid='public.couple_photos'::regclass) THEN
    ALTER TABLE couple_photos ADD CONSTRAINT couple_photos_visibility_check CHECK (visibility IN ('shared','private'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='couple_photos_private_owner_check' AND conrelid='public.couple_photos'::regclass) THEN
    ALTER TABLE couple_photos ADD CONSTRAINT couple_photos_private_owner_check CHECK (visibility <> 'private' OR owner_user_id IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='couple_photos_thumbnail_key_scope_check' AND conrelid='public.couple_photos'::regclass) THEN
    ALTER TABLE couple_photos ADD CONSTRAINT couple_photos_thumbnail_key_scope_check
      CHECK (thumbnail_key IS NULL OR thumbnail_key LIKE 'couples/' || couple_id::text || '/thumbnails/%');
  END IF;
END $$;

ALTER TABLE couple_photos DROP CONSTRAINT IF EXISTS couple_photos_byte_size_check;
ALTER TABLE couple_photos ADD CONSTRAINT couple_photos_byte_size_check CHECK (byte_size BETWEEN 1 AND 41943040);
CREATE INDEX IF NOT EXISTS couple_photos_visibility_owner_idx ON couple_photos(couple_id,visibility,owner_user_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS couple_albums_visibility_owner_idx ON couple_albums(couple_id,visibility,owner_user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS couple_album_photos (
  couple_id UUID NOT NULL,
  album_id UUID NOT NULL,
  photo_id UUID NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (couple_id,album_id,photo_id),
  FOREIGN KEY (couple_id,album_id) REFERENCES couple_albums(couple_id,id) ON DELETE CASCADE,
  FOREIGN KEY (couple_id,photo_id) REFERENCES couple_photos(couple_id,id) ON DELETE CASCADE,
  CHECK (sort_order BETWEEN -100000 AND 100000)
);
CREATE INDEX IF NOT EXISTS couple_album_photos_order_idx ON couple_album_photos(couple_id,album_id,sort_order,created_at,photo_id);
INSERT INTO couple_album_photos(couple_id,album_id,photo_id,sort_order)
SELECT couple_id,album_id,id,sort_order FROM couple_photos WHERE album_id IS NOT NULL
ON CONFLICT (couple_id,album_id,photo_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS couple_photo_calendar_links (
  couple_id UUID NOT NULL,
  photo_id UUID NOT NULL,
  calendar_event_id UUID NOT NULL,
  occurrence_start TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (couple_id,photo_id) REFERENCES couple_photos(couple_id,id) ON DELETE CASCADE,
  FOREIGN KEY (couple_id,calendar_event_id) REFERENCES calendar_events(couple_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS couple_photo_calendar_series_unique
  ON couple_photo_calendar_links(couple_id,photo_id,calendar_event_id) WHERE occurrence_start IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS couple_photo_calendar_occurrence_unique
  ON couple_photo_calendar_links(couple_id,photo_id,calendar_event_id,occurrence_start) WHERE occurrence_start IS NOT NULL;
CREATE INDEX IF NOT EXISTS couple_photo_calendar_event_idx
  ON couple_photo_calendar_links(couple_id,calendar_event_id,occurrence_start,created_at DESC);
INSERT INTO couple_photo_calendar_links(couple_id,photo_id,calendar_event_id,created_by)
SELECT couple_id,id,calendar_event_id,created_by FROM couple_photos WHERE calendar_event_id IS NOT NULL
ON CONFLICT DO NOTHING;
ALTER TABLE couple_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_photos FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_albums ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_albums FORCE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS couple_photo_uploads (
  id UUID PRIMARY KEY,
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pending_key TEXT NOT NULL UNIQUE,
  declared_type TEXT NOT NULL CHECK (declared_type IN ('image/jpeg','image/png','image/webp','image/heic','image/heif')),
  visibility TEXT NOT NULL CHECK (visibility IN ('shared','private')),
  album_id UUID,
  entry_id UUID,
  calendar_event_id UUID,
  occurrence_start TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '1 hour'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (couple_id,album_id) REFERENCES couple_albums(couple_id,id) ON DELETE SET NULL (album_id),
  FOREIGN KEY (couple_id,entry_id) REFERENCES couple_entries(couple_id,id) ON DELETE SET NULL (entry_id),
  FOREIGN KEY (couple_id,calendar_event_id) REFERENCES calendar_events(couple_id,id) ON DELETE SET NULL (calendar_event_id),
  CHECK (occurrence_start IS NULL OR calendar_event_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS couple_photo_uploads_expiry_idx ON couple_photo_uploads(expires_at);

-- Keep old readers compatible while the join table becomes the source of album membership.
CREATE OR REPLACE FUNCTION two_sync_legacy_photo_album() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    UPDATE couple_photos SET album_id=NULL WHERE couple_id=OLD.couple_id AND id=OLD.photo_id AND album_id=OLD.album_id;
    RETURN OLD;
  END IF;
  UPDATE couple_photos SET album_id=NEW.album_id,sort_order=NEW.sort_order WHERE couple_id=NEW.couple_id AND id=NEW.photo_id;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS two_sync_legacy_photo_album ON couple_album_photos;
CREATE TRIGGER two_sync_legacy_photo_album AFTER INSERT OR UPDATE OF album_id,sort_order OR DELETE ON couple_album_photos
FOR EACH ROW EXECUTE FUNCTION two_sync_legacy_photo_album();

CREATE OR REPLACE FUNCTION two_validate_photo_visibility() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.visibility='private' AND NEW.owner_user_id IS NULL THEN
    RAISE EXCEPTION 'Private photo must have an owner' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM couple_album_photos link JOIN couple_albums album
      ON album.couple_id=link.couple_id AND album.id=link.album_id
    WHERE link.couple_id=NEW.couple_id AND link.photo_id=NEW.id
      AND (album.visibility<>NEW.visibility OR (NEW.visibility='private' AND album.owner_user_id<>NEW.owner_user_id))
  ) THEN RAISE EXCEPTION 'Photo and album visibility must match' USING ERRCODE='23514'; END IF;
  IF NEW.visibility='private' AND (
    EXISTS (SELECT 1 FROM couples WHERE id=NEW.couple_id AND cover_photo_id=NEW.id)
    OR EXISTS (SELECT 1 FROM couple_trips WHERE couple_id=NEW.couple_id AND cover_photo_id=NEW.id)
  ) THEN RAISE EXCEPTION 'A shared cover photo cannot become private' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS two_validate_photo_visibility ON couple_photos;
CREATE TRIGGER two_validate_photo_visibility BEFORE INSERT OR UPDATE OF couple_id,visibility,owner_user_id ON couple_photos
FOR EACH ROW EXECUTE FUNCTION two_validate_photo_visibility();

CREATE OR REPLACE FUNCTION two_validate_album_photo_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE photo_visibility TEXT; photo_owner UUID; album_visibility TEXT; album_owner UUID;
BEGIN
  SELECT visibility,owner_user_id INTO photo_visibility,photo_owner FROM couple_photos WHERE couple_id=NEW.couple_id AND id=NEW.photo_id;
  SELECT visibility,owner_user_id INTO album_visibility,album_owner FROM couple_albums WHERE couple_id=NEW.couple_id AND id=NEW.album_id;
  IF photo_visibility IS NULL OR album_visibility IS NULL OR photo_visibility<>album_visibility
    OR (photo_visibility='private' AND (photo_owner IS NULL OR photo_owner<>album_owner)) THEN
    RAISE EXCEPTION 'Photo and album access scopes do not match' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS two_validate_album_photo_link ON couple_album_photos;
CREATE TRIGGER two_validate_album_photo_link BEFORE INSERT OR UPDATE ON couple_album_photos
FOR EACH ROW EXECUTE FUNCTION two_validate_album_photo_link();

CREATE OR REPLACE FUNCTION two_validate_photo_album_cover() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE photo_visibility TEXT; photo_owner UUID;
BEGIN
  IF NEW.cover_photo_id IS NULL THEN RETURN NEW; END IF;
  SELECT visibility,owner_user_id INTO photo_visibility,photo_owner FROM couple_photos WHERE couple_id=NEW.couple_id AND id=NEW.cover_photo_id;
  IF photo_visibility IS NULL OR photo_visibility<>NEW.visibility
    OR (NEW.visibility='private' AND (NEW.owner_user_id IS NULL OR NEW.owner_user_id<>photo_owner))
    OR NOT EXISTS (SELECT 1 FROM couple_album_photos WHERE couple_id=NEW.couple_id AND album_id=NEW.id AND photo_id=NEW.cover_photo_id) THEN
    RAISE EXCEPTION 'Album cover must be a linked photo with matching visibility' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS two_validate_photo_album_cover ON couple_albums;
CREATE TRIGGER two_validate_photo_album_cover BEFORE INSERT OR UPDATE OF cover_photo_id,visibility,owner_user_id ON couple_albums
FOR EACH ROW EXECUTE FUNCTION two_validate_photo_album_cover();

CREATE OR REPLACE FUNCTION two_validate_photo_upload_scope() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE album_visibility TEXT; album_owner UUID;
BEGIN
  IF NEW.user_id::text IS DISTINCT FROM NULLIF(current_setting('app.user_id',true),'')
    OR NEW.couple_id::text IS DISTINCT FROM NULLIF(current_setting('app.couple_id',true),'') THEN
    RAISE EXCEPTION 'Photo upload owner scope is invalid' USING ERRCODE='23514';
  END IF;
  IF NEW.album_id IS NOT NULL THEN
    SELECT visibility,owner_user_id INTO album_visibility,album_owner FROM couple_albums
      WHERE couple_id=NEW.couple_id AND id=NEW.album_id;
    IF album_visibility IS DISTINCT FROM NEW.visibility
      OR (NEW.visibility='private' AND album_owner IS DISTINCT FROM NEW.user_id) THEN
      RAISE EXCEPTION 'Upload and album access scopes do not match' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS two_validate_photo_upload_scope ON couple_photo_uploads;
CREATE TRIGGER two_validate_photo_upload_scope BEFORE INSERT OR UPDATE ON couple_photo_uploads
FOR EACH ROW EXECUTE FUNCTION two_validate_photo_upload_scope();

CREATE OR REPLACE FUNCTION two_validate_shared_photo_cover() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE photo_visibility TEXT;
BEGIN
  IF NEW.cover_photo_id IS NULL THEN RETURN NEW; END IF;
  SELECT visibility INTO photo_visibility FROM couple_photos WHERE couple_id=NEW.id AND id=NEW.cover_photo_id;
  IF photo_visibility IS DISTINCT FROM 'shared' THEN RAISE EXCEPTION 'Shared cover must reference a shared photo' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS two_validate_shared_photo_cover ON couples;
CREATE TRIGGER two_validate_shared_photo_cover BEFORE INSERT OR UPDATE OF cover_photo_id ON couples
FOR EACH ROW EXECUTE FUNCTION two_validate_shared_photo_cover();
CREATE OR REPLACE FUNCTION two_validate_shared_trip_cover() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE photo_visibility TEXT;
BEGIN
  IF NEW.cover_photo_id IS NULL THEN RETURN NEW; END IF;
  SELECT visibility INTO photo_visibility FROM couple_photos WHERE couple_id=NEW.couple_id AND id=NEW.cover_photo_id;
  IF photo_visibility IS DISTINCT FROM 'shared' THEN RAISE EXCEPTION 'Trip cover must reference a shared photo' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS two_validate_shared_trip_cover ON couple_trips;
CREATE TRIGGER two_validate_shared_trip_cover BEFORE INSERT OR UPDATE OF cover_photo_id ON couple_trips
FOR EACH ROW EXECUTE FUNCTION two_validate_shared_trip_cover();

ALTER TABLE couple_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_photos FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_albums ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_albums FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_album_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_album_photos FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_photo_calendar_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_photo_calendar_links FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_photo_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_photo_uploads FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS two_photos_isolation ON couple_photos;
CREATE POLICY two_photos_isolation ON couple_photos FOR ALL
USING (couple_id::text=NULLIF(current_setting('app.couple_id',true),'')
  AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
  AND (visibility='shared' OR owner_user_id::text=NULLIF(current_setting('app.user_id',true),'')))
WITH CHECK (couple_id::text=NULLIF(current_setting('app.couple_id',true),'')
  AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
  AND (visibility='shared' OR owner_user_id::text=NULLIF(current_setting('app.user_id',true),'')));
DROP POLICY IF EXISTS two_couple_albums_access ON couple_albums;
CREATE POLICY two_couple_albums_access ON couple_albums FOR ALL
USING (couple_id::text=NULLIF(current_setting('app.couple_id',true),'')
  AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
  AND (visibility='shared' OR owner_user_id::text=NULLIF(current_setting('app.user_id',true),'')))
WITH CHECK (couple_id::text=NULLIF(current_setting('app.couple_id',true),'')
  AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
  AND (visibility='shared' OR owner_user_id::text=NULLIF(current_setting('app.user_id',true),'')));

DROP POLICY IF EXISTS two_couple_album_photos_access ON couple_album_photos;
CREATE POLICY two_couple_album_photos_access ON couple_album_photos FOR ALL
USING (couple_id::text=NULLIF(current_setting('app.couple_id',true),'')
 AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
 AND EXISTS (SELECT 1 FROM couple_photos p WHERE p.couple_id=couple_album_photos.couple_id AND p.id=couple_album_photos.photo_id)
 AND EXISTS (SELECT 1 FROM couple_albums a WHERE a.couple_id=couple_album_photos.couple_id AND a.id=couple_album_photos.album_id))
WITH CHECK (couple_id::text=NULLIF(current_setting('app.couple_id',true),'')
 AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
 AND EXISTS (SELECT 1 FROM couple_photos p WHERE p.couple_id=couple_album_photos.couple_id AND p.id=couple_album_photos.photo_id)
 AND EXISTS (SELECT 1 FROM couple_albums a WHERE a.couple_id=couple_album_photos.couple_id AND a.id=couple_album_photos.album_id));

DROP POLICY IF EXISTS two_photo_calendar_links_access ON couple_photo_calendar_links;
CREATE POLICY two_photo_calendar_links_access ON couple_photo_calendar_links FOR ALL
USING (couple_id::text=NULLIF(current_setting('app.couple_id',true),'')
 AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
 AND EXISTS (SELECT 1 FROM couple_photos p WHERE p.couple_id=couple_photo_calendar_links.couple_id AND p.id=couple_photo_calendar_links.photo_id))
WITH CHECK (couple_id::text=NULLIF(current_setting('app.couple_id',true),'')
 AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
 AND EXISTS (SELECT 1 FROM couple_photos p WHERE p.couple_id=couple_photo_calendar_links.couple_id AND p.id=couple_photo_calendar_links.photo_id));

ALTER TABLE couple_photo_uploads DROP CONSTRAINT IF EXISTS couple_photo_uploads_visibility_check;
ALTER TABLE couple_photo_uploads ADD CONSTRAINT couple_photo_uploads_visibility_check CHECK (visibility IN ('shared','private'));
DROP POLICY IF EXISTS two_photo_uploads_select ON couple_photo_uploads;
CREATE POLICY two_photo_uploads_select ON couple_photo_uploads FOR SELECT
USING ((user_id::text=NULLIF(current_setting('app.user_id',true),'') AND couple_id::text=NULLIF(current_setting('app.couple_id',true),'')) OR current_setting('app.storage_worker',true)='1');
DROP POLICY IF EXISTS two_photo_uploads_insert ON couple_photo_uploads;
CREATE POLICY two_photo_uploads_insert ON couple_photo_uploads FOR INSERT
WITH CHECK (user_id::text=NULLIF(current_setting('app.user_id',true),'') AND couple_id::text=NULLIF(current_setting('app.couple_id',true),''));
DROP POLICY IF EXISTS two_photo_uploads_update ON couple_photo_uploads;
CREATE POLICY two_photo_uploads_update ON couple_photo_uploads FOR UPDATE
USING (user_id::text=NULLIF(current_setting('app.user_id',true),'') AND couple_id::text=NULLIF(current_setting('app.couple_id',true),''))
WITH CHECK (user_id::text=NULLIF(current_setting('app.user_id',true),'') AND couple_id::text=NULLIF(current_setting('app.couple_id',true),''));
DROP POLICY IF EXISTS two_photo_uploads_delete ON couple_photo_uploads;
CREATE POLICY two_photo_uploads_delete ON couple_photo_uploads FOR DELETE
USING ((user_id::text=NULLIF(current_setting('app.user_id',true),'') AND couple_id::text=NULLIF(current_setting('app.couple_id',true),'')) OR current_setting('app.storage_worker',true)='1');

DROP POLICY IF EXISTS two_storage_deletions_insert ON object_storage_deletions;
CREATE POLICY two_storage_deletions_insert ON object_storage_deletions FOR INSERT
WITH CHECK (
 (object_key LIKE 'couples/'||NULLIF(current_setting('app.couple_id',true),'')||'/%' AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL)
 OR (object_key LIKE 'pending/couples/'||NULLIF(current_setting('app.couple_id',true),'')||'/%' AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL)
 OR (current_setting('app.storage_worker',true)='1' AND object_key LIKE 'pending/couples/%')
 OR object_key LIKE 'avatars/'||NULLIF(current_setting('app.user_id',true),'')||'/%'
 OR object_key LIKE 'wishlists/'||NULLIF(current_setting('app.user_id',true),'')||'/%'
);
ALTER TABLE object_storage_deletions DROP CONSTRAINT IF EXISTS object_storage_deletions_object_key_check;
ALTER TABLE object_storage_deletions ADD CONSTRAINT object_storage_deletions_object_key_check
  CHECK (object_key LIKE 'avatars/%' OR object_key LIKE 'couples/%' OR object_key LIKE 'pending/couples/%' OR object_key LIKE 'wishlists/%');

-- Pending uploads are safe to delete after their presigned form has expired.
CREATE OR REPLACE FUNCTION two_enqueue_expired_photo_uploads() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE queued integer;
BEGIN
  INSERT INTO object_storage_deletions(object_key)
  SELECT pending_key FROM couple_photo_uploads WHERE expires_at < NOW()
  ON CONFLICT (object_key) DO NOTHING;
  GET DIAGNOSTICS queued = ROW_COUNT;
  DELETE FROM couple_photo_uploads WHERE expires_at < NOW();
  RETURN queued;
END $$;

-- 2026120918_notification_web_push.sql — cumulative schema reference.
ALTER TABLE user_notification_settings
  ADD COLUMN IF NOT EXISTS time_zone TEXT NOT NULL DEFAULT 'UTC',
  ADD COLUMN IF NOT EXISTS quiet_hours_start TIME,
  ADD COLUMN IF NOT EXISTS quiet_hours_end TIME;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.user_notification_settings'::regclass AND conname='user_notification_settings_time_zone_check') THEN
    ALTER TABLE user_notification_settings ADD CONSTRAINT user_notification_settings_time_zone_check CHECK (
      char_length(time_zone) BETWEEN 1 AND 100 AND time_zone ~ '^[A-Za-z0-9._+-]+(/[A-Za-z0-9._+-]+)*$' AND position('..' IN time_zone) = 0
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, endpoint_hash), UNIQUE (user_id, id)
);
CREATE INDEX IF NOT EXISTS user_push_subscriptions_user_idx ON user_push_subscriptions(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS notification_user_queue (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), lease_until TIMESTAMPTZ, lease_token UUID,
  failures SMALLINT NOT NULL DEFAULT 0 CHECK (failures BETWEEN 0 AND 12), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((lease_until IS NULL AND lease_token IS NULL) OR (lease_until IS NOT NULL AND lease_token IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS notification_user_queue_due_idx ON notification_user_queue(next_run_at, user_id) WHERE lease_until IS NULL;
CREATE INDEX IF NOT EXISTS notification_user_queue_lease_idx ON notification_user_queue(lease_until, user_id) WHERE lease_until IS NOT NULL;

CREATE TABLE IF NOT EXISTS notification_delivery_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subscription_id UUID NOT NULL, delivery_key TEXT NOT NULL CHECK (char_length(delivery_key) BETWEEN 1 AND 240),
  kind TEXT NOT NULL CHECK (kind IN ('event', 'birthday', 'anniversary', 'trip', 'task')),
  scheduled_at TIMESTAMPTZ NOT NULL, next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 12), lease_until TIMESTAMPTZ, lease_token UUID,
  delivered_at TIMESTAMPTZ, dead_at TIMESTAMPTZ, last_status SMALLINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (user_id, subscription_id) REFERENCES user_push_subscriptions(user_id, id) ON DELETE CASCADE,
  UNIQUE (user_id, subscription_id, delivery_key),
  CHECK ((lease_until IS NULL AND lease_token IS NULL) OR (lease_until IS NOT NULL AND lease_token IS NOT NULL)),
  CHECK (delivered_at IS NULL OR dead_at IS NULL), CHECK (last_status IS NULL OR last_status BETWEEN 100 AND 599)
);
CREATE INDEX IF NOT EXISTS notification_delivery_outbox_due_idx ON notification_delivery_outbox(next_attempt_at, id)
  WHERE delivered_at IS NULL AND dead_at IS NULL;
CREATE INDEX IF NOT EXISTS notification_delivery_outbox_lease_idx ON notification_delivery_outbox(lease_until, id)
  WHERE delivered_at IS NULL AND dead_at IS NULL AND lease_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS notification_delivery_outbox_user_idx ON notification_delivery_outbox(user_id, created_at DESC);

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
  USING (current_setting('app.notification_worker', true) = '1') WITH CHECK (current_setting('app.notification_worker', true) = '1');
DROP POLICY IF EXISTS two_notification_user_queue_worker ON notification_user_queue;
CREATE POLICY two_notification_user_queue_worker ON notification_user_queue FOR ALL
  USING (current_setting('app.notification_worker', true) = '1') WITH CHECK (current_setting('app.notification_worker', true) = '1');
DROP POLICY IF EXISTS two_notification_user_queue_self_insert ON notification_user_queue;
CREATE POLICY two_notification_user_queue_self_insert ON notification_user_queue FOR INSERT
  WITH CHECK (user_id::text = NULLIF(current_setting('app.user_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_notification_delivery_outbox_worker ON notification_delivery_outbox;
CREATE POLICY two_notification_delivery_outbox_worker ON notification_delivery_outbox FOR ALL
  USING (current_setting('app.notification_worker', true) = '1') WITH CHECK (current_setting('app.notification_worker', true) = '1');

-- 2026120919_photo_album_legacy_write_compat.sql — cumulative schema reference.
-- Keep the legacy single-album columns coherent if the previous application
-- binary is restored after 0917 made the join table authoritative.
-- The trigger is invoker-rights and relies on the request's existing RLS context.
CREATE OR REPLACE FUNCTION two_sync_photo_album_from_legacy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- The 0917 join-table trigger updates couple_photos. Do not recurse back into
  -- the join table for that nested write.
  IF pg_trigger_depth() > 1 THEN RETURN NEW; END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.couple_id IS DISTINCT FROM NEW.couple_id OR OLD.album_id IS DISTINCT FROM NEW.album_id THEN
      IF OLD.album_id IS NOT NULL THEN
        DELETE FROM couple_album_photos
        WHERE couple_id = OLD.couple_id AND album_id = OLD.album_id AND photo_id = OLD.id;
      END IF;
    END IF;
  END IF;

  IF NEW.album_id IS NOT NULL THEN
    INSERT INTO couple_album_photos (couple_id, album_id, photo_id, sort_order)
    VALUES (NEW.couple_id, NEW.album_id, NEW.id, NEW.sort_order)
    ON CONFLICT (couple_id, album_id, photo_id)
    DO UPDATE SET sort_order = EXCLUDED.sort_order;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS two_sync_photo_album_from_legacy ON couple_photos;
CREATE TRIGGER two_sync_photo_album_from_legacy
AFTER INSERT OR UPDATE OF couple_id, album_id, sort_order ON couple_photos
FOR EACH ROW EXECUTE FUNCTION two_sync_photo_album_from_legacy();

-- 2026121201_trip_booking_attachments.sql — cumulative schema reference.
-- Pair-scoped private files for travel bookings. Existing bookings and finance
-- records are retained; only additive columns and a new attachment table are added.
ALTER TABLE trip_bookings
  ADD COLUMN IF NOT EXISTS departure TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS arrival TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'planned';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.trip_bookings'::regclass AND conname='trip_bookings_departure_check') THEN
    ALTER TABLE trip_bookings ADD CONSTRAINT trip_bookings_departure_check CHECK (char_length(departure) <= 240);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.trip_bookings'::regclass AND conname='trip_bookings_arrival_check') THEN
    ALTER TABLE trip_bookings ADD CONSTRAINT trip_bookings_arrival_check CHECK (char_length(arrival) <= 240);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.trip_bookings'::regclass AND conname='trip_bookings_status_check') THEN
    ALTER TABLE trip_bookings ADD CONSTRAINT trip_bookings_status_check CHECK (status IN ('planned','confirmed','cancelled','completed'));
  END IF;
END $$;

ALTER TABLE trip_bookings DROP CONSTRAINT IF EXISTS trip_bookings_booking_type_check;
ALTER TABLE trip_bookings ADD CONSTRAINT trip_bookings_booking_type_check
  CHECK (booking_type IN ('flight','train','bus','lodging','apartment','car','transfer','restaurant','tour','other'));

CREATE TABLE IF NOT EXISTS trip_booking_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL,
  trip_id UUID NOT NULL,
  booking_id UUID NOT NULL,
  file_name TEXT NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 240),
  content_type TEXT NOT NULL CHECK (content_type IN ('application/pdf','image/jpeg','image/png','image/webp','image/heic','image/heif')),
  byte_size BIGINT NOT NULL CHECK (byte_size BETWEEN 1 AND 20971520),
  object_key TEXT NOT NULL UNIQUE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, id),
  FOREIGN KEY (couple_id, trip_id) REFERENCES couple_trips(couple_id, id) ON DELETE CASCADE,
  FOREIGN KEY (couple_id, booking_id) REFERENCES trip_bookings(couple_id, id) ON DELETE CASCADE,
  CHECK (object_key = 'trips/' || couple_id::text || '/bookings/' || booking_id::text || '/' || id::text)
);
CREATE INDEX IF NOT EXISTS trip_booking_attachments_booking_idx
  ON trip_booking_attachments(couple_id, booking_id, created_at, id);

ALTER TABLE trip_booking_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE trip_booking_attachments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS two_trip_booking_attachments_access ON trip_booking_attachments;
CREATE POLICY two_trip_booking_attachments_access ON trip_booking_attachments FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);

CREATE OR REPLACE FUNCTION two_enqueue_trip_booking_attachment_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO object_storage_deletions(object_key) VALUES (OLD.object_key) ON CONFLICT (object_key) DO NOTHING;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS two_trip_booking_attachment_deletion ON trip_booking_attachments;
CREATE TRIGGER two_trip_booking_attachment_deletion
BEFORE DELETE ON trip_booking_attachments FOR EACH ROW
EXECUTE FUNCTION two_enqueue_trip_booking_attachment_deletion();

DROP POLICY IF EXISTS two_storage_deletions_insert ON object_storage_deletions;
CREATE POLICY two_storage_deletions_insert ON object_storage_deletions FOR INSERT WITH CHECK (
  (object_key LIKE 'couples/' || NULLIF(current_setting('app.couple_id', true), '') || '/%' AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  OR (object_key LIKE 'pending/couples/' || NULLIF(current_setting('app.couple_id', true), '') || '/%' AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  OR (current_setting('app.storage_worker', true) = '1' AND object_key LIKE 'pending/couples/%')
  OR object_key LIKE 'avatars/' || NULLIF(current_setting('app.user_id', true), '') || '/%'
  OR object_key LIKE 'wishlists/' || NULLIF(current_setting('app.user_id', true), '') || '/%'
  OR (object_key LIKE 'trips/' || NULLIF(current_setting('app.couple_id', true), '') || '/bookings/%' AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
);
ALTER TABLE object_storage_deletions DROP CONSTRAINT IF EXISTS object_storage_deletions_object_key_check;
ALTER TABLE object_storage_deletions ADD CONSTRAINT object_storage_deletions_object_key_check CHECK (
  object_key LIKE 'avatars/%' OR object_key LIKE 'couples/%' OR object_key LIKE 'pending/couples/%' OR object_key LIKE 'wishlists/%'
  OR object_key ~ '^trips/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/bookings/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
);

-- 2026121202_outbox_conflict_visibility.sql — cumulative schema reference.
-- Avoid explicit conflict-target lookups against rows hidden by FORCE RLS.
-- Runtime users may enqueue only keys admitted by the existing INSERT policy;
-- targetless DO NOTHING preserves idempotency without requiring SELECT visibility.
CREATE OR REPLACE FUNCTION two_enqueue_expired_photo_uploads() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE queued integer;
BEGIN
  INSERT INTO object_storage_deletions(object_key)
  SELECT pending_key FROM couple_photo_uploads WHERE expires_at < NOW()
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS queued = ROW_COUNT;
  DELETE FROM couple_photo_uploads WHERE expires_at < NOW();
  RETURN queued;
END $$;

CREATE OR REPLACE FUNCTION two_enqueue_trip_booking_attachment_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO object_storage_deletions(object_key) VALUES (OLD.object_key) ON CONFLICT DO NOTHING;
  RETURN OLD;
END $$;
