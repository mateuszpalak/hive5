CREATE INDEX IF NOT EXISTS agent_runs_org_finished_idx ON agent_runs (org_id, finished_at DESC);
