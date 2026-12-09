-- PLQ-619 (D85): provider limits belong to the provider account, not to the person. One person may
-- be signed in to different Claude accounts on different devices; their readings must not mix.
-- account_key: 'email:<address>' (the account the device reports), 'device:<id>' (the device
-- reported none), 'server' (the server's own login, D60 h2), 'unknown' (no known runner).
-- Existing rows keep '' (one reading per person, possibly mixed): used until the person's first
-- keyed reading replaces it. Idempotent.
ALTER TABLE provider_limit_snapshots ADD COLUMN IF NOT EXISTS account_key text NOT NULL DEFAULT '';
ALTER TABLE provider_limit_snapshots DROP CONSTRAINT IF EXISTS provider_limit_snapshots_pkey;
ALTER TABLE provider_limit_snapshots ADD PRIMARY KEY (user_id, provider, account_key);
