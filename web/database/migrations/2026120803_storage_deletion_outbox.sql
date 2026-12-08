CREATE TABLE IF NOT EXISTS object_storage_deletions (
    object_key TEXT PRIMARY KEY CHECK (object_key LIKE 'avatars/%' OR object_key LIKE 'couples/%'),
    enqueued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_attempt_at TIMESTAMPTZ
);

ALTER TABLE object_storage_deletions
ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS object_storage_deletions_retry_idx
ON object_storage_deletions (next_attempt_at, object_key);
