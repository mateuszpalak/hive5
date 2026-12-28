-- PLQ-910 (D185): proof for the acceptance criteria of a run. Rows are append-only statements by an agent or a person,
-- each tied to the result version it was made on. No existing rows change: earlier runs have no evidence.

CREATE TABLE workflow_evidence (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  run_id          uuid NOT NULL REFERENCES workflow_runs (id) ON DELETE CASCADE,
  step_id         uuid REFERENCES workflow_steps (id) ON DELETE CASCADE,
  criterion_id    text NOT NULL,
  criterion_key   text,
  criterion_text  text,
  source          text NOT NULL CHECK (source IN ('agent', 'person')),
  status          text NOT NULL CHECK (status IN ('proven', 'failed', 'not_checked')),
  note            text,
  proofs          jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(proofs) = 'array'),
  version_id      uuid,
  version         integer,
  agent_run_id    uuid,
  author_name     text,
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (source <> 'agent' OR (step_id IS NOT NULL AND created_by IS NULL)),
  CHECK (source <> 'person' OR step_id IS NULL)
);
CREATE INDEX workflow_evidence_run ON workflow_evidence (run_id, created_at);
CREATE INDEX workflow_evidence_step ON workflow_evidence (step_id);

CREATE TABLE workflow_evidence_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  run_id       uuid NOT NULL REFERENCES workflow_runs (id) ON DELETE CASCADE,
  sha256       text NOT NULL,
  name         text NOT NULL,
  mime_type    text NOT NULL,
  size         bigint NOT NULL CHECK (size > 0),
  uploaded_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workflow_evidence_files_run ON workflow_evidence_files (run_id);
