-- PLQ-453 (D36): a task may name the repository an agent works in, and a board may name its
-- default repositories. Repository routing for a run: the run's repository (context.repoId) →
-- the task's repository → the board's default repository (when it has exactly one) → the
-- project's only repository; otherwise a person chooses.
--
-- Existing rows: every task gets repo_id NULL and every board an empty default list, so nothing
-- changes until a person sets them. Idempotent.

-- core table (lower-numbered module): a real foreign key; deleting the repository clears the field
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS repo_id uuid REFERENCES project_repos (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS tasks_repo_idx ON tasks (repo_id) WHERE repo_id IS NOT NULL;

-- ids of project_repos rows of the same project (checked by the server); ids of deleted
-- repositories are ignored on read
ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS default_repo_ids uuid[] NOT NULL DEFAULT '{}';
