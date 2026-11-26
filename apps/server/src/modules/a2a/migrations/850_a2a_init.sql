-- A2A module (Agent2Agent protocol): remote A2A agents registered by an org ("zdalni agenci"),
-- conversation turns with them, Hive agents published as A2A servers and the A2A tasks those
-- servers handle.

-- External A2A agents (client side).
CREATE TABLE a2a_remote_agents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  slug            text NOT NULL,
  name            text NOT NULL,
  card_url        text NOT NULL,
  -- RemoteAgent.card (summary shown in the UI) and the card as fetched (used to build clients)
  card            jsonb,
  card_raw        jsonb,
  -- { kind: 'none' } | { kind: 'bearer', secret?: {$enc} } | { kind: 'api_key', headerName, secret?: {$enc} }
  auth            jsonb NOT NULL DEFAULT '{"kind":"none"}'::jsonb,
  enabled         boolean NOT NULL DEFAULT true,
  status          text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'unreachable', 'auth_failed', 'invalid_card')),
  status_message  text,
  created_by      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  last_checked_at timestamptz,
  UNIQUE (org_id, slug)
);
CREATE TRIGGER a2a_remote_agents_touch BEFORE UPDATE ON a2a_remote_agents FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

-- One conversation turn with a remote agent (mirrors a remote A2A Task).
CREATE TABLE a2a_remote_tasks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  remote_agent_id uuid NOT NULL REFERENCES a2a_remote_agents (id) ON DELETE CASCADE,
  org_id          uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  acting_user_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  task_id         text,
  context_id      text,
  state           text NOT NULL DEFAULT 'submitted',
  input           text NOT NULL,
  output          text,
  artifacts       jsonb NOT NULL DEFAULT '[]'::jsonb,
  error           text,
  context         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX a2a_remote_tasks_agent_idx ON a2a_remote_tasks (remote_agent_id, created_at DESC);
CREATE INDEX a2a_remote_tasks_user_idx ON a2a_remote_tasks (acting_user_id, created_at DESC);
CREATE INDEX a2a_remote_tasks_thread_idx ON a2a_remote_tasks (remote_agent_id, (context ->> 'threadId')) WHERE context ? 'threadId';
CREATE TRIGGER a2a_remote_tasks_touch BEFORE UPDATE ON a2a_remote_tasks FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

-- Hive agents published over A2A (server side). The row exists once an agent was published;
-- `enabled = false` keeps the settings but takes the endpoint down.
CREATE TABLE a2a_exposures (
  agent_id    uuid PRIMARY KEY REFERENCES agents (id) ON DELETE CASCADE,
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  enabled     boolean NOT NULL DEFAULT true,
  -- the agent card can be fetched without a token (discovery); the endpoint always needs one
  card_public boolean NOT NULL DEFAULT true,
  -- advertised skills; null = derived from the agent definition
  skills      jsonb,
  created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX a2a_exposures_org_idx ON a2a_exposures (org_id);
CREATE TRIGGER a2a_exposures_touch BEFORE UPDATE ON a2a_exposures FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

-- A2A tasks served by published agents (TaskStore of @a2a-js/sdk), scoped to the token owner.
CREATE TABLE a2a_server_tasks (
  id          text PRIMARY KEY,
  agent_id    uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  context_id  text NOT NULL,
  state       text NOT NULL,
  -- protobuf-JSON of the SDK Task (status, artifacts, history)
  task        jsonb NOT NULL,
  run_id      uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX a2a_server_tasks_owner_idx ON a2a_server_tasks (agent_id, user_id, updated_at DESC);
CREATE INDEX a2a_server_tasks_context_idx ON a2a_server_tasks (agent_id, user_id, context_id);
CREATE TRIGGER a2a_server_tasks_touch BEFORE UPDATE ON a2a_server_tasks FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();
