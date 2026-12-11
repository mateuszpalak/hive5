-- PLQ-676 (D99): a run started by a workflow, an automation or a task waits in a queue when its
-- device already runs as many runs as it allows at once (`maxConcurrentRuns`), instead of failing.
-- runner_wait_reason says why a `waiting_for_runner` run waits: 'offline' (the device is offline,
-- D60) or 'busy' (no free slot on the device). Existing rows keep NULL, which means 'offline'.
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS runner_wait_reason text CHECK (runner_wait_reason IN ('offline', 'busy'));
CREATE INDEX IF NOT EXISTS agent_runs_slot_queue_idx ON agent_runs (runner, started_at) WHERE status = 'waiting_for_runner' AND runner_wait_reason = 'busy';
