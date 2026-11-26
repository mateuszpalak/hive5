-- PLAN §4b / docs/HIVE-CORE.md §11: server runs executed by the hive-core daemon.
-- `runtime` says who executes a server run ('sdk' = in-process Agent SDK, 'core' = hive-core
-- session); core runs keep their session id and the last daemon event seq they processed, so a
-- restarted hive-server re-attaches to the session and ignores replayed events.
ALTER TABLE agent_runs ADD COLUMN runtime text NOT NULL DEFAULT 'sdk' CHECK (runtime IN ('sdk', 'core', 'device'));
ALTER TABLE agent_runs ADD COLUMN core_session_id text;
ALTER TABLE agent_runs ADD COLUMN core_last_seq bigint NOT NULL DEFAULT 0;
CREATE INDEX agent_runs_core_active_idx ON agent_runs (runtime) WHERE runtime = 'core' AND status IN ('queued', 'running', 'blocked');

-- Approvals asked by a hive-core session (tool permission prompts) or a device: the external
-- request id the decision is sent back with. Pending ones survive a hive-server restart.
ALTER TABLE agent_approvals ADD COLUMN external_id text;
CREATE INDEX agent_approvals_external_idx ON agent_approvals (run_id, external_id) WHERE external_id IS NOT NULL;

-- Global event cursor of the server's hive-core subscription (one row per daemon).
CREATE TABLE agent_core_cursor (
  daemon_id  text PRIMARY KEY,
  seq        bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Run-scoped MCP tokens (`hive_run_…`, HMAC stored): /mcp/run serves exactly that run's tools.
CREATE TABLE agent_run_tokens (
  token_hash text PRIMARY KEY,
  run_id     uuid NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX agent_run_tokens_run_idx ON agent_run_tokens (run_id);
