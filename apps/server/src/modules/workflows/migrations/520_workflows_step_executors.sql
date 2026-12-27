-- PLQ-859 (D9): who runs a handed off agent step leaves the run context, which callers can write, for a column that
-- only WorkflowsService.handoffStep writes.
--
-- Existing rows: an entry of context.stepExecutors moves only when the audit log has the matching accepted handoff
-- (workflow.step.handed_off with the same node and executor); any other entry is dropped. The key leaves the context
-- of every run. Idempotent: a second run finds no key to move.

ALTER TABLE workflow_runs
  ADD COLUMN IF NOT EXISTS step_executors jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(step_executors) = 'object');

UPDATE workflow_runs r SET
  step_executors = r.step_executors || coalesce((
    SELECT jsonb_object_agg(e.key, e.value)
    FROM jsonb_each(CASE WHEN jsonb_typeof(r.context -> 'stepExecutors') = 'object' THEN r.context -> 'stepExecutors' ELSE '{}'::jsonb END) e
    WHERE EXISTS (
      SELECT 1 FROM audit_log a
      WHERE a.org_id = r.org_id AND a.action = 'workflow.step.handed_off' AND a.target = r.id::text
        AND a.data ->> 'nodeId' = e.key AND a.data ->> 'executorUserId' = e.value ->> 'executorUserId')
  ), '{}'::jsonb),
  context = r.context - 'stepExecutors'
WHERE jsonb_typeof(r.context) = 'object' AND r.context ? 'stepExecutors';
