-- PLQ-451 (D36): a project has 0..N repositories. Core table, because agents, knowledge,
-- automations and tasks read it (foreign keys only point to lower-numbered modules).
--
-- A project with repositories has exactly one primary repository („główne”). Its fields are
-- mirrored into the legacy `projects.settings` keys (githubRepo / repoPath / repoUrl /
-- defaultBranch) by the server, so code that still reads one repository per project keeps working
-- until it moves to `project_repos`.

CREATE TABLE project_repos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  project_id     uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  slug           text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  role           text NOT NULL DEFAULT 'other' CHECK (role IN ('service', 'frontend', 'library', 'infra', 'docs', 'other')),
  description    text NOT NULL DEFAULT '',
  source_kind    text NOT NULL CHECK (source_kind IN ('github', 'url', 'path')),
  source         text NOT NULL CHECK (source <> ''),
  -- owner/name on GitHub (webhooks, pull requests, CI checks); always set for github sources
  github_repo    text CHECK (github_repo IS NULL OR github_repo ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'),
  default_branch text,
  is_primary     boolean NOT NULL DEFAULT false,
  position       integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, slug),
  CONSTRAINT project_repos_github_source CHECK (source_kind <> 'github' OR github_repo = source)
);
CREATE TRIGGER project_repos_touch BEFORE UPDATE ON project_repos FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();
CREATE UNIQUE INDEX project_repos_one_primary ON project_repos (project_id) WHERE is_primary;
CREATE INDEX project_repos_project_idx ON project_repos (project_id, position);
CREATE INDEX project_repos_github_idx ON project_repos (org_id, lower(github_repo)) WHERE github_repo IS NOT NULL;

-- Data: every project with a repository in its settings gets one primary row, 1:1, with the same
-- precedence the agents' workspace uses (repoPath → repoUrl → githubRepo). Projects without a
-- repository get none. Idempotent: projects that already have a row are skipped. The settings
-- keys stay as they are. (Repositories mapped only in Integracje → GitHub are moved by
-- migration 608_automations_github_repos.)
WITH legacy AS (
  SELECT p.id, p.org_id, p.slug,
         nullif(btrim(p.settings ->> 'repoPath'), '') AS repo_path,
         nullif(btrim(p.settings ->> 'repoUrl'), '') AS repo_url,
         nullif(btrim(p.settings ->> 'githubRepo'), '') AS github_repo,
         nullif(btrim(p.settings ->> 'defaultBranch'), '') AS default_branch
  FROM projects p
  WHERE NOT EXISTS (SELECT 1 FROM project_repos r WHERE r.project_id = p.id)
),
picked AS (
  SELECT l.*,
         CASE
           WHEN l.repo_path LIKE '/%' THEN 'path'
           WHEN l.repo_url ~ '^(https://|git@|ssh://|file://)\S+$' THEN 'url'
           WHEN l.github_repo ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' THEN 'github'
         END AS kind
  FROM legacy l
),
sourced AS (
  SELECT p.*,
         CASE p.kind WHEN 'path' THEN p.repo_path WHEN 'url' THEN p.repo_url ELSE p.github_repo END AS source,
         CASE
           WHEN p.github_repo ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' THEN p.github_repo
           WHEN p.kind = 'url' THEN regexp_replace(substring(p.repo_url FROM '^(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)/?$'), '\.git$', '')
         END AS gh
  FROM picked p
  WHERE p.kind IS NOT NULL
)
INSERT INTO project_repos (org_id, project_id, slug, name, role, source_kind, source, github_repo, default_branch, is_primary, position)
SELECT s.org_id, s.id, s.slug,
       left(coalesce(nullif(regexp_replace(substring(s.source FROM '([^/:]+)/?$'), '\.git$', ''), ''), s.slug), 120),
       'other', s.kind, s.source,
       CASE WHEN s.kind = 'github' THEN s.source ELSE s.gh END,
       s.default_branch, true, 0
FROM sourced s;
