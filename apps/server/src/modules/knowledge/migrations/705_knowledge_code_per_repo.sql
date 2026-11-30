-- PLQ-454 (D36 step 4/10): the code index is keyed by repository (`project_repos.id`), not by
-- project. Indexing is switched on per repository; a new primary repository starts switched on
-- (the server inserts its row when the repository appears), every other repository starts off.
--
-- Existing data:
--   * the row of a project moves to the project's primary repository, with its switch, status,
--     indexed commit and every indexed file / chunk (vectors included), so nothing is re-indexed;
--   * a project row without a repository (status no-repo) is dropped together with its files;
--   * every other repository that exists now gets an explicit row that is switched off, so no
--     repository starts indexing because of this migration.
-- Idempotent: rows that already have `repo_id` are left alone, inserts skip existing rows.

ALTER TABLE knowledge_code_repos ADD COLUMN IF NOT EXISTS repo_id uuid REFERENCES project_repos (id) ON DELETE CASCADE;
ALTER TABLE knowledge_code_files ADD COLUMN IF NOT EXISTS repo_id uuid;
ALTER TABLE knowledge_code_chunks ADD COLUMN IF NOT EXISTS repo_id uuid;

UPDATE knowledge_code_repos k SET repo_id = r.id
FROM project_repos r
WHERE k.repo_id IS NULL AND r.project_id = k.project_id AND r.is_primary;

DELETE FROM knowledge_code_files f USING knowledge_code_repos k WHERE f.project_id = k.project_id AND k.repo_id IS NULL;
DELETE FROM knowledge_code_repos WHERE repo_id IS NULL;

UPDATE knowledge_code_files f SET repo_id = k.repo_id FROM knowledge_code_repos k WHERE f.repo_id IS NULL AND f.project_id = k.project_id;
UPDATE knowledge_code_chunks c SET repo_id = f.repo_id FROM knowledge_code_files f WHERE c.repo_id IS NULL AND c.file_id = f.id;

-- the old foreign keys point at knowledge_code_repos (project_id), which stops being the key
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conrelid::regclass AS tbl, conname FROM pg_constraint
    WHERE contype = 'f' AND confrelid = 'knowledge_code_repos'::regclass AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (project_id)%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.tbl, c.conname);
  END LOOP;
END $$;

ALTER TABLE knowledge_code_files DROP CONSTRAINT IF EXISTS knowledge_code_files_project_id_path_key;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'knowledge_code_repos'::regclass AND contype = 'p' AND pg_get_constraintdef(oid) = 'PRIMARY KEY (repo_id)'
  ) THEN
    ALTER TABLE knowledge_code_repos DROP CONSTRAINT IF EXISTS knowledge_code_repos_pkey;
    ALTER TABLE knowledge_code_repos ALTER COLUMN repo_id SET NOT NULL;
    -- project_id stays (filters, the project's name) with its foreign key to projects
    ALTER TABLE knowledge_code_repos ADD CONSTRAINT knowledge_code_repos_pkey PRIMARY KEY (repo_id);

    ALTER TABLE knowledge_code_files ALTER COLUMN repo_id SET NOT NULL;
    ALTER TABLE knowledge_code_files ADD CONSTRAINT knowledge_code_files_repo_fkey FOREIGN KEY (repo_id) REFERENCES knowledge_code_repos (repo_id) ON DELETE CASCADE;
    ALTER TABLE knowledge_code_files ADD CONSTRAINT knowledge_code_files_repo_path_key UNIQUE (repo_id, path);

    ALTER TABLE knowledge_code_chunks ALTER COLUMN repo_id SET NOT NULL;
    ALTER TABLE knowledge_code_chunks ADD CONSTRAINT knowledge_code_chunks_repo_fkey FOREIGN KEY (repo_id) REFERENCES knowledge_code_repos (repo_id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS knowledge_code_repos_project_idx ON knowledge_code_repos (project_id);
CREATE INDEX IF NOT EXISTS knowledge_code_chunks_repo_idx ON knowledge_code_chunks (repo_id);

-- every repository that exists now gets an explicit row; only a primary repository that already
-- had indexing switched on (moved above) is on
INSERT INTO knowledge_code_repos (repo_id, project_id, org_id, enabled, status)
SELECT r.id, r.project_id, r.org_id, false, 'queued'
FROM project_repos r
WHERE NOT EXISTS (SELECT 1 FROM knowledge_code_repos k WHERE k.repo_id = r.id)
ON CONFLICT (repo_id) DO NOTHING;
