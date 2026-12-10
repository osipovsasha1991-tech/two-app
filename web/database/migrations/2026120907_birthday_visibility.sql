ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS birthday_visibility TEXT NOT NULL DEFAULT 'partner';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'profiles_birthday_visibility_allowed'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE profiles ADD CONSTRAINT profiles_birthday_visibility_allowed
      CHECK (birthday_visibility IN ('private', 'partner'));
  END IF;
END $$;
