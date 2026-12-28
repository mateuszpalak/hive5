CREATE TABLE automation_pr_fix_switches (
  org_id        uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id    uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  max_attempts  integer NOT NULL CHECK (max_attempts BETWEEN 1 AND 5),
  enabled_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX automation_pr_fix_switches_org_idx ON automation_pr_fix_switches (org_id);

CREATE TABLE automation_pr_fixes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id       uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  subject          text NOT NULL,
  repo             text NOT NULL,
  pr_number        integer NOT NULL,
  pr_url           text NOT NULL,
  branch           text NOT NULL,
  base_branch      text NOT NULL,
  state            text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'fixing', 'checking', 'green', 'needs_person', 'stopped', 'closed')),
  reason           text,
  origin_run_id    uuid NOT NULL,
  agent_id         uuid NOT NULL,
  payer_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id          uuid,
  workflow_run_id  uuid,
  max_attempts     integer NOT NULL,
  attempts_used    integer NOT NULL DEFAULT 0,
  known_head       text NOT NULL,
  heads            text[] NOT NULL,
  limit_windows    jsonb NOT NULL DEFAULT '{}'::jsonb,
  deferrals        integer NOT NULL DEFAULT 0,
  wake_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, subject, origin_run_id)
);
CREATE UNIQUE INDEX automation_pr_fixes_current_idx ON automation_pr_fixes (org_id, subject) WHERE state NOT IN ('stopped', 'closed');
CREATE INDEX automation_pr_fixes_wake_idx ON automation_pr_fixes (wake_at) WHERE wake_at IS NOT NULL;
CREATE INDEX automation_pr_fixes_task_idx ON automation_pr_fixes (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX automation_pr_fixes_workflow_run_idx ON automation_pr_fixes (workflow_run_id) WHERE workflow_run_id IS NOT NULL;
CREATE INDEX automation_pr_fixes_origin_run_idx ON automation_pr_fixes (origin_run_id);

CREATE TABLE automation_pr_fix_attempts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  fix_id       uuid NOT NULL REFERENCES automation_pr_fixes(id) ON DELETE CASCADE,
  number       integer NOT NULL,
  state        text NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'pushed', 'not_pushed', 'failed')),
  run_id       uuid,
  head_before  text NOT NULL,
  head_after   text,
  other_heads  text[] NOT NULL DEFAULT '{}',
  feedback_ids uuid[] NOT NULL DEFAULT '{}',
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  UNIQUE (fix_id, number)
);
CREATE UNIQUE INDEX automation_pr_fix_attempts_running_idx ON automation_pr_fix_attempts (fix_id) WHERE state = 'running';
CREATE UNIQUE INDEX automation_pr_fix_attempts_run_idx ON automation_pr_fix_attempts (run_id) WHERE run_id IS NOT NULL;

CREATE TABLE automation_pr_fix_feedback (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  fix_id          uuid NOT NULL REFERENCES automation_pr_fixes(id) ON DELETE CASCADE,
  key             text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('checks', 'review', 'conflict')),
  state           text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'working', 'fixed', 'dismissed', 'needs_person')),
  label           text NOT NULL,
  url             text,
  review_id       bigint,
  head            text NOT NULL,
  reason          text,
  said_by_agent   boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (fix_id, key)
);
