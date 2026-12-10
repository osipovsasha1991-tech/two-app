-- Add profile, preference, wishlist, relationship-date and calendar data without
-- rewriting existing user or couple records.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS birthday DATE;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS gender TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS city TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_gender_allowed') THEN
    ALTER TABLE profiles ADD CONSTRAINT profiles_gender_allowed
      CHECK (gender IS NULL OR gender IN ('woman', 'man', 'non_binary', 'unspecified'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_city_length') THEN
    ALTER TABLE profiles ADD CONSTRAINT profiles_city_length
      CHECK (city IS NULL OR char_length(city) <= 120);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS user_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_key TEXT NOT NULL CHECK (char_length(category_key) BETWEEN 1 AND 64),
  category_label TEXT NOT NULL CHECK (char_length(category_label) BETWEEN 1 AND 100),
  answer TEXT NOT NULL CHECK (char_length(answer) BETWEEN 1 AND 1000),
  visibility TEXT NOT NULL DEFAULT 'partner' CHECK (visibility IN ('private', 'partner')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS user_preferences_owner_idx ON user_preferences(user_id, category_key, created_at);

CREATE TABLE IF NOT EXISTS wishlist_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 180),
  url TEXT CHECK (url IS NULL OR char_length(url) <= 2048),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 3000),
  image_key TEXT,
  price NUMERIC(12,2) CHECK (price IS NULL OR price >= 0),
  currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency ~ '^[A-Z]{3}$'),
  priority SMALLINT NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3),
  category TEXT NOT NULL DEFAULT 'other' CHECK (char_length(category) <= 60),
  status TEXT NOT NULL DEFAULT 'want' CHECK (status IN ('want', 'received', 'archived')),
  visibility TEXT NOT NULL DEFAULT 'partner' CHECK (visibility IN ('private', 'partner')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS wishlist_items_owner_created_idx ON wishlist_items(owner_user_id, created_at DESC);

-- Kept separate so a wishlist owner cannot learn that a surprise is planned.
CREATE TABLE IF NOT EXISTS wishlist_surprises (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wishlist_item_id UUID NOT NULL REFERENCES wishlist_items(id) ON DELETE CASCADE,
  planner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (wishlist_item_id, planner_user_id)
);
CREATE INDEX IF NOT EXISTS wishlist_surprises_planner_idx ON wishlist_surprises(planner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS relationship_dates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('relationship_start', 'first_kiss', 'first_sex', 'wedding', 'custom')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  event_date DATE NOT NULL,
  show_in_calendar BOOLEAN NOT NULL DEFAULT TRUE,
  show_on_home BOOLEAN NOT NULL DEFAULT TRUE,
  sensitive BOOLEAN NOT NULL DEFAULT FALSE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS relationship_dates_couple_date_idx ON relationship_dates(couple_id, event_date);
CREATE UNIQUE INDEX IF NOT EXISTS relationship_dates_unique_standard_kind_idx ON relationship_dates(couple_id, kind) WHERE kind <> 'custom';

CREATE TABLE IF NOT EXISTS couple_children (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  display_name TEXT CHECK (display_name IS NULL OR char_length(display_name) <= 80),
  birthday DATE NOT NULL,
  show_in_calendar BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS couple_children_couple_birthday_idx ON couple_children(couple_id, birthday);

CREATE TABLE IF NOT EXISTS calendar_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  couple_id UUID REFERENCES couples(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 180),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 5000),
  category TEXT NOT NULL DEFAULT 'other' CHECK (char_length(category) <= 60),
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ,
  all_day BOOLEAN NOT NULL DEFAULT FALSE,
  location TEXT CHECK (location IS NULL OR char_length(location) <= 240),
  url TEXT CHECK (url IS NULL OR char_length(url) <= 2048),
  recurrence JSONB NOT NULL DEFAULT '{"frequency":"none"}'::jsonb,
  reminders JSONB NOT NULL DEFAULT '[]'::jsonb,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'partner')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((owner_user_id IS NOT NULL AND couple_id IS NULL) OR (owner_user_id IS NULL AND couple_id IS NOT NULL)),
  CHECK (ends_at IS NULL OR ends_at >= starts_at)
);
CREATE INDEX IF NOT EXISTS calendar_events_owner_start_idx ON calendar_events(owner_user_id, starts_at) WHERE owner_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS calendar_events_couple_start_idx ON calendar_events(couple_id, starts_at) WHERE couple_id IS NOT NULL;

ALTER TABLE user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE wishlist_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE wishlist_items FORCE ROW LEVEL SECURITY;
ALTER TABLE wishlist_surprises ENABLE ROW LEVEL SECURITY;
ALTER TABLE wishlist_surprises FORCE ROW LEVEL SECURITY;
ALTER TABLE relationship_dates ENABLE ROW LEVEL SECURITY;
ALTER TABLE relationship_dates FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_children ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_children FORCE ROW LEVEL SECURITY;
ALTER TABLE calendar_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS two_preferences_select ON user_preferences;
CREATE POLICY two_preferences_select ON user_preferences FOR SELECT USING (
  user_id::text = NULLIF(current_setting('app.user_id', true), '') OR (
    visibility = 'partner' AND EXISTS (
      SELECT 1 FROM couple_members cm
      WHERE cm.user_id = user_preferences.user_id
        AND cm.couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
    )
  )
);
DROP POLICY IF EXISTS two_preferences_owner_write ON user_preferences;
CREATE POLICY two_preferences_owner_write ON user_preferences FOR ALL
USING (user_id::text = NULLIF(current_setting('app.user_id', true), ''))
WITH CHECK (user_id::text = NULLIF(current_setting('app.user_id', true), ''));

DROP POLICY IF EXISTS two_wishlist_select ON wishlist_items;
CREATE POLICY two_wishlist_select ON wishlist_items FOR SELECT USING (
  owner_user_id::text = NULLIF(current_setting('app.user_id', true), '') OR (
    visibility = 'partner' AND EXISTS (
      SELECT 1 FROM couple_members cm
      WHERE cm.user_id = wishlist_items.owner_user_id
        AND cm.couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
    )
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
  planner_user_id::text = NULLIF(current_setting('app.user_id', true), '')
  AND EXISTS (
    SELECT 1 FROM wishlist_items wi
    JOIN couple_members owner_member ON owner_member.user_id = wi.owner_user_id
    WHERE wi.id = wishlist_item_id
      AND wi.owner_user_id <> wishlist_surprises.planner_user_id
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
USING (
  owner_user_id::text = NULLIF(current_setting('app.user_id', true), '')
  OR (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
)
WITH CHECK (
  (owner_user_id::text = NULLIF(current_setting('app.user_id', true), '') AND couple_id IS NULL)
  OR (owner_user_id IS NULL AND couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
);
