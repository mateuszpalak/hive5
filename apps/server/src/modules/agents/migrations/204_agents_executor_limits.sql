-- v2 PLAN §5a: a handed-off run executes on another member's account / device.
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS executor_user_id uuid REFERENCES users (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS agent_runs_executor_idx ON agent_runs (executor_user_id, started_at DESC) WHERE executor_user_id IS NOT NULL;

-- Last known provider limits per user (pulled by the CLI or pushed by runs' rate_limit events):
-- the team limits view reads these instead of starting a CLI per person.
CREATE TABLE IF NOT EXISTS provider_limit_snapshots (
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  provider   text NOT NULL,
  limits     jsonb NOT NULL,
  source     text NOT NULL CHECK (source IN ('pull', 'push')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, provider)
);
