-- PLQ-561 (D57): "Decide and report" for very long flows (packages/contracts/src/agent-decisions.ts).
--
-- agent_run_long_flow: the settings of a run started in decide-and-report mode (no row = the
-- default `ask` mode). agent_run_decisions: every choice an agent made on its own in that mode,
-- reported to people who may change it on a click.
--
-- Existing rows: none are touched; every existing run stays in `ask` mode. Idempotent (IF NOT
-- EXISTS everywhere). Cross-module references (workflow runs, channels, conversations, flows) are
-- plain uuids: those modules have higher migration numbers or own the rows.

CREATE TABLE IF NOT EXISTS agent_run_long_flow (
  run_id                uuid PRIMARY KEY REFERENCES agent_runs (id) ON DELETE CASCADE,
  org_id                uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  -- the flow the run belongs to: the run itself, or a workflow run (plain uuid)
  flow_id               uuid NOT NULL,
  mode                  text NOT NULL CHECK (mode IN ('decide_and_report')),
  -- {maxUnreviewedDecisions, maxRuns, maxWindowSharePercent, maxDurationHours} (flowBudgetSchema)
  budget                jsonb NOT NULL CHECK (jsonb_typeof(budget) = 'object'),
  tool_approval_policy  text NOT NULL DEFAULT 'wait' CHECK (tool_approval_policy IN ('wait', 'refuse_after_15m')),
  plan_first_at_start   boolean NOT NULL DEFAULT false,
  -- the payer or an admin who switched it on
  enabled_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_run_long_flow_flow_idx ON agent_run_long_flow (org_id, flow_id);

CREATE TABLE IF NOT EXISTS agent_run_decisions (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                    uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  run_id                    uuid NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
  agent_id                  uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  flow_id                   uuid NOT NULL,
  workflow_run_id           uuid,
  workflow_node_id          text CHECK (char_length(workflow_node_id) <= 200),
  -- for visibility (D11): the conversation of the run, when there is one
  channel_id                uuid,
  conversation_id           uuid,
  -- the person the decision is reported to (the run's acting user)
  principal_id              uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- who paid for the deciding run (D9), information only
  payer_id                  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  source                    text NOT NULL CHECK (source IN ('request_decision', 'ask_choices', 'workflow_node')),
  question                  text NOT NULL CHECK (char_length(question) BETWEEN 1 AND 500),
  options                   jsonb NOT NULL CHECK (jsonb_typeof(options) = 'array'),
  chosen_key                text NOT NULL CHECK (chosen_key IN ('A', 'B', 'C', 'D', 'E', 'F')),
  reason                    text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 2000),
  context                   text CHECK (char_length(context) <= 4000),
  impact                    text NOT NULL DEFAULT 'reversible' CHECK (impact IN ('reversible', 'irreversible')),
  -- {worktreeRef?, reviewId?, version?, stepAttempt?, turn?}
  checkpoint                jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(checkpoint) = 'object'),
  status                    text NOT NULL DEFAULT 'decided'
                              CHECK (status IN ('decided', 'confirmed', 'change_requested', 'applying', 'applied', 'failed', 'superseded')),
  -- "Change to…": the picked option, the note, who clicked (pays for the revision, D9), the click's key
  change_key                text CHECK (change_key IN ('A', 'B', 'C', 'D', 'E', 'F')),
  change_text               text CHECK (char_length(change_text) <= 2000),
  change_by                 uuid REFERENCES users (id) ON DELETE SET NULL,
  change_at                 timestamptz,
  change_request_id         text CHECK (char_length(change_request_id) <= 120),
  revision_run_id           uuid,
  revision_workflow_run_id  uuid,
  supersedes                uuid REFERENCES agent_run_decisions (id) ON DELETE SET NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_run_decisions_run_idx ON agent_run_decisions (run_id, created_at);
CREATE INDEX IF NOT EXISTS agent_run_decisions_flow_idx ON agent_run_decisions (org_id, flow_id, created_at);
CREATE INDEX IF NOT EXISTS agent_run_decisions_principal_idx ON agent_run_decisions (principal_id, created_at DESC) WHERE status = 'decided';
-- a click's idempotency key is used once per org
CREATE UNIQUE INDEX IF NOT EXISTS agent_run_decisions_change_request_idx ON agent_run_decisions (org_id, change_request_id) WHERE change_request_id IS NOT NULL;
