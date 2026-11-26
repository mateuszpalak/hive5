-- v3 PLAN §15.1 p.3 — agent safeguards.
-- owner_id: the person responsible for the agent (defaults to its author); approvals by the agent
--           count as theirs, owner commands (!stop / !reset / !off) are theirs (or an admin's).
-- invocation_policy: „kto może mnie wołać” ({mode, allowlist}); NULL = default (channel_members).
-- disabled_at / disabled_by: `!off` — the agent does not start runs until it is switched on.
-- guards: guard hooks settings (PLAN p.4); NULL = defaults.
-- session_reset_at: `!reset` — conversations started before it are not resumed.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS owner_id uuid REFERENCES users (id) ON DELETE SET NULL;
UPDATE agents SET owner_id = author_id WHERE owner_id IS NULL AND author_id IS NOT NULL;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS invocation_policy jsonb;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS disabled_at timestamptz;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS disabled_by uuid REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS guards jsonb;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS session_reset_at timestamptz;

-- v3 PLAN §15.1 p.3b — why a run started ({kind, actorId?, sourceId?, onBehalfOfOwner}).
-- NULL for runs recorded before v3 (they keep their v2 behaviour).
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS provenance jsonb;
CREATE INDEX IF NOT EXISTS agent_runs_trigger_idx ON agent_runs ((provenance ->> 'kind'), started_at DESC) WHERE provenance IS NOT NULL;
