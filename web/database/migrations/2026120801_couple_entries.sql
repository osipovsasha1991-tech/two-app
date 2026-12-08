CREATE TABLE IF NOT EXISTS couple_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('plan', 'memory', 'collection', 'note', 'goal', 'habit')),
    title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
    body TEXT NOT NULL DEFAULT '' CHECK (char_length(body) <= 10000),
    url TEXT CHECK (url IS NULL OR char_length(url) <= 2048),
    starts_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS couple_entries_couple_kind_created_idx
ON couple_entries (couple_id, kind, created_at DESC);

CREATE INDEX IF NOT EXISTS couple_entries_couple_plan_date_idx
ON couple_entries (couple_id, starts_at)
WHERE kind = 'plan' AND starts_at IS NOT NULL;
