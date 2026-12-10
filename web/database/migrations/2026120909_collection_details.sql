-- Add structured, bounded details for the existing collection entry model.
ALTER TABLE couple_entries
  ADD COLUMN IF NOT EXISTS details JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'couple_entries_collection_category_allowed'
      AND conrelid = 'public.couple_entries'::regclass
      AND position('custom' IN pg_get_constraintdef(oid)) = 0
  ) THEN
    ALTER TABLE couple_entries DROP CONSTRAINT couple_entries_collection_category_allowed;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'couple_entries_collection_category_allowed'
      AND conrelid = 'public.couple_entries'::regclass
  ) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_collection_category_allowed
      CHECK (
        (kind = 'collection' AND (collection_category IS NULL OR collection_category IN ('recipe', 'travel', 'shopping', 'date_idea', 'media', 'task', 'goal', 'custom', 'other')))
        OR (kind <> 'collection' AND collection_category IS NULL)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'couple_entries_details_object'
      AND conrelid = 'public.couple_entries'::regclass
  ) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_details_object
      CHECK (jsonb_typeof(details) = 'object' AND pg_column_size(details) <= 12288);
  END IF;
END $$;
