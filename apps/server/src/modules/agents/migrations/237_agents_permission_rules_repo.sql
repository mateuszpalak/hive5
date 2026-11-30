-- PLQ-458 (D36 step 8/10): file-based „Zawsze pozwalaj” rules (edit_path / write_path) belong to
-- one project repository, so `src/**` approved in `web` does not apply in `payments`.
--
-- - agent_permission_rules.repo_id: the repository of the run's workspace when the rule was made.
--   Only file rules carry it; NULL on a file rule = runs that work without a repository (the
--   agent's own directory). Command, MCP and domain rules stay per project (repo_id always NULL).
--   Deleting the repository deletes its rules (never widened to "no repository").
-- - agent_runs.repo_id: the repository the run works in (NULL = none). A plain uuid, not a
--   foreign key: when the repository is deleted the run keeps the id, so no rule of another
--   repository (or of "no repository") starts to match its worktree.
--
-- Existing file rules are assigned once (only when the column is added, so a second run changes
-- nothing): the repository of the run that created the rule (its `context.repoId`, else its task's
-- repository), else the project's primary repository (the legacy single checkout). A rule made in
-- the agent's own directory (`workspaces/agents/…`) keeps NULL. Active runs get repo_id the same
-- way. The legacy single repository was the primary one, so nothing changes for projects with one
-- repository.
DO $$
DECLARE
  has_task_repo boolean := EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'tasks' AND column_name = 'repo_id'
  );
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'agent_runs' AND column_name = 'repo_id'
  ) THEN
    ALTER TABLE agent_runs ADD COLUMN repo_id uuid;
    -- active runs: their routed repository (scratch runs keep NULL)
    UPDATE agent_runs r SET repo_id = pr.id
    FROM project_repos pr
    WHERE r.status IN ('queued', 'running', 'blocked')
      AND r.context ->> 'repoId' ~* '^[0-9a-f-]{36}$' AND pr.id = (r.context ->> 'repoId')::uuid
      AND pr.project_id::text = r.context ->> 'projectId';
    IF has_task_repo THEN
      EXECUTE $q$
        UPDATE agent_runs r SET repo_id = t.repo_id
        FROM tasks t
        WHERE r.repo_id IS NULL AND r.status IN ('queued', 'running', 'blocked')
          AND r.context ->> 'taskId' ~* '^[0-9a-f-]{36}$' AND t.id = (r.context ->> 'taskId')::uuid
          AND t.repo_id IS NOT NULL
          AND (r.cwd IS NULL OR r.cwd NOT LIKE '%/workspaces/agents/%')$q$;
    END IF;
    UPDATE agent_runs r SET repo_id = pr.id
    FROM project_repos pr
    WHERE r.repo_id IS NULL AND r.status IN ('queued', 'running', 'blocked')
      AND pr.is_primary AND pr.project_id::text = r.context ->> 'projectId'
      AND r.cwd IS NOT NULL AND r.cwd NOT LIKE '%/workspaces/agents/%';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'agent_permission_rules' AND column_name = 'repo_id'
  ) THEN
    ALTER TABLE agent_permission_rules ADD COLUMN repo_id uuid REFERENCES project_repos (id) ON DELETE CASCADE;

    -- 1. the repository the source run named
    UPDATE agent_permission_rules pr SET repo_id = repo.id
    FROM agent_approvals a, agent_runs r, project_repos repo
    WHERE pr.kind IN ('edit_path', 'write_path') AND pr.project_id IS NOT NULL
      AND a.id = pr.source_approval_id AND r.id = a.run_id
      AND (r.cwd IS NULL OR r.cwd NOT LIKE '%/workspaces/agents/%')
      AND r.context ->> 'repoId' ~* '^[0-9a-f-]{36}$' AND repo.id = (r.context ->> 'repoId')::uuid
      AND repo.project_id = pr.project_id;
    -- 2. the repository of the source run's task
    IF has_task_repo THEN
      EXECUTE $q$
        UPDATE agent_permission_rules pr SET repo_id = t.repo_id
        FROM agent_approvals a, agent_runs r, tasks t, project_repos repo
        WHERE pr.repo_id IS NULL AND pr.kind IN ('edit_path', 'write_path') AND pr.project_id IS NOT NULL
          AND a.id = pr.source_approval_id AND r.id = a.run_id
          AND (r.cwd IS NULL OR r.cwd NOT LIKE '%/workspaces/agents/%')
          AND r.context ->> 'taskId' ~* '^[0-9a-f-]{36}$' AND t.id = (r.context ->> 'taskId')::uuid
          AND repo.id = t.repo_id AND repo.project_id = pr.project_id$q$;
    END IF;
    -- 3. the project's primary repository, unless the rule was made in the agent's own directory
    UPDATE agent_permission_rules pr SET repo_id = repo.id
    FROM project_repos repo
    WHERE pr.repo_id IS NULL AND pr.kind IN ('edit_path', 'write_path') AND pr.project_id IS NOT NULL
      AND repo.project_id = pr.project_id AND repo.is_primary
      AND NOT EXISTS (
        SELECT 1 FROM agent_approvals a JOIN agent_runs r ON r.id = a.run_id
        WHERE a.id = pr.source_approval_id AND r.cwd LIKE '%/workspaces/agents/%'
      );
  END IF;
END $$;

ALTER TABLE agent_permission_rules DROP CONSTRAINT IF EXISTS agent_permission_rules_repo_kind_check;
ALTER TABLE agent_permission_rules ADD CONSTRAINT agent_permission_rules_repo_kind_check
  CHECK (repo_id IS NULL OR (kind IN ('edit_path', 'write_path') AND project_id IS NOT NULL));

CREATE INDEX IF NOT EXISTS agent_permission_rules_repo_idx ON agent_permission_rules (repo_id) WHERE repo_id IS NOT NULL;

-- one active rule per scope + shape, now also per repository
DROP INDEX IF EXISTS agent_permission_rules_unique_idx;
CREATE UNIQUE INDEX agent_permission_rules_unique_idx ON agent_permission_rules (
  org_id,
  COALESCE(project_id, '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE(agent_id, '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE(applies_to_user_id, '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE(repo_id, '00000000-0000-0000-0000-000000000000'::uuid),
  kind,
  pattern
) WHERE revoked_at IS NULL;
