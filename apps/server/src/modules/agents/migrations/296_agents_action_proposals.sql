-- PLQ-691 (D110): an action an agent proposes and a person runs with "Do it". The server keeps the
-- action and its parameters; the person the run acted for (addressed_to) runs it once.
CREATE TABLE IF NOT EXISTS agent_action_proposals (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  agent_id     uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  run_id       uuid,
  channel_id   uuid NOT NULL REFERENCES chat_channels (id) ON DELETE CASCADE,
  message_id   uuid,
  addressed_to uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  action       jsonb NOT NULL,
  reason       text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed', 'dismissed')),
  result       jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_at   timestamptz,
  expires_at   timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_action_proposals_channel_idx ON agent_action_proposals (channel_id, created_at);
