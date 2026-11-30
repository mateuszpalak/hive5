-- PLQ-437: cleaning up agent worktrees after their pull request was merged on GitHub.
--
-- agent_worktree_settings: the organisation's "remove worktree after merge" setting
--   (auto / ask / never); no row = the default `ask`.
-- agent_worktree_cleanups: one row per merged PR that matched a server agent worktree: removed right
--   away (`auto`), or waiting for a person (`pending`), then `removed` / `kept` / `failed`. The
--   branch always stays.

CREATE TABLE IF NOT EXISTS agent_worktree_settings (
  org_id      uuid PRIMARY KEY REFERENCES orgs (id) ON DELETE CASCADE,
  on_merge    text NOT NULL DEFAULT 'ask' CHECK (on_merge IN ('auto', 'ask', 'never')),
  updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agent_worktree_cleanups (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  -- no FK: the tasks module (4xx) migrates after agents
  task_id          uuid,
  project_id       uuid REFERENCES projects (id) ON DELETE SET NULL,
  -- D36: the project repository of the worktree (NULL = the project's legacy settings); a plain
  -- uuid like agent_runs.repo_id: a deleted repository is looked up as missing
  repo_id          uuid,
  workspace        text NOT NULL,
  branch           text NOT NULL,
  repo             text NOT NULL,
  pull_number      integer NOT NULL,
  pull_url         text,
  head_sha         text,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'removed', 'kept', 'failed')),
  blockers         text[] NOT NULL DEFAULT '{}',
  automatic        boolean NOT NULL DEFAULT false,
  -- people who ran agents in the worktree: they are asked and may decide (admins too)
  notify_user_ids  uuid[] NOT NULL DEFAULT '{}',
  error            text,
  decided_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_worktree_cleanups_pending_idx ON agent_worktree_cleanups (org_id, workspace) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS agent_worktree_cleanups_org_idx ON agent_worktree_cleanups (org_id, created_at DESC);
