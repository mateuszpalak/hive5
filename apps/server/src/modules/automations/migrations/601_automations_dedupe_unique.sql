-- Race-free de-duplication: at most one running/succeeded run per (automation, dedupe key).
-- Older duplicates (from the previous insert-then-check logic) lose their key first.
UPDATE automation_runs r SET dedupe_key = NULL
WHERE r.dedupe_key IS NOT NULL
  AND r.status IN ('running', 'succeeded')
  AND EXISTS (
    SELECT 1 FROM automation_runs o
    WHERE o.automation_id = r.automation_id AND o.dedupe_key = r.dedupe_key
      AND o.status IN ('running', 'succeeded')
      AND (o.started_at, o.id) < (r.started_at, r.id)
  );

CREATE UNIQUE INDEX automation_runs_dedupe_active_uq
  ON automation_runs (automation_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('running', 'succeeded');
