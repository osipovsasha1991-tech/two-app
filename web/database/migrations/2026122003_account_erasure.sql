-- This migration installs the handler only. It never submits a deletion.
-- The elevated scope exists only inside the confirmed self-deletion trigger.
DO $policies$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'public.couples','public.couple_members','public.couple_invites','public.couple_photos',
    'public.couple_photo_uploads','public.couple_photo_calendar_links','public.couple_albums',
    'public.couple_entries','public.couple_children','public.close_birthdays','public.relationship_dates',
    'public.couple_task_lists','public.couple_shopping_lists','public.calendar_events',
    'public.trip_booking_attachments','public.trip_itinerary_items','public.trip_packing_items',
    'public.trip_bookings','public.couple_trips','public.couple_finance_expenses',
    'public.couple_finance_expense_splits','public.couple_finance_categories',
    'public.couple_finance_budgets','public.couple_finance_settlements','public.vehicles',
    'public.vehicle_files','public.object_storage_deletions','messaging.conversations',
    'messaging.conversation_members','messaging.conversation_settings','messaging.actions',
    'messaging.messages','messaging.files','messaging.conversation_keys'
  ] LOOP
    EXECUTE format($policy$CREATE POLICY confirmed_cleanup ON %s TO %I
      USING (pg_trigger_depth()>0 AND nullif(current_setting('app.erasing',true),'') =
        current_setting('app.user_id',true) AND EXISTS (
          SELECT FROM public.account_deletion_requests WHERE user_id::text=current_setting('app.user_id',true)
        ))$policy$,target,current_user);
  END LOOP;
END $policies$;

ALTER POLICY two_vehicles_creator ON public.vehicles WITH CHECK (
  owner_user_id=nullif(current_setting('app.user_id',true),'')::uuid OR (
    pg_trigger_depth()>0 AND current_setting('app.erasing',true)=current_setting('app.user_id',true)
    AND couple_id IS NULL AND EXISTS (SELECT FROM public.account_deletion_requests
      WHERE user_id::text=current_setting('app.user_id',true))
  )
);

-- Earlier "delete" operations left the encrypted body in the tombstone.
CREATE OR REPLACE FUNCTION messaging.guard_change() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
 IF OLD.deleted AND NEW.deleted AND pg_trigger_depth()>1 AND OLD.sender_id=messaging.actor()
    AND current_setting('app.erasing',true)=OLD.sender_id::text AND NEW.changed>OLD.changed
    AND octet_length(NEW.sealed)=32 THEN RETURN NEW; END IF;
 IF OLD.deleted OR ((NEW.sealed,NEW.version,NEW.deleted) IS DISTINCT FROM
    (OLD.sealed,OLD.version,OLD.deleted) AND OLD.sender_id<>messaging.actor())
    OR NEW.changed<=OLD.changed THEN RAISE EXCEPTION 'Invalid change'; END IF;
 RETURN NEW;
END $guard$;

CREATE FUNCTION public.erase_confirmed_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $erase$
DECLARE
  uid uuid := OLD.id;
  space uuid;
  survivor uuid;
  last_space uuid;
  item record;
  archive_vehicle uuid;
