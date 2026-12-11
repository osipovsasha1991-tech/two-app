-- Add collection modules on top of the existing couple_entries records.
-- Existing shopping items are assigned to a matching list without deleting or rewriting their details.

CREATE TABLE IF NOT EXISTS couple_shopping_lists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS couple_shopping_lists_name_ci_unique
  ON couple_shopping_lists (couple_id, lower(name));

CREATE TABLE IF NOT EXISTS couple_task_lists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS couple_task_lists_name_ci_unique
  ON couple_task_lists (couple_id, lower(name));

ALTER TABLE couple_entries ADD COLUMN IF NOT EXISTS shopping_list_id UUID;
ALTER TABLE couple_entries ADD COLUMN IF NOT EXISTS task_list_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'couple_entries_couple_id_unique' AND conrelid = 'public.couple_entries'::regclass
  ) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_couple_id_unique UNIQUE (couple_id, id);
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'couple_entries_collection_category_allowed' AND conrelid = 'public.couple_entries'::regclass
  ) THEN
    ALTER TABLE couple_entries DROP CONSTRAINT couple_entries_collection_category_allowed;
  END IF;
  ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_collection_category_allowed
    CHECK (
      (kind = 'collection' AND (collection_category IS NULL OR collection_category IN ('recipe', 'travel', 'shopping', 'date_idea', 'media', 'task', 'goal', 'place', 'link', 'custom', 'other')))
      OR (kind <> 'collection' AND collection_category IS NULL)
    );

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'couple_entries_shopping_list_scope_fk' AND conrelid = 'public.couple_entries'::regclass
  ) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_shopping_list_scope_fk
      FOREIGN KEY (couple_id, shopping_list_id)
      REFERENCES couple_shopping_lists(couple_id, id)
      ON DELETE SET NULL (shopping_list_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'couple_entries_task_list_scope_fk' AND conrelid = 'public.couple_entries'::regclass
  ) THEN
    ALTER TABLE couple_entries ADD CONSTRAINT couple_entries_task_list_scope_fk
      FOREIGN KEY (couple_id, task_list_id)
      REFERENCES couple_task_lists(couple_id, id)
      ON DELETE SET NULL (task_list_id);
  END IF;
END $$;

INSERT INTO couple_shopping_lists (couple_id, name)
SELECT DISTINCT couple_id, left(btrim(COALESCE(NULLIF(details->>'listName', ''), 'Покупки')), 100)
FROM couple_entries
WHERE kind = 'collection' AND collection_category = 'shopping'
ON CONFLICT DO NOTHING;

UPDATE couple_entries AS entry
SET shopping_list_id = list.id
FROM couple_shopping_lists AS list
WHERE entry.kind = 'collection' AND entry.collection_category = 'shopping'
  AND entry.shopping_list_id IS NULL
  AND entry.couple_id = list.couple_id
  AND lower(left(btrim(COALESCE(NULLIF(entry.details->>'listName', ''), 'Покупки')), 100)) = lower(list.name);

INSERT INTO couple_task_lists (couple_id, name)
SELECT DISTINCT couple_id, left(btrim(COALESCE(NULLIF(details->>'listName', ''), 'Задачи')), 100)
FROM couple_entries
WHERE kind='collection' AND collection_category='task'
ON CONFLICT DO NOTHING;

UPDATE couple_entries AS entry
SET task_list_id = list.id
FROM couple_task_lists AS list
WHERE entry.kind='collection' AND entry.collection_category='task'
  AND entry.task_list_id IS NULL
  AND entry.couple_id=list.couple_id
  AND lower(left(btrim(COALESCE(NULLIF(entry.details->>'listName', ''), 'Задачи')), 100))=lower(list.name);

CREATE INDEX IF NOT EXISTS couple_entries_shopping_list_order_idx
  ON couple_entries (couple_id, shopping_list_id, completed_at, created_at DESC)
  WHERE kind = 'collection' AND collection_category = 'shopping';

CREATE INDEX IF NOT EXISTS couple_entries_task_list_order_idx
  ON couple_entries (couple_id, task_list_id, starts_at, completed_at, created_at DESC)
  WHERE kind = 'collection' AND collection_category = 'task';

CREATE TABLE IF NOT EXISTS couple_habit_completions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL,
  habit_id UUID NOT NULL,
  user_id UUID NOT NULL,
  completion_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (habit_id, user_id, completion_date),
  FOREIGN KEY (couple_id, habit_id) REFERENCES couple_entries(couple_id, id) ON DELETE CASCADE,
  FOREIGN KEY (couple_id, user_id) REFERENCES couple_members(couple_id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS couple_habit_completions_couple_date_idx
  ON couple_habit_completions (couple_id, completion_date DESC, habit_id);

ALTER TABLE couple_shopping_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_shopping_lists FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS two_couple_shopping_lists_access ON couple_shopping_lists;
CREATE POLICY two_couple_shopping_lists_access ON couple_shopping_lists FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);

ALTER TABLE couple_task_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_task_lists FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS two_couple_task_lists_access ON couple_task_lists;
CREATE POLICY two_couple_task_lists_access ON couple_task_lists FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);

ALTER TABLE couple_habit_completions ENABLE ROW LEVEL SECURITY;
ALTER TABLE couple_habit_completions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS two_couple_habit_completions_select ON couple_habit_completions;
CREATE POLICY two_couple_habit_completions_select ON couple_habit_completions FOR SELECT
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_couple_habit_completions_insert ON couple_habit_completions;
CREATE POLICY two_couple_habit_completions_insert ON couple_habit_completions FOR INSERT
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND user_id::text = NULLIF(current_setting('app.user_id', true), ''));
DROP POLICY IF EXISTS two_couple_habit_completions_update ON couple_habit_completions;
CREATE POLICY two_couple_habit_completions_update ON couple_habit_completions FOR UPDATE
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND user_id::text = NULLIF(current_setting('app.user_id', true), ''))
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND user_id::text = NULLIF(current_setting('app.user_id', true), ''));
DROP POLICY IF EXISTS two_couple_habit_completions_delete ON couple_habit_completions;
CREATE POLICY two_couple_habit_completions_delete ON couple_habit_completions FOR DELETE
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND user_id::text = NULLIF(current_setting('app.user_id', true), ''));
