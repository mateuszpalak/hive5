-- v3 PLAN §15.1 p.8 — token use and cost of every agent turn (a run has ≥ 1 turns: steered
-- messages, guard continuations and recovered turns add more). One row per provider `result`.
CREATE TABLE IF NOT EXISTS agent_turn_usage (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id             uuid NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
  agent_id           uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  org_id             uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  -- whose account paid: the executor of a handed-off run, otherwise the acting user
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  turn               integer NOT NULL CHECK (turn >= 1),
  provider           text NOT NULL,
  model              text,
  input_tokens       bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens      bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_read_tokens  bigint NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  -- USD reported by the provider; NULL = unknown (the sums are then a lower bound)
  cost_usd           numeric(14, 6) CHECK (cost_usd IS NULL OR cost_usd >= 0),
  duration_ms        integer,
  -- provenance kind of the run (aggregations by cause)
  trigger            text,
  -- workflow run of the step (no FK: the workflows module owns that table)
  workflow_run_id    uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, turn)
);
CREATE INDEX IF NOT EXISTS agent_turn_usage_agent_idx ON agent_turn_usage (agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_turn_usage_org_idx ON agent_turn_usage (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_turn_usage_user_idx ON agent_turn_usage (user_id, created_at DESC);