BEGIN
  IF uid::text IS DISTINCT FROM current_setting('app.user_id',true)
     OR NOT EXISTS(SELECT FROM public.account_deletion_requests WHERE user_id=uid)
  THEN RAISE EXCEPTION 'Missing self-deletion request'; END IF;
  PERFORM set_config('app.erasing',uid::text,true);
  SELECT couple_id INTO space FROM public.couple_members WHERE user_id=uid;
  IF space IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(space::text,340));
    PERFORM FROM public.couples WHERE id=space FOR UPDATE;
    SELECT user_id INTO survivor FROM public.couple_members WHERE couple_id=space AND user_id<>uid FOR UPDATE;
    IF survivor IS NULL THEN last_space:=space;
    ELSE
      UPDATE public.couple_members SET role='owner' WHERE user_id=survivor AND couple_id=space;
      UPDATE public.couples SET name=DEFAULT WHERE id=space;
    END IF;
    DELETE FROM public.couple_invites WHERE couple_id=space;
  END IF;

  INSERT INTO public.object_storage_deletions(object_key)
  SELECT key FROM (
    SELECT avatar_key AS key FROM public.profiles WHERE user_id=uid
    UNION ALL SELECT image_key FROM public.wishlist_items WHERE owner_user_id=uid
    UNION ALL SELECT pending_key FROM public.couple_photo_uploads WHERE user_id=uid OR couple_id=last_space
    UNION ALL SELECT unnest(ARRAY[object_key,thumbnail_key]) FROM public.couple_photos
      WHERE created_by=uid OR owner_user_id=uid OR couple_id=last_space
  ) AS objects WHERE key IS NOT NULL ON CONFLICT DO NOTHING;

  DELETE FROM public.couple_photo_calendar_links WHERE created_by=uid;
  DELETE FROM public.couple_photos WHERE created_by=uid OR owner_user_id=uid;
  DELETE FROM public.couple_albums WHERE created_by=uid OR owner_user_id=uid;
  DELETE FROM public.couple_entries WHERE created_by=uid;
  DELETE FROM public.calendar_events WHERE created_by=uid;
  DELETE FROM public.couple_children WHERE created_by=uid;
  DELETE FROM public.close_birthdays WHERE created_by=uid;
  DELETE FROM public.relationship_dates WHERE created_by=uid;
  DELETE FROM public.couple_task_lists WHERE created_by=uid;
  DELETE FROM public.couple_shopping_lists WHERE created_by=uid;
  DELETE FROM public.trip_booking_attachments WHERE created_by=uid;
  DELETE FROM public.trip_itinerary_items WHERE created_by=uid;
  DELETE FROM public.trip_packing_items WHERE created_by=uid;
  DELETE FROM public.trip_bookings b WHERE created_by=uid AND NOT EXISTS
    (SELECT FROM public.trip_booking_attachments WHERE booking_id=b.id);
  UPDATE public.trip_bookings SET title='Вложения',booking_type='other',starts_at=NULL,ends_at=NULL,
    address='',reference='',departure='',arrival='',amount=NULL,currency=DEFAULT,url=NULL,comment='',status=DEFAULT
    WHERE created_by=uid;
  DELETE FROM public.couple_trips t WHERE created_by=uid
    AND NOT EXISTS(SELECT FROM public.trip_bookings WHERE trip_id=t.id)
    AND NOT EXISTS(SELECT FROM public.trip_itinerary_items WHERE trip_id=t.id)
    AND NOT EXISTS(SELECT FROM public.trip_packing_items WHERE trip_id=t.id);
  UPDATE public.couple_trips SET title='Поездка',country='',cities='{}',description='',cover_photo_id=NULL,
    source_entry_id=NULL,status='archived',starts_on=current_date,ends_on=current_date WHERE created_by=uid;

  DELETE FROM public.couple_finance_categories WHERE created_by=uid;
  DELETE FROM public.couple_finance_budgets WHERE created_by=uid;
  DELETE FROM public.couple_finance_settlements WHERE uid IN (created_by,from_user_id,to_user_id);
  DELETE FROM public.couple_finance_expenses WHERE created_by=uid;
  -- Close shared liabilities. Keep the survivor's entries as personal expenses.
  FOR item IN SELECT e.* FROM public.couple_finance_expenses e WHERE e.paid_by=uid OR EXISTS
      (SELECT FROM public.couple_finance_expense_splits s WHERE s.expense_id=e.id AND s.user_id=uid)
      FOR UPDATE LOOP
    IF EXISTS(SELECT FROM public.couple_members WHERE couple_id=item.couple_id AND user_id=item.created_by) THEN
      DELETE FROM public.couple_finance_expense_splits WHERE expense_id=item.id;
      UPDATE public.couple_finance_expenses SET paid_by=item.created_by,split_method='payer' WHERE id=item.id;
      INSERT INTO public.couple_finance_expense_splits(couple_id,expense_id,user_id,amount)
        VALUES(item.couple_id,item.id,item.created_by,item.amount);
    ELSE
      DELETE FROM public.couple_finance_expenses WHERE id=item.id;
    END IF;
  END LOOP;

  DELETE FROM public.vehicle_files WHERE uploaded_by=uid;
  FOR item IN SELECT DISTINCT f.uploaded_by FROM public.vehicle_files f
    JOIN public.vehicles v ON v.id=f.vehicle_id WHERE v.owner_user_id=uid AND f.uploaded_by IS NOT NULL LOOP
    INSERT INTO public.vehicles(owner_user_id,make,model) VALUES(item.uploaded_by,'Архив','Документы')
      RETURNING id INTO archive_vehicle;
    UPDATE public.vehicle_files SET vehicle_id=archive_vehicle WHERE uploaded_by=item.uploaded_by
      AND vehicle_id IN (SELECT id FROM public.vehicles WHERE owner_user_id=uid);
  END LOOP;

  -- Tombstones retain sequence and reply references without the author's text.
  UPDATE messaging.conversations SET revision=revision+1,closed_at=coalesce(closed_at,now())
    WHERE uid IN (first_user,second_user);
  DELETE FROM messaging.actions a WHERE actor=uid OR EXISTS
    (SELECT FROM messaging.messages m WHERE m.id=a.message_id AND m.sender_id=uid);
  UPDATE messaging.files SET state='discard',expires=now(),metadata=''::bytea WHERE sender_id=uid;
  UPDATE messaging.messages m SET sealed=public.gen_random_bytes(32),deleted=true,
    version=version+1,changed=c.revision FROM messaging.conversations c
    WHERE m.conversation_id=c.id AND m.sender_id=uid ;
  DELETE FROM messaging.conversation_members WHERE user_id=uid;
  DELETE FROM messaging.conversation_settings WHERE user_id=uid;
  FOR item IN SELECT id FROM messaging.conversations c WHERE uid IN (first_user,second_user)
    AND NOT EXISTS (SELECT FROM public.users u WHERE u.id IN (c.first_user,c.second_user) AND u.id<>uid)
  LOOP
    UPDATE messaging.files SET message_id=NULL,position=NULL,state='discard',expires=now(),metadata=''::bytea
      WHERE conversation_id=item.id;
    DELETE FROM messaging.actions WHERE conversation_id=item.id;
    DELETE FROM messaging.messages WHERE conversation_id=item.id;
    DELETE FROM messaging.conversation_keys WHERE conversation_id=item.id;
    DELETE FROM messaging.conversations c WHERE c.id=item.id AND NOT EXISTS
      (SELECT FROM messaging.files WHERE conversation_id=c.id);
  END LOOP;
  DELETE FROM public.couples WHERE id=last_space;
  PERFORM set_config('app.erasing','',true);
  RETURN OLD;
END $erase$;
REVOKE ALL ON FUNCTION public.erase_confirmed_account() FROM PUBLIC;
CREATE TRIGGER erase_confirmed_account BEFORE DELETE ON public.users
  FOR EACH ROW WHEN (current_setting('app.confirmed_erasure',true)=OLD.id::text)
  EXECUTE FUNCTION public.erase_confirmed_account();
