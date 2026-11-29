-- PLQ-429: review of an agent's result in a task worktree (versioned diff, „Przyjmij tę wersję” / „Popraw”).
--
-- agent_runs.start_commit: snapshot commit of the run's task worktree taken before the agent's
-- turn (the base of a new review: files that were already dirty are not attributed to the agent).
-- agent_result_reviews: one open review per worktree; closed when the accepted version is
-- committed to the task branch (status 'merged').
-- agent_result_versions: immutable versions — a snapshot commit (hidden ref
-- refs/hive/results/<review>/v<n>) and its file list; decisions name the version.
-- Existing runs and worktrees are untouched: reviews start with the next agent turn.

ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS start_commit text;

CREATE TABLE IF NOT EXISTS agent_result_reviews (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  agent_id          uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  -- no FK: the tasks module (4xx) migrates after agents
  task_id           uuid,
  project_id        uuid REFERENCES projects (id) ON DELETE SET NULL,
  workspace         text NOT NULL,
  branch            text,
  base_sha          text NOT NULL,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'revising', 'accepted', 'merged')),
  accepted_version  integer,
  accepted_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  accepted_at       timestamptz,
  revision_run_id   uuid REFERENCES agent_runs (id) ON DELETE SET NULL,
  merged_at         timestamptz,
  merged_by         uuid REFERENCES users (id) ON DELETE SET NULL,
  merge_sha         text,
  merge_branch      text,
  merge_pushed      boolean NOT NULL DEFAULT false,
  merge_url         text,
  merge_error       text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_result_reviews_open_idx ON agent_result_reviews (org_id, workspace) WHERE status <> 'merged';
CREATE INDEX IF NOT EXISTS agent_result_reviews_task_idx ON agent_result_reviews (task_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_result_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id       uuid NOT NULL REFERENCES agent_result_reviews (id) ON DELETE CASCADE,
  org_id          uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  version         integer NOT NULL CHECK (version >= 1),
  run_id          uuid NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
  commit_sha      text NOT NULL,
  tree_sha        text NOT NULL,
  files           jsonb NOT NULL DEFAULT '[]'::jsonb,
  additions       integer NOT NULL DEFAULT 0,
  deletions       integer NOT NULL DEFAULT 0,
  feedback        text,
  feedback_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'superseded')),
  decided_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (review_id, version),
  UNIQUE (run_id)
);
