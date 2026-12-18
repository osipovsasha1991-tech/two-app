-- A date belongs to a day on the calendar, independent of the server's time zone.
-- NULL plans are optional. A recorded zero cost is distinct from an unknown cost.
CREATE FUNCTION public.two_vehicle_plan_valid(plan jsonb, insurance boolean) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  day_key text;
  day_value text;
  amount numeric;
  date_keys text[] := CASE WHEN insurance THEN ARRAY['startDate','endDate'] ELSE ARRAY['date'] END;
BEGIN
  IF jsonb_typeof(plan) <> 'object' OR (plan - date_keys - 'cost') <> '{}'::jsonb THEN
    RETURN false;
  END IF;
  FOREACH day_key IN ARRAY date_keys LOOP
    day_value := plan->>day_key;
    IF day_value IS NULL OR day_value !~ '^(19[0-9]{2}|20[0-9]{2}|2100)-[0-9]{2}-[0-9]{2}$' THEN
      RETURN false;
    END IF;
    PERFORM make_date(left(day_value,4)::int, substr(day_value,6,2)::int, right(day_value,2)::int);
  END LOOP;
  IF insurance AND plan->>'endDate' < plan->>'startDate' THEN RETURN false; END IF;
  IF plan->>'cost' IS NULL THEN RETURN true; END IF;
  IF jsonb_typeof(plan->'cost') <> 'number' THEN RETURN false; END IF;
  amount := (plan->>'cost')::numeric;
  RETURN amount BETWEEN 0 AND 999999999.99 AND amount = round(amount,2);
EXCEPTION WHEN datetime_field_overflow THEN RETURN false;
END $$;

CREATE TABLE public.vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  couple_id uuid REFERENCES public.couples(id) ON DELETE CASCADE,
  make text NOT NULL CHECK (char_length(btrim(make)) BETWEEN 1 AND 60),
  model text NOT NULL CHECK (char_length(btrim(model)) BETWEEN 1 AND 60),
  osago jsonb CHECK (public.two_vehicle_plan_valid(osago,true)),
  kasko jsonb CHECK (public.two_vehicle_plan_valid(kasko,true)),
  service jsonb CHECK (public.two_vehicle_plan_valid(service,false)),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vehicles_owner_idx ON public.vehicles (owner_user_id);
CREATE INDEX vehicles_couple_idx ON public.vehicles (couple_id) WHERE couple_id IS NOT NULL;

ALTER TABLE public.vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicles FORCE ROW LEVEL SECURITY;

-- FOR ALL applies the same predicate to existing rows and proposed changes.
-- Never trust a stale couple id by itself, including in notification workers.
CREATE POLICY two_vehicles_access ON public.vehicles FOR ALL USING (
  (couple_id IS NULL AND owner_user_id = NULLIF(current_setting('app.user_id',true),'')::uuid)
  OR (couple_id = NULLIF(current_setting('app.couple_id',true),'')::uuid
    AND EXISTS (
      SELECT FROM public.couple_members m WHERE m.couple_id = vehicles.couple_id
        AND m.user_id = NULLIF(current_setting('app.user_id',true),'')::uuid
    ))
);
CREATE POLICY two_vehicles_creator ON public.vehicles AS RESTRICTIVE FOR INSERT
  WITH CHECK (owner_user_id = NULLIF(current_setting('app.user_id',true),'')::uuid);

-- Members can edit a shared vehicle but cannot take ownership or change its identity.
-- The personal-row check above permits only the original owner to make it private.
CREATE FUNCTION public.two_vehicle_identity_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
    RAISE EXCEPTION 'Vehicle identity is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER two_vehicle_identity BEFORE UPDATE OF id, owner_user_id ON public.vehicles
  FOR EACH ROW EXECUTE FUNCTION public.two_vehicle_identity_guard();

-- Automatic inbox entries have no physical calendar_event_id. Check the precise
-- source on every read so renewal, deletion and revocation also fix unread counts.
CREATE POLICY two_vehicle_inbox_source ON public.user_notifications AS RESTRICTIVE FOR SELECT USING (
  CASE WHEN starts_with(dedupe_key,'automatic:auto-vehicle-') THEN EXISTS (
    SELECT FROM public.vehicles v WHERE dedupe_key IN (
      'automatic:auto-vehicle-' || v.id::text || '-osago-' || (v.osago->>'endDate'),
      'automatic:auto-vehicle-' || v.id::text || '-kasko-' || (v.kasko->>'endDate'),
      'automatic:auto-vehicle-' || v.id::text || '-service-' || (v.service->>'date')
    )
  ) ELSE true END
);

-- An older worker reconciles every unknown job away. Let only vehicle-aware
-- workers see these rows; this marker alone never grants worker privileges.
CREATE POLICY two_vehicle_delivery_protocol ON public.notification_delivery_outbox
  AS RESTRICTIVE FOR ALL USING (
    NOT starts_with(delivery_key,'automatic:auto-vehicle-')
    OR current_setting('app.vehicle_worker',true) = '1'
  );
