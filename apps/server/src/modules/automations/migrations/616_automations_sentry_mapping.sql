-- PLQ-599 (PLQ-596 c1): the Sentry project of a Hive5 project is set only in Projects (the
-- repository's Sentry project, then the project's own Sentry project). The older explicit mapping
-- of Settings → Integrations → Sentry (`automation_integrations.settings -> 'projects'`,
-- [{ projectId, sentryProject }]) moves there when that changes nothing about where an event goes.
-- Per entry, in order:
--   1. the project is unknown or archived, or another entry names the same Sentry project for a
--      different project → the entry stays (read-only in the UI, still used first);
--   2. repositories name that Sentry project and all of them belong to the entry's project →
--      the entry is redundant and is dropped (the repository already sends events there);
--   3. no repository names it and no other live project has it as its project-level Sentry project:
--      the project already has it → dropped; the project has none → it gets it, dropped;
--   4. anything else (another project's repository or setting names it, or the project already has
--      a different one) → the entry stays.
-- Idempotent: a second run finds only the entries that stayed, and they stay again.
DO $$
DECLARE
  e record;
  kept jsonb;
  current_value text;
BEGIN
  FOR e IN
    SELECT ai.org_id, ai.settings -> 'projects' AS entries
    FROM automation_integrations ai
    WHERE ai.slug = 'sentry' AND jsonb_typeof(ai.settings -> 'projects') = 'array'
  LOOP
    kept := '[]'::jsonb;
    DECLARE
      m record;
    BEGIN
      FOR m IN
        SELECT x.value AS entry, x.value ->> 'projectId' AS project_id, btrim(coalesce(x.value ->> 'sentryProject', '')) AS sentry, x.ordinality AS ord
        FROM jsonb_array_elements(e.entries) WITH ORDINALITY AS x(value, ordinality)
        ORDER BY x.ordinality
      LOOP
        -- 1. unknown / archived project, an invalid slug, or an ambiguous Sentry project: keep
        IF m.sentry !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$'
          OR NOT EXISTS (SELECT 1 FROM projects p WHERE p.org_id = e.org_id AND p.id::text = m.project_id AND p.archived_at IS NULL)
          OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(e.entries) AS o(value)
            WHERE lower(btrim(coalesce(o.value ->> 'sentryProject', ''))) = lower(m.sentry) AND (o.value ->> 'projectId') IS DISTINCT FROM m.project_id)
        THEN
          kept := kept || jsonb_build_array(m.entry);
          CONTINUE;
        END IF;

        -- 2. repositories name it: redundant only when every one of them is in the entry's project
        IF EXISTS (
          SELECT 1 FROM project_repos r JOIN projects p ON p.id = r.project_id
          WHERE r.org_id = e.org_id AND p.archived_at IS NULL AND lower(r.sentry_project) = lower(m.sentry))
        THEN
          IF NOT EXISTS (
            SELECT 1 FROM project_repos r JOIN projects p ON p.id = r.project_id
            WHERE r.org_id = e.org_id AND p.archived_at IS NULL AND lower(r.sentry_project) = lower(m.sentry) AND r.project_id::text <> m.project_id)
          THEN
            CONTINUE;
          END IF;
          kept := kept || jsonb_build_array(m.entry);
          CONTINUE;
        END IF;

        -- 3. / 4. the project-level setting
        IF EXISTS (
          SELECT 1 FROM projects p
          WHERE p.org_id = e.org_id AND p.archived_at IS NULL AND p.id::text <> m.project_id
            AND lower(btrim(coalesce(p.settings ->> 'sentryProject', ''))) = lower(m.sentry))
        THEN
          kept := kept || jsonb_build_array(m.entry);
          CONTINUE;
        END IF;
        SELECT btrim(coalesce(p.settings ->> 'sentryProject', '')) INTO current_value FROM projects p WHERE p.id::text = m.project_id;
        IF lower(current_value) = lower(m.sentry) THEN
          CONTINUE;
        ELSIF current_value = '' THEN
          UPDATE projects SET settings = settings || jsonb_build_object('sentryProject', m.sentry) WHERE id::text = m.project_id;
          CONTINUE;
        END IF;
        kept := kept || jsonb_build_array(m.entry);
      END LOOP;
    END;

    UPDATE automation_integrations
    SET settings = CASE WHEN jsonb_array_length(kept) = 0 THEN settings - 'projects' ELSE jsonb_set(settings, '{projects}', kept) END
    WHERE org_id = e.org_id AND slug = 'sentry';
  END LOOP;
END
$$;
