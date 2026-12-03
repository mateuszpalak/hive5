-- PLQ-574 (D60, b2 with b1, a1): automatic starts run on the owner's device.
-- automations.run_where: NULL = any online device of the owner (the default), 'device:<id>' = one
-- device of the owner. Changing the owner keeps it (it is not moved to the new owner's device).
ALTER TABLE automations
  ADD COLUMN run_where text CHECK (run_where IS NULL OR run_where ~ '^(my-device|device:[A-Za-z0-9_-]{1,80})$');

-- automation_runs: `waiting` (up to 24 h for an online device of the owner) and `blocked` (no
-- device, no sandbox, no network restriction, or the wait ran out); runner_hold says which
-- (RunnerHold). Existing rows keep their status.
ALTER TABLE automation_runs DROP CONSTRAINT IF EXISTS automation_runs_status_check;
ALTER TABLE automation_runs ADD CONSTRAINT automation_runs_status_check
  CHECK (status IN ('running', 'succeeded', 'failed', 'no_changes', 'waiting', 'blocked'));
ALTER TABLE automation_runs ADD COLUMN runner_hold jsonb;
CREATE INDEX automation_runs_waiting_idx ON automation_runs (automation_id) WHERE status = 'waiting';

-- a delivery that waits for a device counts as taken: a retry of the same webhook is a duplicate
DROP INDEX IF EXISTS automation_runs_dedupe_active_uq;
CREATE UNIQUE INDEX automation_runs_dedupe_active_uq
  ON automation_runs (automation_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('running', 'succeeded', 'waiting');

-- Data: an automation whose agent action was pinned to a device (`runner: device:<id>`) keeps
-- that device for its automatic starts (they used to be forced onto the server). Idempotent: only
-- rows without a setting; a device that is not the owner's is refused at run time (c1), never moved.
UPDATE automations a SET run_where = pinned.runner
FROM (
  SELECT id, (
    SELECT act->>'runner' FROM jsonb_array_elements(actions) act
    WHERE act->>'kind' = 'run_agent' AND act->>'runner' ~ '^device:[A-Za-z0-9_-]{1,80}$'
    LIMIT 1
  ) AS runner
  FROM automations
) pinned
WHERE a.id = pinned.id AND pinned.runner IS NOT NULL AND a.run_where IS NULL;
