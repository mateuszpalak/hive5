-- PLQ-433 „Najpierw plan” (plan-first, D35; packages/contracts/src/plan-first.ts).
--
-- A plan-first run works read-only until a person approves the plan the agent handed over. The
-- run waits in `blocked` (no session, provider session id kept) while its latest plan is pending.
--
-- Existing rows: agents get plan_first = false and runs plan_phase = NULL (not plan-first), so
-- nothing changes for them. Idempotent (IF NOT EXISTS everywhere).

ALTER TABLE agents ADD COLUMN IF NOT EXISTS plan_first boolean NOT NULL DEFAULT false;

-- NULL = not a plan-first run; 'planning' = read-only, the plan is not approved yet; 'approved'
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS plan_phase text CHECK (plan_phase IN ('planning', 'approved'));

CREATE TABLE IF NOT EXISTS agent_run_plans (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id          uuid NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
  org_id          uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  agent_id        uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  acting_user_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  version         integer NOT NULL CHECK (version >= 1),
  markdown        text NOT NULL,
  source          text NOT NULL CHECK (source IN ('exit_plan_mode', 'submit_plan')),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'revision_requested', 'rejected', 'cancelled')),
  -- „Popraw plan”: what to change; „Odrzuć”: the optional reason
  feedback        text,
  decided_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, version)
);
-- a run has at most one plan waiting for a decision
CREATE UNIQUE INDEX IF NOT EXISTS agent_run_plans_pending_idx ON agent_run_plans (run_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS agent_run_plans_org_idx ON agent_run_plans (org_id, created_at DESC);

-- the conversation's default for its agents (no FK: the chat module owns channels)
CREATE TABLE IF NOT EXISTS agent_plan_first_channels (
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  channel_id  uuid NOT NULL,
  plan_first  boolean NOT NULL,
  updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, channel_id)
);
