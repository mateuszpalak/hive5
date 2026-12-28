-- PLQ-917 (D191): work streams. A stream coordinates ordinary workflow runs and tasks; it has no engine of its own.
--
-- workflows.builtin marks the two workflows Hive5 keeps for streams in an org ("plan", "task"); they are not listed
-- and cannot be started or edited by hand. No existing rows change.

ALTER TABLE workflows ADD COLUMN builtin text CHECK (builtin IN ('stream_plan', 'stream_task'));
CREATE UNIQUE INDEX workflows_builtin_idx ON workflows (org_id, builtin) WHERE builtin IS NOT NULL;

CREATE TABLE workflow_streams (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  project_id       uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  created_by       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title            text NOT NULL,
  goal             text NOT NULL,
  planner_agent_id uuid NOT NULL,
  status           text NOT NULL DEFAULT 'planning' CHECK (status IN ('planning', 'plan_failed', 'proposed', 'running', 'done', 'cancelled')),
  paused           boolean NOT NULL DEFAULT false,
  -- the plan run in progress: its number makes the start idempotent, its instruction is what the person asked to change
  plan_attempt     integer NOT NULL DEFAULT 1,
  plan_run_id      uuid,
  plan_instruction text,
  plan_issues      jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(plan_issues) = 'array'),
  -- the newest plan, and the one a person approved; nothing starts while they differ
  plan_version     integer,
  approved_version integer,
  approved_hash    text,
  approved_at      timestamptz,
  budget_usd       double precision CHECK (budget_usd > 0),
  max_starts       integer CHECK (max_starts > 0),
  max_parallel     integer CHECK (max_parallel > 0),
  starts           integer NOT NULL DEFAULT 0,
  budget_hit_at    timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'running' OR (approved_version = plan_version AND budget_usd IS NOT NULL AND max_starts IS NOT NULL AND max_parallel IS NOT NULL))
);
CREATE INDEX workflow_streams_org_idx ON workflow_streams (org_id, created_at DESC);
CREATE INDEX workflow_streams_open_idx ON workflow_streams (id) WHERE status IN ('planning', 'running');
CREATE TRIGGER workflow_streams_touch BEFORE UPDATE ON workflow_streams FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

-- Plans are never changed: a change is a new version, and an approval names the version and the hash of its content.
CREATE TABLE workflow_stream_plans (
  stream_id   uuid NOT NULL REFERENCES workflow_streams (id) ON DELETE CASCADE,
  version     integer NOT NULL,
  hash        text NOT NULL,
  tasks       jsonb NOT NULL CHECK (jsonb_typeof(tasks) = 'array'),
  author_kind text NOT NULL CHECK (author_kind IN ('agent', 'user')),
  author_id   uuid,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stream_id, version)
);

CREATE TABLE workflow_stream_tasks (
  stream_id       uuid NOT NULL REFERENCES workflow_streams (id) ON DELETE CASCADE,
  key             text NOT NULL,
  state           text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'started', 'in_review', 'done', 'failed')),
  attempt         integer NOT NULL DEFAULT 0,
  branch          text,
  task_id         uuid,
  run_id          uuid,
  reason          text,
  detail          text,
  pr_repo         text,
  pr_number       integer,
  pull_request_id uuid REFERENCES workflow_pull_requests (id) ON DELETE SET NULL,
  done_by         uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stream_id, key)
);
CREATE INDEX workflow_stream_tasks_run_idx ON workflow_stream_tasks (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX workflow_stream_tasks_pull_request_idx ON workflow_stream_tasks (pull_request_id) WHERE pull_request_id IS NOT NULL;
CREATE TRIGGER workflow_stream_tasks_touch BEFORE UPDATE ON workflow_stream_tasks FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();
