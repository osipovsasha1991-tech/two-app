-- Lock membership changes with join/leave. A locking SELECT would require
-- the owner-only UPDATE policy even when validating a partner's payment.
CREATE OR REPLACE FUNCTION public.two_validate_finance_member_scope()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE participant UUID;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.couple_id::text,340));
  IF TG_TABLE_NAME = 'couple_finance_expenses' THEN
    SELECT user_id INTO participant FROM public.couple_members WHERE couple_id=NEW.couple_id AND user_id=NEW.paid_by;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Expense payer must belong to this couple' USING ERRCODE='23514', CONSTRAINT='couple_finance_expense_member_scope';
    END IF;
  ELSIF TG_TABLE_NAME = 'couple_finance_expense_splits' THEN
    SELECT user_id INTO participant FROM public.couple_members WHERE couple_id=NEW.couple_id AND user_id=NEW.user_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Expense participant must belong to this couple' USING ERRCODE='23514', CONSTRAINT='couple_finance_split_member_scope';
    END IF;
  ELSE
    SELECT user_id INTO participant FROM public.couple_members WHERE couple_id=NEW.couple_id AND user_id=NEW.from_user_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Settlement sender must belong to this couple' USING ERRCODE='23514', CONSTRAINT='couple_finance_settlement_member_scope';
    END IF;
    SELECT user_id INTO participant FROM public.couple_members WHERE couple_id=NEW.couple_id AND user_id=NEW.to_user_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Settlement participants must belong to this couple' USING ERRCODE='23514', CONSTRAINT='couple_finance_settlement_member_scope';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
