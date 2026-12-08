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
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS couple_photos_couple_created_idx
ON couple_photos (couple_id, created_at DESC);

CREATE INDEX IF NOT EXISTS couple_photos_entry_idx
ON couple_photos (entry_id) WHERE entry_id IS NOT NULL;

-- Transactional outbox: PostgreSQL changes are committed before retryable S3 cleanup.
CREATE TABLE IF NOT EXISTS object_storage_deletions (
    object_key TEXT PRIMARY KEY CHECK (object_key LIKE 'avatars/%' OR object_key LIKE 'couples/%'),
    enqueued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_attempt_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS object_storage_deletions_retry_idx
ON object_storage_deletions (next_attempt_at, object_key);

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
