ALTER TABLE public.couple_children ADD COLUMN reminder_days smallint CHECK (reminder_days BETWEEN 0 AND 30);
ALTER TABLE public.close_birthdays ADD COLUMN reminder_days smallint CHECK (reminder_days BETWEEN 0 AND 30);
-- NULL preserves the previous 7/1/0 schedule on existing cars.
ALTER TABLE public.vehicles
  ADD COLUMN nickname text CHECK (char_length(btrim(nickname)) BETWEEN 1 AND 60),
  ADD COLUMN osago_days smallint CHECK (osago_days BETWEEN 0 AND 30),
  ADD COLUMN kasko_days smallint CHECK (kasko_days BETWEEN 0 AND 30),
  ADD COLUMN service_days smallint CHECK (service_days BETWEEN 0 AND 30);

CREATE TABLE public.vehicle_files (
  id uuid PRIMARY KEY,
  vehicle_id uuid NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  request_id uuid NOT NULL DEFAULT gen_random_uuid(),
  UNIQUE (vehicle_id,request_id),
  kind text NOT NULL CHECK (kind IN ('photo','osago','kasko','document')),
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 240),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 20971520),
  created_at timestamptz NOT NULL DEFAULT now(),
  object_key text GENERATED ALWAYS AS ('vehicles/' || vehicle_id::text || '/' || id::text) STORED
);
CREATE INDEX vehicle_files_lookup ON public.vehicle_files(vehicle_id,created_at);
CREATE UNIQUE INDEX vehicle_one_cover ON public.vehicle_files(vehicle_id) WHERE kind='photo';
ALTER TABLE public.vehicle_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_files FORCE ROW LEVEL SECURITY;
CREATE POLICY vehicle_files_read ON public.vehicle_files FOR SELECT
  USING (EXISTS (SELECT FROM public.vehicles v WHERE v.id=vehicle_id));
CREATE POLICY vehicle_files_add ON public.vehicle_files FOR INSERT
  WITH CHECK (EXISTS (SELECT FROM public.vehicles v WHERE v.id=vehicle_id));
CREATE POLICY vehicle_files_remove ON public.vehicle_files FOR DELETE
  USING (EXISTS (SELECT FROM public.vehicles v WHERE v.id=vehicle_id));

ALTER TABLE object_storage_deletions DROP CONSTRAINT IF EXISTS object_storage_deletions_object_key_check;
ALTER TABLE object_storage_deletions ADD CONSTRAINT object_storage_deletions_object_key_check CHECK (
  object_key LIKE 'avatars/%' OR object_key LIKE 'couples/%' OR object_key LIKE 'pending/couples/%' OR object_key LIKE 'wishlists/%'
  OR object_key ~ '^trips/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/bookings/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  OR object_key ~ '^vehicles/[0-9a-f-]{36}/[0-9a-f-]{36}$'
);
-- Cascades may run after the vehicle has already disappeared.
CREATE POLICY vehicle_file_cleanup ON public.object_storage_deletions FOR INSERT WITH CHECK (
  object_key ~ '^vehicles/[0-9a-f-]{36}/[0-9a-f-]{36}$' AND
  (pg_trigger_depth()>0 OR EXISTS (SELECT FROM public.vehicles v WHERE v.id::text=split_part(object_key,'/',2)))
);
CREATE TRIGGER vehicle_files_cleanup BEFORE DELETE ON public.vehicle_files
  FOR EACH ROW EXECUTE FUNCTION public.two_enqueue_trip_booking_attachment_deletion();
