-- PLQ-609 (PLQ-604 e2, g1): every agent run carries the project it worked for, so run lists can
-- follow the current project ("All projects" and "No project" stay available). The run manager
-- sets it when a run starts (agents/runner.ts `resolveRunProject`): the run's own `projectId`,
-- else the task's project, else the workflow run's project, else the chat channel's project.
--
-- Existing rows: the same order is applied once to runs whose `project_id` is still NULL. A value
-- is taken only from a project of the run's own organization. Nothing else changes. Idempotent:
-- a second run only looks at rows that are still NULL. The tables of higher-numbered modules
-- (tasks 400, workflows 500) are read only when they exist (a fresh database has no runs yet).

ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES projects (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS agent_runs_org_project_idx ON agent_runs (org_id, project_id, started_at DESC);

-- 1. the run's own project (context.projectId)
UPDATE agent_runs r
   SET project_id = p.id
  FROM projects p
 WHERE r.project_id IS NULL
   AND r.context ->> 'projectId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   AND p.id = (r.context ->> 'projectId')::uuid
   AND p.org_id = r.org_id;

DO $$
BEGIN
  -- 2. the task's project
  IF to_regclass('public.tasks') IS NOT NULL THEN
    UPDATE agent_runs r
       SET project_id = t.project_id
      FROM tasks t
     WHERE r.project_id IS NULL
       AND r.context ->> 'taskId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND t.id = (r.context ->> 'taskId')::uuid
       AND t.org_id = r.org_id;
  END IF;

  -- 3. the workflow run's project
  IF to_regclass('public.workflow_runs') IS NOT NULL THEN
    UPDATE agent_runs r
       SET project_id = w.project_id
      FROM workflow_runs w
     WHERE r.project_id IS NULL
       AND w.project_id IS NOT NULL
       AND r.context ->> 'workflowRunId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND w.id = (r.context ->> 'workflowRunId')::uuid
       AND w.org_id = r.org_id;
  END IF;

  -- 4. the chat channel's project
  IF to_regclass('public.chat_channels') IS NOT NULL THEN
    UPDATE agent_runs r
       SET project_id = c.project_id
      FROM chat_channels c
     WHERE r.project_id IS NULL
       AND c.project_id IS NOT NULL
       AND r.context ->> 'channelId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND c.id = (r.context ->> 'channelId')::uuid
       AND c.org_id = r.org_id;
  END IF;
END
$$;
