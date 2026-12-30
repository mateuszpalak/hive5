-- PLQ-918 (D186): what the factory results need and nothing recorded so far: the pull requests behind which
-- there is a workflow run, when GitHub says they were merged or closed, and each round of rework.
--
-- Existing rows: nothing is filled in for the past. workflow_results_start keeps the moment of this migration,
-- and the page says from which day the numbers hold.

CREATE TABLE IF NOT EXISTS workflow_pull_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  repo          text NOT NULL CHECK (repo = lower(repo)),
  number        integer NOT NULL CHECK (number > 0),
  url           text,
  state         text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'merged', 'closed')),
  ended_at      timestamptz,
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  next_check_at timestamptz DEFAULT now(),
  check_failed  boolean NOT NULL DEFAULT false,
  UNIQUE (org_id, repo, number),
  CHECK ((state = 'open') = (ended_at IS NULL))
);
CREATE INDEX IF NOT EXISTS workflow_pull_requests_ended_idx ON workflow_pull_requests (org_id, ended_at) WHERE ended_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS workflow_pull_requests_open_idx ON workflow_pull_requests (org_id) WHERE state = 'open';
CREATE INDEX IF NOT EXISTS workflow_pull_requests_check_idx ON workflow_pull_requests (next_check_at) WHERE state = 'open';

-- link: created = the run opened it, branch = the run worked on its branch, flow = a revision of such a run,
-- trigger = the run was started for the finished pull request (a review); a trigger alone does not count it.
-- origin_channel_id: the conversation the run came from, for the privacy of DMs and private channels (D11).
CREATE TABLE IF NOT EXISTS workflow_pull_request_runs (
  pull_request_id   uuid NOT NULL REFERENCES workflow_pull_requests (id) ON DELETE CASCADE,
  run_id            uuid NOT NULL REFERENCES workflow_runs (id) ON DELETE CASCADE,
  link              text NOT NULL CHECK (link IN ('created', 'branch', 'flow', 'trigger')),
  origin_channel_id uuid,
  PRIMARY KEY (pull_request_id, run_id)
);
CREATE INDEX IF NOT EXISTS workflow_pull_request_runs_run_idx ON workflow_pull_request_runs (run_id);

CREATE TABLE IF NOT EXISTS workflow_rework_rounds (
  id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id  uuid NOT NULL REFERENCES workflow_runs (id) ON DELETE CASCADE,
  step_id uuid REFERENCES workflow_steps (id) ON DELETE CASCADE,
  cause   text NOT NULL,
  at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workflow_rework_rounds_run_idx ON workflow_rework_rounds (run_id);

CREATE TABLE IF NOT EXISTS workflow_results_start (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  since    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO workflow_results_start DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE INDEX IF NOT EXISTS workflow_runs_ci_target_idx
  ON workflow_runs (org_id, lower(context -> 'ciTarget' ->> 'repo'), (context -> 'ciTarget' ->> 'pullNumber'))
  WHERE context ? 'ciTarget';
