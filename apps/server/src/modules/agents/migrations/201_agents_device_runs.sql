-- PLAN §4a: runs on user devices. A run whose device is offline waits in `waiting_for_runner`
-- (survives restarts); `runner_job` keeps what the device needs to execute it.
ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_status_check;
ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_status_check
  CHECK (status IN ('queued', 'running', 'blocked', 'waiting_for_runner', 'succeeded', 'failed', 'cancelled'));
ALTER TABLE agent_runs ADD COLUMN runner_job jsonb;
CREATE INDEX agent_runs_waiting_idx ON agent_runs (runner) WHERE status = 'waiting_for_runner';
