-- Exact, currency-separated shared expense tracking and budgets.

CREATE TABLE IF NOT EXISTS couple_finance_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS couple_finance_categories_name_ci_unique
  ON couple_finance_categories(couple_id, lower(name));

CREATE TABLE IF NOT EXISTS couple_finance_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  trip_id UUID,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 180),
  amount NUMERIC(18,4) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  category TEXT NOT NULL CHECK (char_length(btrim(category)) BETWEEN 1 AND 80),
  paid_on DATE NOT NULL DEFAULT CURRENT_DATE,
  paid_by UUID NOT NULL,
  split_method TEXT NOT NULL CHECK (split_method IN ('equal', 'percent', 'amount', 'payer')),
  comment TEXT NOT NULL DEFAULT '' CHECK (char_length(comment) <= 3000),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, id),
  -- Keep the ledger readable after a member leaves; the API validates current
  -- membership when creating a new expense.
  FOREIGN KEY (paid_by) REFERENCES users(id),
  FOREIGN KEY (couple_id, trip_id) REFERENCES couple_trips(couple_id, id) ON DELETE SET NULL (trip_id)
);
CREATE INDEX IF NOT EXISTS couple_finance_expenses_period_idx
  ON couple_finance_expenses(couple_id, paid_on DESC, currency, category);
CREATE INDEX IF NOT EXISTS couple_finance_expenses_trip_idx
  ON couple_finance_expenses(couple_id, trip_id, paid_on) WHERE trip_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS couple_finance_expense_splits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL,
  expense_id UUID NOT NULL,
  user_id UUID NOT NULL,
  amount NUMERIC(18,4) NOT NULL CHECK (amount >= 0),
  share_basis_points INTEGER CHECK (share_basis_points IS NULL OR share_basis_points BETWEEN 0 AND 10000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, expense_id, user_id),
  FOREIGN KEY (couple_id, expense_id) REFERENCES couple_finance_expenses(couple_id, id) ON DELETE CASCADE,
  -- Preserve historical shares when a user leaves a couple.
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS couple_finance_splits_member_idx
  ON couple_finance_expense_splits(couple_id, user_id, expense_id);

CREATE TABLE IF NOT EXISTS couple_finance_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  from_user_id UUID NOT NULL,
  to_user_id UUID NOT NULL,
  amount NUMERIC(18,4) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  settled_on DATE NOT NULL DEFAULT CURRENT_DATE,
  note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 1000),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (from_user_id) REFERENCES users(id),
  FOREIGN KEY (to_user_id) REFERENCES users(id),
  CHECK (from_user_id <> to_user_id)
);
CREATE INDEX IF NOT EXISTS couple_finance_settlements_member_idx
  ON couple_finance_settlements(couple_id, settled_on DESC, currency);

CREATE TABLE IF NOT EXISTS couple_finance_budgets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  trip_id UUID,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  category TEXT CHECK (category IS NULL OR char_length(btrim(category)) BETWEEN 1 AND 80),
  amount NUMERIC(18,4) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (couple_id, id),
  FOREIGN KEY (couple_id, trip_id) REFERENCES couple_trips(couple_id, id) ON DELETE SET NULL (trip_id),
  CHECK (ends_on >= starts_on)
);
CREATE INDEX IF NOT EXISTS couple_finance_budgets_active_idx
  ON couple_finance_budgets(couple_id, starts_on, ends_on, currency);
CREATE INDEX IF NOT EXISTS couple_finance_budgets_trip_idx
  ON couple_finance_budgets(couple_id, trip_id, currency) WHERE trip_id IS NOT NULL;

-- Validate active participants at write time while retaining the historical
-- user references when a member later leaves the couple.
CREATE OR REPLACE FUNCTION two_validate_finance_member_scope()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE participant UUID;
BEGIN
  IF TG_TABLE_NAME = 'couple_finance_expenses' THEN
    participant := NEW.paid_by;
    SELECT user_id INTO participant FROM couple_members WHERE couple_id=NEW.couple_id AND user_id=NEW.paid_by FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Expense payer must belong to this couple' USING ERRCODE='23514', CONSTRAINT='couple_finance_expense_member_scope';
    END IF;
  ELSIF TG_TABLE_NAME = 'couple_finance_expense_splits' THEN
    SELECT user_id INTO participant FROM couple_members WHERE couple_id=NEW.couple_id AND user_id=NEW.user_id FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Expense participant must belong to this couple' USING ERRCODE='23514', CONSTRAINT='couple_finance_split_member_scope';
    END IF;
  ELSE
    SELECT user_id INTO participant FROM couple_members WHERE couple_id=NEW.couple_id AND user_id=NEW.from_user_id FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Settlement sender must belong to this couple' USING ERRCODE='23514', CONSTRAINT='couple_finance_settlement_member_scope';
    END IF;
    SELECT user_id INTO participant FROM couple_members WHERE couple_id=NEW.couple_id AND user_id=NEW.to_user_id FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Settlement participants must belong to this couple' USING ERRCODE='23514', CONSTRAINT='couple_finance_settlement_member_scope';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS couple_finance_expense_member_guard ON couple_finance_expenses;
