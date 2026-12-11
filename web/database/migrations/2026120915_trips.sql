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
