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
