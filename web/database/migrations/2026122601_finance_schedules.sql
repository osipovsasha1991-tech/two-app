-- One independent plan per user and per current pair. Rejoining creates a
-- new membership, so a later partner cannot inherit a previous shared plan.
CREATE TABLE public.finance_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  couple_id uuid UNIQUE REFERENCES public.couples(id) ON DELETE CASCADE,
  first_member uuid REFERENCES public.couple_members(membership_id) ON DELETE CASCADE,
  second_member uuid REFERENCES public.couple_members(membership_id) ON DELETE CASCADE,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  plan jsonb NOT NULL CHECK (jsonb_typeof(plan) = 'object'),
  CHECK ((owner_user_id IS NOT NULL AND couple_id IS NULL AND first_member IS NULL AND second_member IS NULL)
    OR (owner_user_id IS NULL AND couple_id IS NOT NULL AND first_member IS NOT NULL
        AND second_member IS NOT NULL AND first_member < second_member))
);
ALTER TABLE public.finance_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_schedules FORCE ROW LEVEL SECURITY;
CREATE POLICY two_finance_schedule_scope ON public.finance_schedules FOR ALL USING (
  owner_user_id = NULLIF(current_setting('app.user_id',true),'')::uuid OR (
    couple_id = NULLIF(current_setting('app.couple_id',true),'')::uuid AND EXISTS (
      SELECT FROM public.couple_members a JOIN public.couple_members b ON a.couple_id=b.couple_id
      WHERE a.couple_id=finance_schedules.couple_id AND a.membership_id=first_member AND b.membership_id=second_member
        AND NULLIF(current_setting('app.user_id',true),'')::uuid IN (a.user_id,b.user_id)
    )
  )
);
ALTER TABLE public.calendar_events ADD COLUMN schedule_id uuid
  REFERENCES public.finance_schedules(id) ON DELETE CASCADE;
CREATE INDEX calendar_events_schedule_idx ON public.calendar_events(schedule_id) WHERE schedule_id IS NOT NULL;
