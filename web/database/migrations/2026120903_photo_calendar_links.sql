-- Reuse private photo objects across memory albums and calendar events.
ALTER TABLE couple_photos ADD COLUMN IF NOT EXISTS calendar_event_id UUID;
ALTER TABLE couple_photos ADD COLUMN IF NOT EXISTS is_favorite BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'couple_photos_calendar_event_fk') THEN
    ALTER TABLE couple_photos ADD CONSTRAINT couple_photos_calendar_event_fk
      FOREIGN KEY (calendar_event_id) REFERENCES calendar_events(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS couple_photos_calendar_event_idx
  ON couple_photos(calendar_event_id) WHERE calendar_event_id IS NOT NULL;
