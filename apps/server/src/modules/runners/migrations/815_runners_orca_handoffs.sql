-- PLQ-546 (D54): tasks a person handed over to Orca ("Open in Orca"). One row per handoff; the
-- server polls the device while it is `open` and turns the agent's result into exactly one task
-- comment (`comment_id`), then `returned`. The prompt is not stored (it is in Orca and the task).
-- New table only: no existing rows change.
CREATE TABLE IF NOT EXISTS runner_orca_handoffs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  task_id       uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  device_id     uuid NOT NULL REFERENCES runner_devices (id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  agent         text NOT NULL,
  repo_name     text NOT NULL DEFAULT '',
  worktree_id   text NOT NULL,
  worktree_path text NOT NULL,
  worktree_name text,
  branch        text,
  pane_key      text,
  linear_issue  text,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'returned', 'dismissed', 'expired')),
  agent_state   text,
  comment_id    uuid,
  checked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  returned_at   timestamptz
);

CREATE INDEX IF NOT EXISTS runner_orca_handoffs_task_idx ON runner_orca_handoffs (task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS runner_orca_handoffs_open_idx ON runner_orca_handoffs (device_id) WHERE status = 'open';
