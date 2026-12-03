-- PLQ-561 part 8 (D57 answer c): "refuse after 15 minutes and continue" for tool approvals.
--
-- agent_tool_refusals: every tool approval that nobody answered in time in a run whose long-flow
-- settings say `refuse_after_15m` and that was therefore refused (never an approval, D5). It is
-- the record the person sees on the run page, with "Approve and finish": a next turn of the same
-- session, paid by the person who clicks (D9), where that one call is allowed once.
--
-- Existing rows: none are touched (a new table). Idempotent (IF NOT EXISTS everywhere).

CREATE TABLE IF NOT EXISTS agent_tool_refusals (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  run_id             uuid NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
  agent_id           uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  -- the refused approval (status 'rejected', decided_by NULL)
  approval_id        uuid NOT NULL UNIQUE REFERENCES agent_approvals (id) ON DELETE CASCADE,
  -- the person the run asked (the approval's acting user)
  principal_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- how long the approval waited before it was refused
  waited_ms          integer NOT NULL CHECK (waited_ms >= 0),
  refused_at         timestamptz NOT NULL DEFAULT now(),
  -- "Approve and finish": the first click wins (who clicked pays for the turn, D9)
  finish_by          uuid REFERENCES users (id) ON DELETE SET NULL,
  finish_at          timestamptz,
  finish_request_id  text CHECK (char_length(finish_request_id) <= 120),
  -- the follow-up run where the call is allowed once, and when that one use happened
  finish_run_id      uuid REFERENCES agent_runs (id) ON DELETE SET NULL,
  grant_used_at      timestamptz
);
CREATE INDEX IF NOT EXISTS agent_tool_refusals_run_idx ON agent_tool_refusals (run_id, refused_at);
CREATE INDEX IF NOT EXISTS agent_tool_refusals_finish_run_idx ON agent_tool_refusals (finish_run_id) WHERE finish_run_id IS NOT NULL;
