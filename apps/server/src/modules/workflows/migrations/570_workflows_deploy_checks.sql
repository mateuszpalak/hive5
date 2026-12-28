-- PLQ-920 (D193): after a merge, was the deploy healthy? One switch per project and one check per merged pull request.
-- No existing rows change: only pull requests merged after a project is switched on get a check.

CREATE TABLE workflow_deploy_settings (
  project_id   uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  org_id       uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  enabled_at   timestamptz,
  environment  text NOT NULL,
  watch_hours  integer NOT NULL CHECK (watch_hours BETWEEN 1 AND 24),
  updated_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- next_check_at is also the lease: a claim moves it forward, so two workers never read Sentry for the same row
-- and a claim lost in a restart is taken again when the lease ends.
CREATE TABLE workflow_deploy_checks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  project_id       uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  pull_request_id  uuid NOT NULL UNIQUE REFERENCES workflow_pull_requests (id) ON DELETE CASCADE,
  environment      text NOT NULL,
  watch_hours      integer NOT NULL,
  merged_at        timestamptz NOT NULL,
  merge_commit     text,
  sentry_project   text,
  state            text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'watching', 'healthy', 'regression', 'uncertain', 'unchecked')),
  reason           text,
  release_version  text,
  release_url      text,
  release_commits  integer,
  deployed_at      timestamptz,
  figures          jsonb,
  failures         integer NOT NULL DEFAULT 0,
  next_check_at    timestamptz DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  handled_at       timestamptz,
  handled_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  fix_task_id      uuid,
  CHECK ((state IN ('waiting', 'watching')) = (next_check_at IS NOT NULL)),
  CHECK ((state IN ('waiting', 'watching')) = (finished_at IS NULL)),
  CHECK (state <> 'watching' OR deployed_at IS NOT NULL)
);
CREATE INDEX workflow_deploy_checks_due_idx ON workflow_deploy_checks (next_check_at) WHERE next_check_at IS NOT NULL;
CREATE INDEX workflow_deploy_checks_open_idx ON workflow_deploy_checks (org_id) WHERE state = 'regression' AND handled_at IS NULL;
CREATE INDEX workflow_deploy_checks_project_idx ON workflow_deploy_checks (project_id);