CREATE TRIGGER couple_finance_expense_member_guard BEFORE INSERT OR UPDATE OF couple_id,paid_by ON couple_finance_expenses
FOR EACH ROW EXECUTE FUNCTION two_validate_finance_member_scope();
DROP TRIGGER IF EXISTS couple_finance_split_member_guard ON couple_finance_expense_splits;
CREATE TRIGGER couple_finance_split_member_guard BEFORE INSERT OR UPDATE OF couple_id,user_id ON couple_finance_expense_splits
FOR EACH ROW EXECUTE FUNCTION two_validate_finance_member_scope();
DROP TRIGGER IF EXISTS couple_finance_settlement_member_guard ON couple_finance_settlements;
CREATE TRIGGER couple_finance_settlement_member_guard BEFORE INSERT OR UPDATE OF couple_id,from_user_id,to_user_id ON couple_finance_settlements
FOR EACH ROW EXECUTE FUNCTION two_validate_finance_member_scope();

CREATE OR REPLACE FUNCTION two_validate_finance_expense_splits()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_expense UUID;
  target_couple UUID;
  expected_total NUMERIC(18,4);
  actual_total NUMERIC(18,4);
  split_count INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'couple_finance_expenses' THEN
    target_expense := COALESCE(NEW.id, OLD.id);
  ELSE
    target_expense := COALESCE(NEW.expense_id, OLD.expense_id);
  END IF;
  SELECT couple_id, amount INTO target_couple, expected_total
    FROM couple_finance_expenses WHERE id = target_expense;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT COALESCE(SUM(amount), 0), COUNT(*)::integer INTO actual_total, split_count
    FROM couple_finance_expense_splits WHERE couple_id = target_couple AND expense_id = target_expense;
  IF split_count < 1 OR actual_total <> expected_total THEN
    RAISE EXCEPTION 'Expense split does not match the expense total'
      USING ERRCODE = '23514', CONSTRAINT = 'couple_finance_expense_splits_total';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS couple_finance_expense_split_total ON couple_finance_expenses;
CREATE CONSTRAINT TRIGGER couple_finance_expense_split_total
AFTER INSERT OR UPDATE OR DELETE ON couple_finance_expenses
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION two_validate_finance_expense_splits();
DROP TRIGGER IF EXISTS couple_finance_split_total ON couple_finance_expense_splits;
CREATE CONSTRAINT TRIGGER couple_finance_split_total
AFTER INSERT OR UPDATE OR DELETE ON couple_finance_expense_splits
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION two_validate_finance_expense_splits();

DO $$
DECLARE table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'couple_finance_categories','couple_finance_expenses','couple_finance_expense_splits',
    'couple_finance_settlements','couple_finance_budgets'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
  END LOOP;
END $$;

DROP POLICY IF EXISTS two_finance_categories_access ON couple_finance_categories;
CREATE POLICY two_finance_categories_access ON couple_finance_categories FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_finance_expenses_access ON couple_finance_expenses;
CREATE POLICY two_finance_expenses_access ON couple_finance_expenses FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_finance_splits_access ON couple_finance_expense_splits;
CREATE POLICY two_finance_splits_access ON couple_finance_expense_splits FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_finance_settlements_access ON couple_finance_settlements;
CREATE POLICY two_finance_settlements_access ON couple_finance_settlements FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
DROP POLICY IF EXISTS two_finance_budgets_access ON couple_finance_budgets;
CREATE POLICY two_finance_budgets_access ON couple_finance_budgets FOR ALL
  USING (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  WITH CHECK (couple_id::text = NULLIF(current_setting('app.couple_id', true), '') AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
