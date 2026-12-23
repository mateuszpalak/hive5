CREATE TABLE a2a_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  agent_id     uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name         text NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz
);
CREATE INDEX a2a_tokens_agent_idx ON a2a_tokens (agent_id, created_at DESC);
CREATE INDEX a2a_tokens_user_idx ON a2a_tokens (user_id);

CREATE TABLE a2a_legacy_api_tokens (
  session_id uuid PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE
);
INSERT INTO a2a_legacy_api_tokens (session_id)
SELECT id FROM sessions WHERE client = 'api' AND revoked_at IS NULL AND expires_at > now()
ON CONFLICT DO NOTHING;
