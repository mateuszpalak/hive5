-- PLQ-457 (D36 step 7/10): a Sentry project per repository. A Sentry webhook names its Sentry
-- project; the server maps it to the repository with that `sentry_project` (and so to its
-- project), the same way a GitHub webhook is mapped through `github_repo`.
--
-- `projects.settings.sentryProject` stays readable as the project-level fallback (Sentry projects
-- that belong to the product, not to one repository, and projects without repositories).

ALTER TABLE project_repos ADD COLUMN IF NOT EXISTS sentry_project text
  CHECK (sentry_project IS NULL OR sentry_project ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$');
CREATE INDEX IF NOT EXISTS project_repos_sentry_idx ON project_repos (org_id, lower(sentry_project)) WHERE sentry_project IS NOT NULL;

-- Data: a project's `settings.sentryProject` moves to its primary repository when the value is a
-- valid Sentry slug and the primary repository has none yet. Projects without a repository keep
-- only the settings key. The settings key is not removed. Idempotent: a second run finds the
-- column filled and changes nothing.
UPDATE project_repos r
SET sentry_project = btrim(p.settings ->> 'sentryProject')
FROM projects p
WHERE p.id = r.project_id
  AND r.is_primary
  AND r.sentry_project IS NULL
  AND btrim(coalesce(p.settings ->> 'sentryProject', '')) ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$';
