-- 3.4.5 reconciles *all* unknown pending tasks with its own calendar.
-- Keep new work invisible to that worker, including its unscoped claim/lease.
-- The version marker never grants access: the existing permissive policies
-- still require the worker or the authenticated owner, respectively.
ALTER TABLE public.notification_delivery_outbox
  ADD COLUMN calendar_v2_only boolean NOT NULL DEFAULT false;

CREATE POLICY calendar_delivery_protocol ON public.notification_delivery_outbox
  AS RESTRICTIVE FOR ALL USING (
    (kind <> 'partner_reminder' AND NOT calendar_v2_only)
    OR current_setting('app.calendar_v2',true)='1'
    OR (pg_trigger_depth()>0 AND current_setting('app.notification_worker',true)='1')
  );

-- Resolve a single automatic key under the current viewer's FORCE RLS.
-- The two key formats are automatic:auto-birthday-UUID-DATE and ...-DATE:DATE.
-- Never treat malformed or no-longer-visible sources as public birthdays.
CREATE FUNCTION public.two_birthday_source(k text, viewer uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE source_id uuid;
BEGIN
  IF viewer::text IS DISTINCT FROM current_setting('app.user_id',true)
     OR substr(k,25,37) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-$'
    THEN RETURN NULL; END IF;
  source_id := substr(k,25,36)::uuid;
  IF EXISTS (SELECT FROM public.couple_children WHERE id=source_id AND show_in_calendar AND reminders_enabled)
    THEN RETURN 'child'; END IF;
  IF EXISTS (SELECT FROM public.close_birthdays WHERE id=source_id AND show_in_calendar AND reminders_enabled)
    THEN RETURN 'close'; END IF;
  IF EXISTS (SELECT FROM public.profiles p WHERE p.user_id=source_id AND p.birthday IS NOT NULL AND
      (p.user_id=viewer OR (p.birthday_visibility='partner' AND EXISTS (
        SELECT FROM public.couple_members m WHERE m.user_id=p.user_id AND m.couple_id::text=current_setting('app.couple_id',true)))))
    THEN RETURN 'profile'; END IF;
  RETURN NULL;
END $$;

-- A rolled-back client does not understand the per-child opt-out. Guard both
-- candidate writers (inbox GET and worker), leaving ordinary events untouched.
CREATE FUNCTION public.two_filter_birthday_candidate() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE source_kind text;
BEGIN
  IF TG_TABLE_NAME='user_notifications' THEN
    source_kind := public.two_birthday_source(NEW.dedupe_key,NEW.owner_user_id);
  ELSE
    source_kind := public.two_birthday_source(NEW.delivery_key,NEW.user_id);
    NEW.calendar_v2_only := source_kind='close';
  END IF;
  IF source_kind IS NULL OR (source_kind='close' AND current_setting('app.calendar_v2',true) IS DISTINCT FROM '1')
    THEN RETURN NULL; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER calendar_inbox_compat BEFORE INSERT ON public.user_notifications
  FOR EACH ROW WHEN (starts_with(NEW.dedupe_key,'automatic:auto-birthday-'))
  EXECUTE FUNCTION public.two_filter_birthday_candidate();
CREATE TRIGGER calendar_delivery_compat BEFORE INSERT ON public.notification_delivery_outbox
  FOR EACH ROW WHEN (starts_with(NEW.delivery_key,'automatic:auto-birthday-'))
  EXECUTE FUNCTION public.two_filter_birthday_candidate();

-- Also protect the historical inbox and unread count of 3.4.5 after a
-- membership/visibility change. Let the existing revocation trigger clear it.
CREATE POLICY calendar_inbox_source ON public.user_notifications AS RESTRICTIVE FOR SELECT USING (
  CASE WHEN NOT starts_with(dedupe_key,'automatic:auto-birthday-') THEN true
       WHEN pg_trigger_depth()>0 AND current_setting('app.notification_worker',true)='1' THEN true
       ELSE public.two_birthday_source(dedupe_key,owner_user_id) IN
         ('profile','child',CASE WHEN current_setting('app.calendar_v2',true)='1' THEN 'close' END)
  END
);

-- Match the prefix predicates used by invalidate_birthday_jobs().
CREATE INDEX calendar_inbox_prefix ON public.user_notifications USING spgist (dedupe_key);
CREATE INDEX calendar_pending_prefix ON public.notification_delivery_outbox USING spgist (delivery_key)
  WHERE kind='birthday' AND delivered_at IS NULL AND dead_at IS NULL;
CREATE INDEX calendar_partner_active ON public.partner_reminder_requests(couple_id, event_id)
  WHERE NOT cancelled;
