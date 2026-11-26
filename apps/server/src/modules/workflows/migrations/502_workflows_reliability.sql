-- Reliability (v2): idempotency keys of step side effects, `needs_review` steps after an
-- uncertain crash recovery, idempotent run starts.

ALTER TABLE workflow_steps DROP CONSTRAINT IF EXISTS workflow_steps_status_check;
ALTER TABLE workflow_steps ADD CONSTRAINT workflow_steps_status_check
  CHECK (status IN ('pending', 'running', 'blocked', 'needs_review', 'succeeded', 'failed', 'skipped'));

-- `<runId>:<nodeId>:<attempt>` of the attempt that first performed the side effect; an attempt
-- re-running an interrupted action inherits the key, so integrations can recognise it
ALTER TABLE workflow_steps ADD COLUMN idempotency_key text;
-- { reason, requestedAt, decision?, decidedBy?, comment?, decidedAt? }
ALTER TABLE workflow_steps ADD COLUMN review jsonb;
CREATE INDEX workflow_steps_needs_review ON workflow_steps (run_id) WHERE status = 'needs_review';

ALTER TABLE workflow_runs ADD COLUMN idempotency_key text;
CREATE UNIQUE INDEX workflow_runs_idempotency ON workflow_runs (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
