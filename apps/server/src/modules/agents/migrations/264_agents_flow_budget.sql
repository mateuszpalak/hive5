-- PLQ-561 PR 7 (D57): the flow budget of "Decide and report" flows (packages/contracts/src/agent-decisions.ts).
--
-- agent_flow_budgets: one row per flow (a decide-and-report run, or a workflow run whose agent
-- steps share a flow id): the limits in force (raised by "Continue (+N)"), when the flow started,
-- the per-provider tally of the payer's 5-hour window (D40, summed over the windows it spans),
-- and the stop it waits on. agent_run_pauses gets the `flow_budget` reason and the stop's snapshot;
-- agent_run_long_flow gets "Resume after reset" chosen up front (proposal 3.7 C).
--
-- Existing rows: none are changed. Existing pauses keep their reason ('limit' / 'restart'); existing
-- long-flow runs get resume_after_reset = false (the default, as before). Flows that ran before this
-- migration get their budget row on their next check (started at their first run). Idempotent.
-- The workflow run id is a plain uuid (workflows have a higher migration range).

CREATE TABLE IF NOT EXISTS agent_flow_budgets (
  flow_id          uuid PRIMARY KEY,
  org_id           uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  -- whose limit pays (D9); decides the stop together with the admins
  payer_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- {maxUnreviewedDecisions, maxRuns, maxWindowSharePercent, maxDurationHours} in force
  budget           jsonb NOT NULL CHECK (jsonb_typeof(budget) = 'object'),
  started_at       timestamptz NOT NULL DEFAULT now(),
  -- per provider: {done, base: {usedPercent, resetsAt}, last: {usedPercent, resetsAt}} (WindowTally)
  windows          jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(windows) = 'object'),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'parked', 'ended')),
  -- the last stop: {hits: [{limit, provider, used, allowed}], grant, at}
  stop             jsonb CHECK (stop IS NULL OR jsonb_typeof(stop) = 'object'),
  -- where the flow waits: a chat / task run (its `flow_budget` pause) or a workflow run
  parked_run_id    uuid REFERENCES agent_runs (id) ON DELETE SET NULL,
  workflow_run_id  uuid,
  decided_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_flow_budgets_parked_idx ON agent_flow_budgets (org_id, payer_id) WHERE status = 'parked';

ALTER TABLE agent_run_pauses DROP CONSTRAINT IF EXISTS agent_run_pauses_reason_check;
ALTER TABLE agent_run_pauses ADD CONSTRAINT agent_run_pauses_reason_check CHECK (reason IN ('limit', 'restart', 'flow_budget'));
ALTER TABLE agent_run_pauses ADD COLUMN IF NOT EXISTS flow_id uuid;
ALTER TABLE agent_run_pauses ADD COLUMN IF NOT EXISTS flow_stop jsonb CHECK (flow_stop IS NULL OR jsonb_typeof(flow_stop) = 'object');

ALTER TABLE agent_run_long_flow ADD COLUMN IF NOT EXISTS resume_after_reset boolean NOT NULL DEFAULT false;
