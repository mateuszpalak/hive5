-- v3 (PLAN §15.1 p.5): temporary channels. A channel with `ttl_days` is archived automatically
-- after that many days without activity (`last_activity_at`: last message or „Przedłuż”).
-- Archived channels stay readable and searchable; `archive_reason` says who archived them.
ALTER TABLE chat_channels
  ADD COLUMN IF NOT EXISTS ttl_days integer CHECK (ttl_days IS NULL OR ttl_days BETWEEN 1 AND 365),
  ADD COLUMN IF NOT EXISTS last_activity_at timestamptz,
  ADD COLUMN IF NOT EXISTS archive_reason text CHECK (archive_reason IS NULL OR archive_reason IN ('manual', 'ttl')),
  -- channel-template slug the channel was created from (PLAN §15.1 p.10)
  ADD COLUMN IF NOT EXISTS template_slug text CHECK (template_slug IS NULL OR char_length(template_slug) BETWEEN 1 AND 120),
  -- DMs never expire
  ADD CONSTRAINT chat_channels_ttl_kind CHECK (ttl_days IS NULL OR kind IN ('public', 'private'));

-- the sweeper scans active temporary channels only
CREATE INDEX IF NOT EXISTS chat_channels_ttl_idx ON chat_channels (coalesce(last_activity_at, created_at))
  WHERE ttl_days IS NOT NULL AND archived_at IS NULL;
