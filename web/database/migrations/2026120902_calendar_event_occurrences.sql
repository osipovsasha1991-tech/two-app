-- Allow a recurring calendar event occurrence to be hidden without deleting its series.
CREATE TABLE IF NOT EXISTS calendar_event_exceptions (
  event_id UUID NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
  occurrence_start TIMESTAMPTZ NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (event_id, occurrence_start)
);
CREATE INDEX IF NOT EXISTS calendar_event_exceptions_created_by_idx
  ON calendar_event_exceptions(created_by, created_at DESC);

ALTER TABLE calendar_event_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_event_exceptions FORCE ROW LEVEL SECURITY;

-- Partners can read explicitly shared personal events, but only their owner can edit them.
DROP POLICY IF EXISTS two_calendar_events_partner_select ON calendar_events;
CREATE POLICY two_calendar_events_partner_select ON calendar_events FOR SELECT
USING (
  owner_user_id IS NOT NULL
  AND owner_user_id::text <> NULLIF(current_setting('app.user_id', true), '')
  AND couple_id IS NULL
  AND visibility = 'partner'
  AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
  AND NULLIF(current_setting('app.couple_id', true), '') IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM couple_members cm
    WHERE cm.user_id = calendar_events.owner_user_id
      AND cm.couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
  )
);

DROP POLICY IF EXISTS two_calendar_event_exceptions_access ON calendar_event_exceptions;
CREATE POLICY two_calendar_event_exceptions_access ON calendar_event_exceptions FOR ALL
USING (EXISTS (
  SELECT 1 FROM calendar_events e
  WHERE e.id = calendar_event_exceptions.event_id
    AND (
      e.owner_user_id::text = NULLIF(current_setting('app.user_id', true), '')
      OR e.couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
      OR (e.visibility = 'partner' AND e.owner_user_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM couple_members cm
        WHERE cm.user_id = e.owner_user_id
          AND cm.couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
      ))
    )
))
WITH CHECK (
  created_by::text = NULLIF(current_setting('app.user_id', true), '')
  AND EXISTS (
    SELECT 1 FROM calendar_events e
    WHERE e.id = calendar_event_exceptions.event_id
      AND (
        e.owner_user_id::text = NULLIF(current_setting('app.user_id', true), '')
        OR e.couple_id::text = NULLIF(current_setting('app.couple_id', true), '')
      )
  )
);
