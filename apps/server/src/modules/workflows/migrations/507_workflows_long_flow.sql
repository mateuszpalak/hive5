-- PLQ-561 (D57) part 5: "Decide and report" per workflow.
-- workflows.long_flow: the workflow's default (DecideAndReportSettings: budget, toolApprovalPolicy,
-- planFirstAtStart); NULL = `ask` (the default). Set only by the author or an admin in an app
-- session; long_flow_set_by tells event / schedule / webhook starts whether the author set it (D9).
-- workflow_runs.long_flow: the mode a run uses, fixed at its start (WorkflowRunLongFlow:
-- settings, enabledBy, via, source); NULL = `ask`. Existing rows stay NULL (no behaviour change).
ALTER TABLE workflows
  ADD COLUMN long_flow jsonb,
  ADD COLUMN long_flow_set_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN long_flow_set_at timestamptz;

ALTER TABLE workflow_runs ADD COLUMN long_flow jsonb;
