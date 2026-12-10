-- Extend the private object deletion outbox only for generated wishlist image keys.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wishlist_items_image_key_owner_check') THEN
    ALTER TABLE wishlist_items ADD CONSTRAINT wishlist_items_image_key_owner_check
      CHECK (image_key IS NULL OR image_key ~ ('^wishlists/' || owner_user_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'));
  END IF;
END $$;

ALTER TABLE object_storage_deletions
  DROP CONSTRAINT IF EXISTS object_storage_deletions_object_key_check;
ALTER TABLE object_storage_deletions
  ADD CONSTRAINT object_storage_deletions_object_key_check
  CHECK (object_key LIKE 'avatars/%' OR object_key LIKE 'couples/%' OR object_key LIKE 'wishlists/%');

DROP POLICY IF EXISTS two_storage_deletions_insert ON object_storage_deletions;
CREATE POLICY two_storage_deletions_insert ON object_storage_deletions
FOR INSERT
WITH CHECK (
  (object_key LIKE 'couples/' || NULLIF(current_setting('app.couple_id', true), '') || '/%'
    AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL)
  OR object_key LIKE 'avatars/' || NULLIF(current_setting('app.user_id', true), '') || '/%'
  OR object_key LIKE 'wishlists/' || NULLIF(current_setting('app.user_id', true), '') || '/%'
);
