-- Idea F3: opt-in router for channel messages without an @mention. `agent_router` holds the channel's
-- settings ({ enabled, maxPerHour, topics: { agentId: [..] } }); NULL = off (the default).
ALTER TABLE chat_channels ADD COLUMN IF NOT EXISTS agent_router jsonb;

-- Every router decision (who was considered, the judge's scores, what happened) for the channel's
-- managers, and the per-channel hourly cap on routed turns.
CREATE TABLE IF NOT EXISTS chat_router_decisions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  channel_id  uuid NOT NULL REFERENCES chat_channels (id) ON DELETE CASCADE,
  message_id  uuid NOT NULL REFERENCES chat_messages (id) ON DELETE CASCADE,
  author_id   uuid NOT NULL,
  outcome     text NOT NULL CHECK (outcome IN ('invoked', 'passed', 'below_threshold', 'no_candidates', 'rate_limited', 'payer_skipped', 'judge_failed', 'agent_failed')),
  agent_id    uuid,
  score       real,
  reason      text,
  candidates  jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_router_decisions_channel_idx ON chat_router_decisions (channel_id, created_at DESC);
