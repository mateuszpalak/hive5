-- De-duplication key of a task created by an automation / workflow step (e.g. "sentry:<issue>"):
-- while a task with the key is open it is reused instead of creating a duplicate.
ALTER TABLE tasks ADD COLUMN dedupe_key text CHECK (dedupe_key IS NULL OR length(dedupe_key) BETWEEN 1 AND 500);
CREATE INDEX tasks_dedupe_idx ON tasks (org_id, dedupe_key, created_at DESC) WHERE dedupe_key IS NOT NULL;
