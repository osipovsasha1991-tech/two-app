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
