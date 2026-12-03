-- PLQ-573 (D60, a1): a run waiting for one of its payer's devices waits until `runner_wait_until`
-- (chat 30 min, workflows and automations 24 h), then it is blocked with "Hand off...".
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS runner_wait_until timestamptz;
CREATE INDEX IF NOT EXISTS agent_runs_runner_wait_idx ON agent_runs (runner_wait_until) WHERE status = 'waiting_for_runner';

-- Runs already waiting get their deadline from now (none is blocked by the upgrade itself).
-- Idempotent: only rows without a deadline.
UPDATE agent_runs
   SET runner_wait_until = now() + CASE
         WHEN coalesce(context ->> 'workflowRunId', context ->> 'automationId', '') <> '' THEN interval '24 hours'
         ELSE interval '30 minutes'
       END
 WHERE status = 'waiting_for_runner' AND runner_wait_until IS NULL;

-- D60 (d1): a new agent names no device; each run goes to its payer's own devices. Existing
-- agents keep their value: a stored `server` still means the server while the transitional server
-- mode (HIVE_SERVER_AGENTS) is on and means "no choice" once it is off (agents/runner.ts).
ALTER TABLE agents ALTER COLUMN runner_target SET DEFAULT 'my-device';
