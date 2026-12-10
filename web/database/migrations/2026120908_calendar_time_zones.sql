-- Persist the IANA zone used to enter and expand recurring timed events.
ALTER TABLE calendar_events
  ADD COLUMN IF NOT EXISTS time_zone TEXT NOT NULL DEFAULT 'UTC';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'calendar_events_time_zone_format'
      AND conrelid = 'public.calendar_events'::regclass
  ) THEN
    ALTER TABLE calendar_events ADD CONSTRAINT calendar_events_time_zone_format
      CHECK (
        char_length(time_zone) BETWEEN 1 AND 100
        AND time_zone ~ '^[A-Za-z0-9._+-]+(/[A-Za-z0-9._+-]+)*$'
        AND position('..' IN time_zone) = 0
      );
  END IF;
END $$;
