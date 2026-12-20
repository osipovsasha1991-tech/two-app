-- The uploader can be the owner's partner. Never infer authorship for old uploads.
ALTER TABLE public.vehicle_files ADD COLUMN uploaded_by uuid REFERENCES public.users(id);
ALTER TABLE public.vehicle_files ALTER COLUMN uploaded_by
  SET DEFAULT nullif(current_setting('app.user_id', true), '')::uuid;
CREATE INDEX vehicle_file_author ON public.vehicle_files(uploaded_by);
CREATE POLICY vehicle_files_author ON public.vehicle_files AS RESTRICTIVE FOR INSERT
  WITH CHECK (uploaded_by IS NOT NULL AND uploaded_by::text = current_setting('app.user_id', true));
