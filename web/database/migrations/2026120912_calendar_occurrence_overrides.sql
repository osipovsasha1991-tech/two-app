-- Store an edited single recurrence occurrence alongside its existing tombstone row.
-- Existing rows keep override=NULL and continue to mean "this occurrence is deleted".
ALTER TABLE calendar_event_exceptions
  ADD COLUMN IF NOT EXISTS override JSONB;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'calendar_event_exceptions_override_object'
      AND conrelid = 'public.calendar_event_exceptions'::regclass
  ) THEN
    ALTER TABLE calendar_event_exceptions
      ADD CONSTRAINT calendar_event_exceptions_override_object
      CHECK (override IS NULL OR jsonb_typeof(override) = 'object');
  END IF;
END $$;
