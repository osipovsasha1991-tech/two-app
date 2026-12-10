-- Link a shared trip event to one memories album without duplicating photos.
ALTER TABLE couple_albums ADD COLUMN IF NOT EXISTS calendar_event_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'couple_albums_calendar_event_scope_fk'
      AND conrelid = 'public.couple_albums'::regclass
  ) THEN
    ALTER TABLE couple_albums ADD CONSTRAINT couple_albums_calendar_event_scope_fk
      FOREIGN KEY (couple_id, calendar_event_id)
      REFERENCES calendar_events(couple_id, id)
      ON DELETE SET NULL (calendar_event_id);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS couple_albums_event_unique_idx
  ON couple_albums(couple_id, calendar_event_id)
  WHERE calendar_event_id IS NOT NULL;
