-- Two brakes that protect the payer's Claude limit (packages/contracts/src/limit-guard.ts).
--
-- 1. agent_run_pauses (F7): a run stopped at a step boundary when its payer's 5-hour or weekly
--    window reached 95 %. The run stays `blocked` (it keeps its provider session id) until a person
--    continues it now, hands it off, schedules it for the window reset (resume_at) or cancels it.
-- 2. agent_chain_settings / agent_chains / agent_chain_brakes (F12): how many agent-triggered runs
--    (or how much of the payer's 5-hour window) an agent <-> agent chain in a conversation may use
--    without a human message, per org with per-channel overrides; the chains (root human message +
--    payer) and the moments they waited for a person.

CREATE TABLE IF NOT EXISTS agent_run_pauses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id          uuid NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
  org_id          uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  agent_id        uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  payer_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  acting_user_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  window_id       text NOT NULL,
  window_label    text NOT NULL,
  used_percent    numeric(6, 2) NOT NULL,
  resets_at       timestamptz,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scheduled', 'continued', 'handed_off', 'cancelled', 'resumed')),
  resume_at       timestamptz,
  -- the „Zleć wykonanie…” request that took the work over (no FK: the team module owns it)
  handoff_id      uuid,
  decided_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_run_pauses_open_idx ON agent_run_pauses (run_id) WHERE status IN ('pending', 'scheduled');
CREATE INDEX IF NOT EXISTS agent_run_pauses_due_idx ON agent_run_pauses (resume_at) WHERE status = 'scheduled';
CREATE INDEX IF NOT EXISTS agent_run_pauses_org_idx ON agent_run_pauses (org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_chain_settings (
  org_id                 uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  -- NULL = the org default; else a channel override (no FK: the chat module owns channels)
  channel_id             uuid,
  max_runs               integer NOT NULL CHECK (max_runs BETWEEN 1 AND 100),
  max_five_hour_percent  integer NOT NULL CHECK (max_five_hour_percent BETWEEN 1 AND 100),
  updated_by             uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_chain_settings_org_idx ON agent_chain_settings (org_id) WHERE channel_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS agent_chain_settings_channel_idx ON agent_chain_settings (org_id, channel_id) WHERE channel_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS agent_chains (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  channel_id          uuid NOT NULL,
  -- the human message the chain started from (no FK: chat messages)
  chain_id            uuid NOT NULL,
  payer_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- agent-triggered runs the chain started (reserved atomically before each start, so parallel
  -- branches of one chain cannot overshoot the allowance)
  used_runs           integer NOT NULL DEFAULT 0,
  -- „Kontynuuj (+N)” raises the allowance above the configured limits
  extra_runs          integer NOT NULL DEFAULT 0,
  extra_percent       numeric(6, 2) NOT NULL DEFAULT 0,
  -- the payer's 5-hour window when the agents started calling each other
  start_used_percent  numeric(6, 2),
  start_resets_at     timestamptz,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'stopped')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chain_id, payer_id)
);

CREATE TABLE IF NOT EXISTS agent_chain_brakes (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_row_id        uuid NOT NULL REFERENCES agent_chains (id) ON DELETE CASCADE,
  org_id              uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  channel_id          uuid NOT NULL,
  trigger_message_id  uuid NOT NULL,
  pending_agent_ids   uuid[] NOT NULL DEFAULT '{}',
  reason              text NOT NULL CHECK (reason IN ('runs', 'percent')),
  run_count           integer NOT NULL,
  allowed_runs        integer NOT NULL,
  percent_used        numeric(6, 2),
  allowed_percent     numeric(6, 2) NOT NULL,
  grant_runs          integer NOT NULL,
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'continued', 'stopped')),
  decided_by          uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_chain_brakes_channel_idx ON agent_chain_brakes (channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_chain_brakes_open_idx ON agent_chain_brakes (chain_row_id) WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS agent_runs_chain_idx ON agent_runs ((context ->> 'chainId')) WHERE context ? 'chainId';
