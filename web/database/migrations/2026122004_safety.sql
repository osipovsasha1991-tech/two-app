-- No message text, filenames or copies of media are stored in the queue.
CREATE TABLE public.safety_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter uuid NOT NULL REFERENCES public.users ON DELETE CASCADE,
  subject_id uuid NOT NULL REFERENCES public.users ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('message','photo')),
  item_id uuid NOT NULL,
  reason text NOT NULL CHECK(reason IN ('abuse','explicit','spam','privacy','other')),
  created_at timestamptz NOT NULL DEFAULT now(),
  notified_at timestamptz,
  resolved_at timestamptz,
  UNIQUE(reporter,kind,item_id),
  CHECK (reporter<>subject_id)
);
CREATE INDEX safety_pending ON public.safety_reports(created_at) WHERE resolved_at IS NULL;
ALTER TABLE public.safety_reports ENABLE ROW LEVEL SECURITY;
-- The owner is the operator. Runtime clients can only file/read their own reports.
CREATE POLICY report_self ON public.safety_reports FOR SELECT
  USING(reporter::text=current_setting('app.user_id',true));
CREATE POLICY file_report ON public.safety_reports FOR INSERT
  WITH CHECK(reporter::text=current_setting('app.user_id',true));
CREATE POLICY mark_notification ON public.safety_reports FOR UPDATE
  USING(reporter::text=current_setting('app.user_id',true));

CREATE TABLE public.partner_blocks (
  blocker uuid NOT NULL REFERENCES public.users ON DELETE CASCADE,
  blocked uuid NOT NULL REFERENCES public.users ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(blocker,blocked), CHECK(blocker<>blocked)
);
ALTER TABLE public.partner_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.partner_blocks FORCE ROW LEVEL SECURITY;
CREATE POLICY block_self ON public.partner_blocks FOR INSERT
  WITH CHECK(blocker::text=current_setting('app.user_id',true) AND EXISTS (
    SELECT FROM public.couple_members WHERE user_id=blocked AND couple_id::text=current_setting('app.couple_id',true)));
CREATE POLICY block_pair ON public.partner_blocks FOR SELECT
  USING(current_setting('app.user_id',true) IN (blocker::text,blocked::text));
REVOKE ALL ON public.partner_blocks, public.safety_reports FROM PUBLIC;
DO $$
BEGIN
 IF current_database()='two_local_test' AND current_user='two_test_migrator' THEN
   GRANT SELECT, INSERT ON public.partner_blocks, public.safety_reports TO two_test_runtime;
   GRANT UPDATE(notified_at) ON public.safety_reports TO two_test_runtime;
 END IF;
END $$;
