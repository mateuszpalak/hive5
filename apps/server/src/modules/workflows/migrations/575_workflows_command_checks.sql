CREATE TABLE workflow_command_checks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  run_id           uuid NOT NULL REFERENCES workflow_runs (id) ON DELETE CASCADE,
  version_id       uuid NOT NULL,
  version          integer NOT NULL,
  commit_sha       text NOT NULL,
  name             text NOT NULL,
  command          text NOT NULL,
  device_id        uuid NOT NULL,
  started_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  started_by_name  text NOT NULL,
  reason           text,
  detail           text,
  exit_code        bigint,
  output           text,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at      timestamptz,
  CHECK (finished_at IS NOT NULL OR (reason IS NULL AND exit_code IS NULL)),
  CHECK (finished_at IS NULL OR (reason IS NULL) = (exit_code IS NOT NULL))
);
CREATE INDEX workflow_command_checks_run ON workflow_command_checks (run_id, created_at);
CREATE UNIQUE INDEX workflow_command_checks_one_running ON workflow_command_checks (run_id, name) WHERE finished_at IS NULL;
