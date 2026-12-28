-- PLQ-909 (D188): each time a person asks Hive5 to merge a pull request: who, which head commit, what GitHub answered.
-- A row is written before GitHub is asked, so a lost answer can be matched later. No existing rows change.

CREATE TABLE workflow_merges (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  run_id           uuid NOT NULL REFERENCES workflow_runs (id) ON DELETE CASCADE,
  pull_request_id  uuid NOT NULL REFERENCES workflow_pull_requests (id) ON DELETE CASCADE,
  requested_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  requested_name   text NOT NULL,
  head_sha         text NOT NULL,
  method           text NOT NULL CHECK (method IN ('squash', 'merge', 'rebase')),
  state            text NOT NULL DEFAULT 'asked' CHECK (state IN ('asked', 'merged', 'refused')),
  merge_commit     text,
  github_account   text,
  refusal          text,
  requested_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at      timestamptz,
  CHECK ((state = 'asked') = (finished_at IS NULL))
);
CREATE INDEX workflow_merges_pull_request ON workflow_merges (pull_request_id, requested_at);
CREATE INDEX workflow_merges_run ON workflow_merges (run_id);
CREATE UNIQUE INDEX workflow_merges_once ON workflow_merges (pull_request_id) WHERE state = 'merged';
