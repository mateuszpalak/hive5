-- PLQ-561 part 6 (D57): a revision run of a workflow run, started from a decision point whose
-- agent decision a person changed ("Change to…").
--
-- revision_of: the run this one revises (the original stays as the record).
-- from_node:   the decision point the revision starts from.
-- flow_id:     the "Decide and report" flow the run belongs to (the first run of the chain), so a
--              revision keeps counting against the same flow budget; NULL = the run itself.
-- revision:    the change that started it ({ key, previousKey, decisionId, requestedBy, comment }).
--
-- Existing rows: none are changed (all columns stay NULL: no run is a revision). Idempotent.

ALTER TABLE workflow_runs
  ADD COLUMN IF NOT EXISTS revision_of uuid REFERENCES workflow_runs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS from_node text CHECK (char_length(from_node) <= 200),
  ADD COLUMN IF NOT EXISTS flow_id uuid,
  ADD COLUMN IF NOT EXISTS revision jsonb CHECK (revision IS NULL OR jsonb_typeof(revision) = 'object');

CREATE INDEX IF NOT EXISTS workflow_runs_revision_of_idx ON workflow_runs (revision_of) WHERE revision_of IS NOT NULL;
CREATE INDEX IF NOT EXISTS workflow_runs_flow_idx ON workflow_runs (flow_id) WHERE flow_id IS NOT NULL;
