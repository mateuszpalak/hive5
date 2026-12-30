CREATE TABLE workflow_browser_checks (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  run_id         uuid NOT NULL REFERENCES workflow_runs (id) ON DELETE CASCADE,
  step_id        uuid NOT NULL REFERENCES workflow_steps (id) ON DELETE CASCADE,
  criterion_key  text NOT NULL,
  phase          text NOT NULL CHECK (phase IN ('before', 'after')),
  viewport       text NOT NULL CHECK (viewport IN ('desktop', 'phone')),
  reason         text,
  detail         text,
  browser        text,
  commit_sha     text,
  uncommitted    boolean,
  page           jsonb CHECK (page IS NULL OR jsonb_typeof(page) = 'object'),
  screenshots    jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(screenshots) = 'array'),
  agent_run_id   uuid NOT NULL,
  author_name    text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((reason IS NULL) = (page IS NOT NULL)),
  UNIQUE (step_id, criterion_key, phase, viewport)
);
CREATE INDEX workflow_browser_checks_run ON workflow_browser_checks (run_id, created_at);

ALTER TABLE workflow_evidence_files ADD COLUMN agent_run_id uuid;
ALTER TABLE workflow_evidence_files ADD CONSTRAINT workflow_evidence_files_one_author CHECK (agent_run_id IS NULL OR uploaded_by IS NULL);
