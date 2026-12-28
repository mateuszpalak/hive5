-- PLQ-918 (D186): the factory results read usage and approvals by workflow run and look up the runs of a
-- pull request by its branch. Indexes only, no data change.
CREATE INDEX IF NOT EXISTS agent_turn_usage_workflow_run_idx ON agent_turn_usage (workflow_run_id) WHERE workflow_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS agent_runs_workflow_run_idx ON agent_runs ((context ->> 'workflowRunId')) WHERE context ? 'workflowRunId';
CREATE INDEX IF NOT EXISTS agent_runs_branch_idx ON agent_runs (org_id, branch) WHERE branch IS NOT NULL;
