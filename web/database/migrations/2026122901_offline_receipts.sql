-- An acknowledgement and the corresponding domain write commit together.
-- Never retain request bodies, titles, amounts, event details or session data.
CREATE TABLE public.offline_receipts (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  membership_id uuid REFERENCES public.couple_members(membership_id) ON DELETE CASCADE,
  request_hash text NOT NULL,
  result_id uuid,
  result_version text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation_id)
);
ALTER TABLE public.offline_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.offline_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY offline_owner ON public.offline_receipts FOR ALL
  USING (user_id::text = current_setting('app.user_id', true))
  WITH CHECK (user_id::text = current_setting('app.user_id', true) AND
    (membership_id IS NULL OR EXISTS (
      SELECT 1 FROM public.couple_members m WHERE m.user_id = offline_receipts.user_id
      AND m.membership_id = offline_receipts.membership_id
    )));
