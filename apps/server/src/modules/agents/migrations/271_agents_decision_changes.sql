-- PLQ-561 PR 4 (D57): "Change to…" on an agent decision.
--
-- change_delivery: how the change reached the agent (steer into the running turn, queued for the
-- end of the run, the next turn of the same session, or a new run with context), so a repeated
-- click with the same request id returns the same answer. change_error: why the revision failed
-- (shown as data).
--
-- Existing rows: none are changed (both columns stay NULL). Idempotent (IF NOT EXISTS).

ALTER TABLE agent_run_decisions
  ADD COLUMN IF NOT EXISTS change_delivery text CHECK (change_delivery IN ('steer', 'queued', 'turn', 'new_run')),
  ADD COLUMN IF NOT EXISTS change_error text CHECK (char_length(change_error) <= 500);

-- queued changes are delivered when their run ends (and swept at startup)
CREATE INDEX IF NOT EXISTS agent_run_decisions_queued_idx ON agent_run_decisions (run_id) WHERE status = 'change_requested';
CREATE INDEX IF NOT EXISTS agent_run_decisions_revision_idx ON agent_run_decisions (revision_run_id) WHERE revision_run_id IS NOT NULL;
