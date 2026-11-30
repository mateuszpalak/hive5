-- PLQ-451 (D36): Integracje → GitHub maps repositories, not projects. The old explicit
-- „Repozytoria projektów” mapping (`automation_integrations.settings -> 'repos'`,
-- [{ projectId, repo }]) moves into core `project_repos` (020_core_project_repos), which the
-- integration now derives its mapping from. Per entry, in order:
--   1. the project already has a repository with that GitHub name → nothing to do;
--   2. the project's primary repository is a local path / URL without a GitHub name → it gets it;
--   3. the project has no repository → a primary GitHub repository is created (slug = project slug);
--   4. otherwise → an extra (not primary) GitHub repository is added, so no mapping is lost.
-- A primary repository created here is mirrored into an empty `projects.settings.githubRepo`
-- (what the agents still read). Entries for unknown projects or with an invalid name are dropped.
-- Finally the `repos` key is removed from the integration settings. Idempotent: a second run finds
-- no `repos` key.
DO $$
DECLARE
  e record;
  base_slug text;
  new_slug text;
BEGIN
  FOR e IN
    SELECT ai.org_id, p.id AS project_id, p.slug AS project_slug, btrim(m.value ->> 'repo') AS repo, m.ordinality AS ord
    FROM automation_integrations ai
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(ai.settings -> 'repos') = 'array' THEN ai.settings -> 'repos' ELSE '[]'::jsonb END) WITH ORDINALITY AS m(value, ordinality)
    JOIN projects p ON p.org_id = ai.org_id AND p.id::text = (m.value ->> 'projectId')
    WHERE ai.slug = 'github' AND btrim(m.value ->> 'repo') ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'
    ORDER BY ai.org_id, m.ordinality
  LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM project_repos r WHERE r.project_id = e.project_id AND lower(r.github_repo) = lower(e.repo));

    UPDATE project_repos SET github_repo = e.repo
    WHERE project_id = e.project_id AND is_primary AND github_repo IS NULL AND source_kind <> 'github';
    CONTINUE WHEN FOUND;

    IF NOT EXISTS (SELECT 1 FROM project_repos r WHERE r.project_id = e.project_id) THEN
      INSERT INTO project_repos (org_id, project_id, slug, name, role, source_kind, source, github_repo, is_primary, position)
      VALUES (e.org_id, e.project_id, e.project_slug, left(split_part(e.repo, '/', 2), 120), 'other', 'github', e.repo, e.repo, true, 0);
      UPDATE projects SET settings = settings || jsonb_build_object('githubRepo', e.repo)
      WHERE id = e.project_id AND coalesce(btrim(settings ->> 'githubRepo'), '') = '';
      CONTINUE;
    END IF;

    base_slug := left(coalesce(nullif(btrim(regexp_replace(lower(split_part(e.repo, '/', 2)), '[^a-z0-9]+', '-', 'g'), '-'), ''), 'repo'), 50);
    new_slug := base_slug;
    IF EXISTS (SELECT 1 FROM project_repos r WHERE r.project_id = e.project_id AND r.slug = new_slug) THEN
      new_slug := base_slug || '-' || substr(md5(lower(e.repo)), 1, 6);
    END IF;
    INSERT INTO project_repos (org_id, project_id, slug, name, role, source_kind, source, github_repo, is_primary, position)
    VALUES (e.org_id, e.project_id, new_slug, left(split_part(e.repo, '/', 2), 120), 'other', 'github', e.repo, e.repo, false,
            (SELECT coalesce(max(position), 0) + 1 FROM project_repos r WHERE r.project_id = e.project_id))
    ON CONFLICT (project_id, slug) DO NOTHING;
  END LOOP;

  UPDATE automation_integrations SET settings = settings - 'repos' WHERE slug = 'github' AND settings ? 'repos';
END
$$;
