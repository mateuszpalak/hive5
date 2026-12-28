ALTER TABLE agent_approvals ADD COLUMN IF NOT EXISTS used_at timestamptz;
UPDATE agent_approvals SET used_at = coalesce(decided_at, now()) WHERE kind = 'tool' AND status = 'approved' AND used_at IS NULL;
CREATE INDEX IF NOT EXISTS agent_approvals_unused_idx ON agent_approvals (run_id, tool) WHERE kind = 'tool' AND status = 'approved' AND used_at IS NULL;
