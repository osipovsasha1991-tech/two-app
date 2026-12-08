ALTER TABLE profiles ADD COLUMN IF NOT EXISTS avatar_key TEXT;

CREATE TABLE IF NOT EXISTS couple_photos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    entry_id UUID REFERENCES couple_entries(id) ON DELETE SET NULL,
    object_key TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
    byte_size BIGINT NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
    caption TEXT NOT NULL DEFAULT '' CHECK (char_length(caption) <= 500),
    taken_at TIMESTAMPTZ,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS couple_photos_couple_created_idx
ON couple_photos (couple_id, created_at DESC);

CREATE INDEX IF NOT EXISTS couple_photos_entry_idx
ON couple_photos (entry_id) WHERE entry_id IS NOT NULL;
