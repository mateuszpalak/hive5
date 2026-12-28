ALTER TABLE runner_run_environments
  ADD COLUMN fingerprint text,
  ADD COLUMN outcome text CHECK (outcome IN ('ready', 'failed')),
  ADD COLUMN outcome_step text,
  ADD COLUMN outcome_at timestamptz;

CREATE INDEX runner_run_environments_outcomes ON runner_run_environments (repo_id, fingerprint, outcome_at DESC) WHERE outcome IS NOT NULL;
