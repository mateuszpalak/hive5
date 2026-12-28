-- PLQ-924 (D66): who completed a step by hand is read from meta.completedBy, which only the server writes, and no
-- longer from output.completedBy, which an agent, a remote agent or an app can also fill in.
--
-- Existing rows get meta.completedBy only with proof apart from the output: a human_task step (the server alone writes
-- its output), or an agent / action step whose manual completion by the same person is in the audit log
-- (workflow.step.completed_manually). Steps copied into a revision follow the step they were copied from. Any other
-- output.completedBy gives no access. The output is not changed. Idempotent.

WITH RECURSIVE proven AS (
  SELECT s.id, s.output ->> 'completedBy' AS completed_by
  FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id
  WHERE s.output ->> 'completedBy' IS NOT NULL
    AND (s.node_kind = 'human_task'
      OR EXISTS (
        SELECT 1 FROM audit_log a
        WHERE a.org_id = r.org_id AND a.action = 'workflow.step.completed_manually' AND a.target = s.id::text
          AND a.actor_kind = 'user' AND a.actor_id::text = s.output ->> 'completedBy'))
  UNION
  SELECT c.id, p.completed_by
  FROM proven p JOIN workflow_steps c ON c.meta -> 'copiedFrom' ->> 'stepId' = p.id::text
  WHERE c.output ->> 'completedBy' = p.completed_by
)
UPDATE workflow_steps s SET meta = s.meta || jsonb_build_object('completedBy', p.completed_by)
FROM proven p
WHERE s.id = p.id AND NOT s.meta ? 'completedBy';
