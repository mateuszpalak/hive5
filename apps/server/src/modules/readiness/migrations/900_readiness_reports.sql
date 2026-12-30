CREATE TABLE readiness_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  repo_id uuid NOT NULL REFERENCES project_repos(id) ON DELETE CASCADE,
  branch text,
  commit_sha text,
  items jsonb NOT NULL,
  checked_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX readiness_reports_latest ON readiness_reports (repo_id, created_at DESC);
