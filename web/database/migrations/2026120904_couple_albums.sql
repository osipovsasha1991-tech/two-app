-- Promote existing memory entries to explicit albums and link photos without
-- deleting or replacing any entry or S3 object.
CREATE TABLE IF NOT EXISTS couple_albums (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 3000),
  starts_on DATE,
  ends_on DATE,
  cover_photo_id UUID,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on),
  UNIQUE (couple_id, id)
);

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
END $$;

CREATE INDEX IF NOT EXISTS couple_albums_couple_created_idx ON couple_albums(couple_id, created_at DESC);
CREATE INDEX IF NOT EXISTS couple_photos_album_order_idx ON couple_photos(album_id, sort_order, created_at) WHERE album_id IS NOT NULL;

-- The prior migrations FORCE RLS on these source tables. This migration is run
-- atomically by the guarded migration runner; take table locks before the
-- backfill so no application transaction can observe an RLS-disabled state.
-- Re-enable and force RLS before this migration can commit.
LOCK TABLE couple_entries, couple_photos IN ACCESS EXCLUSIVE MODE;
ALTER TABLE couple_entries DISABLE ROW LEVEL SECURITY;
ALTER TABLE couple_photos DISABLE ROW LEVEL SECURITY;

-- Preserve the existing memory records as editable album records using the same
-- stable UUID, then associate photos which already referenced those records.
INSERT INTO couple_albums (id, couple_id, title, description, starts_on, created_by, created_at, updated_at)
SELECT id, couple_id, title, body, starts_at::date, created_by, created_at, updated_at
FROM couple_entries
WHERE kind = 'memory'
ON CONFLICT (id) DO NOTHING;

UPDATE couple_photos p
SET album_id = p.entry_id
WHERE p.album_id IS NULL AND p.entry_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM couple_albums a WHERE a.id = p.entry_id AND a.couple_id = p.couple_id);

UPDATE couple_albums a
SET cover_photo_id = (
  SELECT p.id FROM couple_photos p
  WHERE p.album_id = a.id
  ORDER BY p.created_at DESC, p.id
  LIMIT 1
)
WHERE a.cover_photo_id IS NULL AND EXISTS (SELECT 1 FROM couple_photos p WHERE p.album_id = a.id);

ALTER TABLE couple_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE couple_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_photos FORCE ROW LEVEL SECURITY;

ALTER TABLE couple_albums ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_albums FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS two_couple_albums_access ON couple_albums;
CREATE POLICY two_couple_albums_access ON couple_albums FOR ALL
USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
