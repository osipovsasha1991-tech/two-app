CREATE POLICY two_partner_rename ON public.couples FOR UPDATE
USING (
  current_setting('app.rename_space', true) = '1'
  AND id::text = current_setting('app.couple_id', true)
  AND EXISTS (
    SELECT 1 FROM public.couple_members cm
    WHERE cm.couple_id = couples.id
      AND cm.user_id::text = current_setting('app.user_id', true)
      AND cm.role IN ('owner', 'member')
  )
);

CREATE FUNCTION public.two_guard_space_name() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['name', 'updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['name', 'updated_at']) THEN
    RAISE EXCEPTION 'Only the space name may change' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER two_guard_space_name BEFORE UPDATE ON public.couples
FOR EACH ROW WHEN (current_setting('app.rename_space', true) = '1')
EXECUTE FUNCTION public.two_guard_space_name();
