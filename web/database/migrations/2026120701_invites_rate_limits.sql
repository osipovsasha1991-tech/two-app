-- Add hashed invite links and distributed rate limiting without changing existing records.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
ALTER TABLE couple_invites ADD COLUMN IF NOT EXISTS link_token_hash TEXT;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class tbl ON tbl.oid = i.indrelid
    JOIN pg_attribute a ON a.attrelid = tbl.oid AND a.attname = 'link_token_hash' AND NOT a.attisdropped
    WHERE tbl.oid = 'public.couple_invites'::regclass
      AND i.indisunique
      AND i.indisvalid
      AND i.indisready
      AND i.indnatts = 1
      AND i.indkey[0] = a.attnum
      AND (i.indpred IS NULL OR lower(regexp_replace(pg_get_expr(i.indpred, i.indrelid), '[()]', '', 'g')) = 'link_token_hash is not null')
  ) THEN
    CREATE UNIQUE INDEX couple_invites_link_token_hash_unique
      ON couple_invites (link_token_hash) WHERE link_token_hash IS NOT NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS rate_limits (
  key_hash TEXT PRIMARY KEY,
  window_started_at TIMESTAMPTZ NOT NULL,
  hits INTEGER NOT NULL CHECK (hits > 0)
);

-- Serialize membership changes on the affected space rows, then enforce the two-member cap.
CREATE OR REPLACE FUNCTION enforce_couple_member_limit() RETURNS trigger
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
      SELECT id FROM couples WHERE id IN (OLD.couple_id, NEW.couple_id) ORDER BY id FOR UPDATE
    LOOP
      NULL;
    END LOOP;
  ELSE
    PERFORM 1 FROM couples WHERE id = NEW.couple_id FOR UPDATE;
  END IF;

  SELECT count(*) INTO member_count FROM couple_members WHERE couple_id = NEW.couple_id;
  IF member_count >= 2 THEN
    RAISE EXCEPTION 'A TWO space can have at most two members' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS couple_members_limit ON couple_members;
CREATE TRIGGER couple_members_limit
  BEFORE INSERT OR UPDATE OF couple_id ON couple_members
  FOR EACH ROW EXECUTE FUNCTION enforce_couple_member_limit();

\n