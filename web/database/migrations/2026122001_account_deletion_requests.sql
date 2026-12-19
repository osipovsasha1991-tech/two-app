-- No account is deleted by this migration. Requests are processed by an operator.
CREATE TABLE public.account_deletion_requests (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  requested_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL DEFAULT now() + interval '168 hours'
);
CREATE INDEX account_deletion_due ON public.account_deletion_requests(due_at);
ALTER TABLE public.account_deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_deletion_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY deletion_read_own ON public.account_deletion_requests FOR SELECT
  USING (user_id::text = current_setting('app.user_id', true));
CREATE POLICY deletion_submit_own ON public.account_deletion_requests FOR INSERT
  WITH CHECK (user_id::text = current_setting('app.user_id', true));
REVOKE ALL ON public.account_deletion_requests FROM PUBLIC;
DO $$
BEGIN
  IF current_database()='two_local_test' AND current_user='two_test_migrator' THEN
    GRANT SELECT, INSERT (user_id) ON public.account_deletion_requests TO two_test_runtime;
  END IF;
END $$;
