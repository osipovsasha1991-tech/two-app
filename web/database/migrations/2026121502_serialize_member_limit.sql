-- Invitees cannot lock the couple row under the owner-only UPDATE policy.
-- Serialize the count with join/leave even when the row lock finds no rows.
CREATE OR REPLACE FUNCTION public.enforce_couple_member_limit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  affected_couple UUID;
  member_count INTEGER;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.couple_id IS NOT DISTINCT FROM OLD.couple_id THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    FOR affected_couple IN
      SELECT id FROM public.couples WHERE id IN (OLD.couple_id, NEW.couple_id) ORDER BY id FOR UPDATE
    LOOP
      NULL;
    END LOOP;
  ELSE
    PERFORM 1 FROM public.couples WHERE id = NEW.couple_id FOR UPDATE;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.couple_id::text,340));
  SELECT count(*) INTO member_count FROM public.couple_members WHERE couple_id = NEW.couple_id;
  IF member_count >= 2 THEN
    RAISE EXCEPTION 'A TWO space can have at most two members' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
