-- Agents module (PLAN §4, §5): agent definitions, sidebar status with per-user "seen" tracking,
-- runs with persisted transcripts, and human approvals requested by running agents.

CREATE TABLE agents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  slug            text NOT NULL,
  name            text NOT NULL,
  avatar          text,
  role            text NOT NULL DEFAULT '',
  description     text NOT NULL DEFAULT '',
  persona         text NOT NULL DEFAULT '',
  traits          text[] NOT NULL DEFAULT '{}',
  instructions    text NOT NULL DEFAULT '',
  model           text NOT NULL DEFAULT 'sonnet',
  provider        text NOT NULL DEFAULT 'claude',
  skills          text[] NOT NULL DEFAULT '{}',
  apps            text[] NOT NULL DEFAULT '{}',
  permissions     text NOT NULL DEFAULT 'ask_first' CHECK (permissions IN ('read_only', 'ask_first', 'full')),
  knowledge_scope jsonb NOT NULL DEFAULT '{"kind":"org"}'::jsonb,
  -- where runs execute: 'server' (v1), later 'device:<id>' / 'my-device' (PLAN §4a)
  runner_target   text NOT NULL DEFAULT 'server',
  author_id       uuid REFERENCES users (id) ON DELETE SET NULL,
  version         text NOT NULL DEFAULT '1.0.0',
  source          text NOT NULL DEFAULT 'custom' CHECK (source IN ('marketplace', 'custom')),
  -- marketplace item slug for source = marketplace
  source_slug     text,
  -- raw status; viewers see 'done' as 'idle' once they have seen the latest turn
  status          text NOT NULL DEFAULT 'idle' CHECK (status IN ('working', 'blocked', 'done', 'idle')),
  status_reason   text,
  status_run_id   uuid,
  -- number of finished runs (herdr-style "turn"), compared against agent_seen.seen_turn
  turn            integer NOT NULL DEFAULT 0,
  last_run_at     timestamptz,
  archived_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, slug)
);
CREATE INDEX agents_org_idx ON agents (org_id) WHERE archived_at IS NULL;
CREATE TRIGGER agents_touch BEFORE UPDATE ON agents FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

CREATE TABLE agent_seen (
  agent_id  uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  seen_turn integer NOT NULL DEFAULT 0,
  seen_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, user_id)
);

CREATE TABLE agent_runs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id            uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  org_id              uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  acting_user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status              text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'blocked', 'succeeded', 'failed', 'cancelled')),
  prompt              text NOT NULL,
  context             jsonb NOT NULL DEFAULT '{}'::jsonb,
  provider            text NOT NULL,
  model               text,
  runner              text NOT NULL DEFAULT 'server',
  cwd                 text,
  provider_session_id text,
  result              text,
  error               text,
  usage               jsonb,
  event_count         integer NOT NULL DEFAULT 0,
  started_at          timestamptz NOT NULL DEFAULT now(),
  finished_at         timestamptz
);
CREATE INDEX agent_runs_agent_idx ON agent_runs (agent_id, started_at DESC);
CREATE INDEX agent_runs_org_idx ON agent_runs (org_id, started_at DESC);
CREATE INDEX agent_runs_active_idx ON agent_runs (status) WHERE status IN ('queued', 'running', 'blocked');
CREATE INDEX agent_runs_conversation_idx ON agent_runs (agent_id, acting_user_id, (context ->> 'conversationKey'), started_at DESC)
  WHERE context ? 'conversationKey';

-- Transcript: every run event except streaming text deltas (the final "message" event has the text).
CREATE TABLE agent_run_events (
  run_id     uuid NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
  seq        integer NOT NULL,
  type       text NOT NULL,
  data       jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE agent_approvals (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id         uuid NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
  agent_id       uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  org_id         uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  acting_user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- tool: a tool call in ask_first mode; request: the agent called request_approval
  kind           text NOT NULL CHECK (kind IN ('tool', 'request')),
  title          text NOT NULL,
  detail         text NOT NULL DEFAULT '',
  tool           text,
  input          jsonb,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  decided_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  comment        text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_at     timestamptz
);
CREATE INDEX agent_approvals_pending_idx ON agent_approvals (org_id, acting_user_id) WHERE status = 'pending';
CREATE INDEX agent_approvals_run_idx ON agent_approvals (run_id);
