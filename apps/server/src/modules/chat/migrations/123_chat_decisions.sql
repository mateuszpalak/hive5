-- PLQ-432: decision requests (hive tool `request_decision`, CLI `hive ask`) and the scoped tokens
-- scripts ask with. A decision is answered through its choice card (`metadata.choices.decision`);
-- the first answer wins (conditional UPDATE on status = 'pending').

CREATE TABLE chat_decision_tokens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          text NOT NULL,
  -- HMAC(SESSION_SECRET, 'decision:' || token); the token itself is shown once
  token_hash    text NOT NULL UNIQUE,
  scopes        text[] NOT NULL DEFAULT ARRAY['decisions:ask'],
  -- optional binding: the token asks only in this channel
  channel_id    uuid REFERENCES chat_channels(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz
);
CREATE INDEX chat_decision_tokens_user_idx ON chat_decision_tokens (user_id, org_id) WHERE revoked_at IS NULL;

CREATE TABLE chat_decisions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  channel_id       uuid NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
  message_id       uuid REFERENCES chat_messages(id) ON DELETE SET NULL,
  asked_by_kind    text NOT NULL CHECK (asked_by_kind IN ('agent', 'user')),
  asked_by_id      uuid NOT NULL,
  -- agents: the person the run works for; scripts: the token owner
  on_behalf_of     uuid REFERENCES users(id) ON DELETE SET NULL,
  -- agents module (higher range): plain uuid, no foreign key
  run_id           uuid,
  token_id         uuid REFERENCES chat_decision_tokens(id) ON DELETE SET NULL,
  client_key       text,
  question         text NOT NULL,
  options          jsonb NOT NULL,
  allow_free_text  boolean NOT NULL DEFAULT false,
  context          text,
  addressed_to     uuid REFERENCES users(id) ON DELETE SET NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'answered', 'expired', 'cancelled')),
  answer_key       text,
  answer_text      text,
  answered_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  answered_at      timestamptz,
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX chat_decisions_client_key_idx ON chat_decisions (org_id, asked_by_kind, asked_by_id, client_key) WHERE client_key IS NOT NULL;
CREATE INDEX chat_decisions_pending_idx ON chat_decisions (org_id, addressed_to) WHERE status = 'pending';
CREATE INDEX chat_decisions_message_idx ON chat_decisions (message_id);
