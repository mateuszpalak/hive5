ALTER TABLE runner_repo_environments ADD COLUMN checks jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(checks) = 'array');
