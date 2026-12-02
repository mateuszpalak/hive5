-- PLQ-562: "Network access" per agent (packages/contracts/src/agent-network.ts).
--
-- agents.network_access: 'none' | 'allowlist' | 'allowlist_plus' | 'full'. Every existing agent
--   gets 'allowlist' (the org / project allowlist, exactly what its runs got before), so nothing
--   changes for them. network_extra_domains: the agent's own domains (only with 'allowlist_plus').
-- agent_egress_settings.agent_extra_domains / agent_full_access: whether org admins let agents
--   widen their network; off for every existing org (no widening without an admin's decision).
-- agent_runs.network: what a run got (AgentRunNetwork as JSON); NULL for every existing run.
-- Idempotent (IF NOT EXISTS); no data is rewritten.

ALTER TABLE agents ADD COLUMN IF NOT EXISTS network_access text NOT NULL DEFAULT 'allowlist'
  CHECK (network_access IN ('none', 'allowlist', 'allowlist_plus', 'full'));
ALTER TABLE agents ADD COLUMN IF NOT EXISTS network_extra_domains text[] NOT NULL DEFAULT '{}'
  CHECK (cardinality(network_extra_domains) <= 50);

ALTER TABLE agent_egress_settings ADD COLUMN IF NOT EXISTS agent_extra_domains boolean NOT NULL DEFAULT false;
ALTER TABLE agent_egress_settings ADD COLUMN IF NOT EXISTS agent_full_access boolean NOT NULL DEFAULT false;

ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS network jsonb;
