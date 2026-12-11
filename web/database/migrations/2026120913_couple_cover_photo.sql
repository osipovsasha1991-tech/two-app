-- Let each couple choose a private photo from its existing shared photo collection.
ALTER TABLE couples ADD COLUMN IF NOT EXISTS cover_photo_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'couples_cover_photo_scope_fk'
      AND conrelid = 'public.couples'::regclass
  ) THEN
    ALTER TABLE couples ADD CONSTRAINT couples_cover_photo_scope_fk
      FOREIGN KEY (id, cover_photo_id)
      REFERENCES couple_photos(couple_id, id)
      ON DELETE SET NULL (cover_photo_id);
  END IF;
END $$;
