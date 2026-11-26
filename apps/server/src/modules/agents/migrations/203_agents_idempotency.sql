-- v2: runAgent idempotency (workflow step attempts, automation deliveries): a second runAgent with
-- the same key for the same agent returns the existing run instead of starting another one.
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS idempotency_key text;
CREATE UNIQUE INDEX IF NOT EXISTS agent_runs_idempotency_key_idx ON agent_runs (agent_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
