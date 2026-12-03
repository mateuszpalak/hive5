-- PLQ-561 part 6 (D57): a change of a workflow decision point is delivered as a revision run of
-- the workflow (`change_delivery = 'workflow_revision'`, `revision_workflow_run_id` set).
--
-- Existing rows: none are changed (only the allowed values grow). Idempotent.

ALTER TABLE agent_run_decisions DROP CONSTRAINT IF EXISTS agent_run_decisions_change_delivery_check;
ALTER TABLE agent_run_decisions
  ADD CONSTRAINT agent_run_decisions_change_delivery_check CHECK (change_delivery IN ('steer', 'queued', 'turn', 'new_run', 'workflow_revision'));

CREATE INDEX IF NOT EXISTS agent_run_decisions_revision_workflow_idx ON agent_run_decisions (revision_workflow_run_id) WHERE revision_workflow_run_id IS NOT NULL;
