-- PLQ-574 (D60, b2): "Where to run" of a workflow for event / schedule / webhook starts.
-- NULL = any online device of the author (the default), 'device:<id>' = one device of the author.
-- Existing workflows without a pinned device stay NULL: their automatic starts move from the server to the author's
-- devices (D60), which is the decision itself, not a data change. Changing the author keeps it.
ALTER TABLE workflows
  ADD COLUMN run_where text CHECK (run_where IS NULL OR run_where ~ '^(my-device|device:[A-Za-z0-9_-]{1,80})$');

-- Steps parked without a runner (meta.runnerHold) are found by the resume and timeout sweeps.
CREATE INDEX workflow_steps_runner_hold_idx ON workflow_steps (run_id) WHERE status = 'blocked' AND meta ? 'runnerHold';

-- Data: a workflow whose agent step was pinned to a device (config.runner `device:<id>`) keeps
-- that device for its automatic starts. Idempotent: only rows without a setting; a device that
-- is not the author's is refused at run time (c1), never moved.
UPDATE workflows w SET run_where = pinned.runner
FROM (
  SELECT id, (
    SELECT n->'config'->>'runner' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(graph->'nodes') = 'array' THEN graph->'nodes' ELSE '[]'::jsonb END) n
    WHERE n->>'kind' = 'agent' AND n->'config'->>'runner' ~ '^device:[A-Za-z0-9_-]{1,80}$'
    LIMIT 1
  ) AS runner
  FROM workflows
) pinned
WHERE w.id = pinned.id AND pinned.runner IS NOT NULL AND w.run_where IS NULL;
