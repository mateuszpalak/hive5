CREATE TABLE runner_repo_environments (
  repo_id uuid PRIMARY KEY REFERENCES project_repos(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  setup text,
  start text NOT NULL,
  port integer NOT NULL CHECK (port BETWEEN 1024 AND 65535),
  health_path text NOT NULL,
  variables text[] NOT NULL DEFAULT '{}',
  fingerprint text NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE runner_environment_consents (
  repo_id uuid NOT NULL REFERENCES runner_repo_environments(repo_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repo_id, user_id)
);

CREATE TABLE runner_run_environments (
  run_id uuid PRIMARY KEY REFERENCES agent_runs(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES runner_devices(id) ON DELETE CASCADE,
  repo_id uuid NOT NULL,
  project_id uuid NOT NULL,
  report jsonb NOT NULL,
  seq bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
