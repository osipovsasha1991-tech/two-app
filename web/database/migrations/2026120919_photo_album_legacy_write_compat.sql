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
