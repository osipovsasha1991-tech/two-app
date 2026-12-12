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
