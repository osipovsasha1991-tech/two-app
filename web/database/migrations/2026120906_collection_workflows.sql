-- Extend the existing shared-entry model with typed collection items,
-- stable ordering and an optional link to a shared calendar event.
ALTER TABLE couple_entries ADD COLUMN IF NOT EXISTS collection_category TEXT;
ALTER TABLE couple_entries ADD COLUMN IF NOT EXISTS calendar_event_id UUID;
ALTER TABLE couple_entries ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'couple_entries_collection_category_allowed'
      AND conrelid = 'public.couple_entries'::regclass
  ) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_collection_category_allowed
      CHECK (
        (kind = 'collection' AND (collection_category IS NULL OR collection_category IN ('recipe', 'travel', 'shopping', 'date_idea', 'media', 'task', 'goal', 'other')))
        OR (kind <> 'collection' AND collection_category IS NULL)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'couple_entries_sort_order_range'
      AND conrelid = 'public.couple_entries'::regclass
  ) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_sort_order_range
      CHECK (sort_order BETWEEN -1000000 AND 1000000);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'calendar_events_couple_id_unique'
      AND conrelid = 'public.calendar_events'::regclass
  ) THEN
    ALTER TABLE calendar_events ADD CONSTRAINT calendar_events_couple_id_unique UNIQUE (couple_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'couple_entries_calendar_event_scope_fk'
      AND conrelid = 'public.couple_entries'::regclass
  ) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_calendar_event_scope_fk
      FOREIGN KEY (couple_id, calendar_event_id)
      REFERENCES calendar_events(couple_id, id)
      ON DELETE SET NULL (calendar_event_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS couple_entries_collection_order_idx
  ON couple_entries (couple_id, collection_category, sort_order, created_at DESC)
  WHERE kind = 'collection';
