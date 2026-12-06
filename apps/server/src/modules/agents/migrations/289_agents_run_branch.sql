-- D80: the Agents section of the sidebar lists the person's active runs by device, each with its
-- worktree. `branch` is the git branch the run works on: a server run's task / run worktree branch,
-- a device run's branch from its `run.snapshot` (NULL on a detached temporary worktree).
-- Existing rows keep NULL (not recorded); nothing else changes.
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS branch text;

-- the sidebar asks for the active runs one person pays for (D9: the payer's devices, D60)
CREATE INDEX IF NOT EXISTS agent_runs_active_payer_idx ON agent_runs (org_id, (coalesce(executor_user_id, acting_user_id)))
  WHERE status IN ('queued', 'running', 'blocked', 'waiting_for_runner');
