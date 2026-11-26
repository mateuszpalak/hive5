-- Workflows (PLAN §8): versioned graph definitions, durable runs and steps, approval gates, artifacts.

CREATE TABLE workflows (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id    uuid REFERENCES projects(id) ON DELETE SET NULL,
  slug          text NOT NULL,
  name          text NOT NULL,
  description   text NOT NULL DEFAULT '',
  version       integer NOT NULL DEFAULT 1,
  graph         jsonb NOT NULL,
  source        text NOT NULL DEFAULT 'custom' CHECK (source IN ('marketplace', 'custom')),
  -- marketplace origin: "<slug>@<semver>"
  source_ref    text,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  archived_at   timestamptz
);
CREATE UNIQUE INDEX workflows_org_slug ON workflows (org_id, slug);
CREATE INDEX workflows_org_project ON workflows (org_id, project_id);
CREATE TRIGGER workflows_touch BEFORE UPDATE ON workflows FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

-- immutable snapshots; runs execute a fixed version
CREATE TABLE workflow_versions (
  workflow_id   uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  version       integer NOT NULL,
  graph         jsonb NOT NULL,
  name          text NOT NULL,
  note          text NOT NULL DEFAULT '',
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workflow_id, version)
);

CREATE TABLE workflow_runs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id       uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  workflow_version  integer NOT NULL,
  org_id            uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id        uuid REFERENCES projects(id) ON DELETE SET NULL,
  -- tasks live in a lower-numbered module but we keep a plain uuid (task may be external/removed)
  task_id           uuid,
  status            text NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'running', 'blocked', 'succeeded', 'failed', 'cancelled')),
  context           jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- engine state: { edges: { <edgeId>: 'taken' | 'skipped' } }
  state             jsonb NOT NULL DEFAULT '{"edges":{}}'::jsonb,
  started_by_kind   text NOT NULL CHECK (started_by_kind IN ('user', 'agent', 'system')),
  started_by_id     uuid,
  acting_user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  error             text,
  started_at        timestamptz NOT NULL DEFAULT now(),
  finished_at       timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workflow_runs_org_started ON workflow_runs (org_id, started_at DESC);
CREATE INDEX workflow_runs_workflow ON workflow_runs (workflow_id, started_at DESC);
CREATE INDEX workflow_runs_task ON workflow_runs (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX workflow_runs_active ON workflow_runs (status) WHERE status IN ('pending', 'running', 'blocked');
CREATE TRIGGER workflow_runs_touch BEFORE UPDATE ON workflow_runs FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

-- one row per node attempt; the latest attempt of a node is its current state
CREATE TABLE workflow_steps (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id        uuid NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id       text NOT NULL,
  node_kind     text NOT NULL,
  attempt       integer NOT NULL DEFAULT 1,
  status        text NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'running', 'blocked', 'succeeded', 'failed', 'skipped')),
  input         jsonb NOT NULL DEFAULT '{}'::jsonb,
  output        jsonb,
  log           text NOT NULL DEFAULT '',
  error         text,
  -- internal executor data (agentRunId, taskId, approval id …)
  meta          jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at    timestamptz,
  finished_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, node_id, attempt)
);
CREATE INDEX workflow_steps_run ON workflow_steps (run_id, node_id, attempt DESC);
CREATE INDEX workflow_steps_task ON workflow_steps ((meta->>'taskId')) WHERE status = 'blocked' AND node_kind = 'human_task';
CREATE TRIGGER workflow_steps_touch BEFORE UPDATE ON workflow_steps FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

CREATE TABLE workflow_approvals (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id              uuid NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  step_id             uuid NOT NULL REFERENCES workflow_steps(id) ON DELETE CASCADE,
  org_id              uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  node_id             text NOT NULL,
  title               text NOT NULL,
  criteria            text NOT NULL DEFAULT '',
  approver_ids        uuid[] NOT NULL DEFAULT '{}',
  mode                text NOT NULL DEFAULT 'any' CHECK (mode IN ('any', 'all')),
  required_artifacts  jsonb NOT NULL DEFAULT '[]'::jsonb,
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  -- [{ userId, decision, comment, at }]
  decisions           jsonb NOT NULL DEFAULT '[]'::jsonb,
  decided_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  comment             text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  decided_at          timestamptz
);
CREATE INDEX workflow_approvals_pending ON workflow_approvals (org_id) WHERE status = 'pending';
CREATE INDEX workflow_approvals_approvers ON workflow_approvals USING gin (approver_ids);
CREATE INDEX workflow_approvals_run ON workflow_approvals (run_id);

CREATE TABLE workflow_artifacts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id        uuid NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  step_id       uuid REFERENCES workflow_steps(id) ON DELETE SET NULL,
  node_id       text,
  name          text NOT NULL,
  title         text NOT NULL,
  -- knowledge document (null when the knowledge module is unavailable: body kept here)
  doc_id        uuid,
  body          text,
  created_by_kind text NOT NULL DEFAULT 'system',
  created_by_id uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workflow_artifacts_run ON workflow_artifacts (run_id, name);
