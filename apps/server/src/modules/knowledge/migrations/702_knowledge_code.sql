-- Code index (Wiedza → Kod): source files of the repository connected to a project, chunked at
-- declaration boundaries, searchable with full-text (always) and vectors (when semantic search
-- is on — same model and dimensions as knowledge_chunks). Opt-in per project (admins).

-- Identifier-aware text for full-text search: `searchDetailed` / `search_detailed` also yield the
-- words `search` and `detailed`. IMMUTABLE so it can back a generated column.
CREATE OR REPLACE FUNCTION knowledge_code_words(t text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(t, '') || ' ' || regexp_replace(regexp_replace(coalesce(t, ''), '([a-z0-9])([A-Z])', '\1 \2', 'g'), '[_$]+', ' ', 'g')
$$;

-- One row per project with code indexing configured.
CREATE TABLE knowledge_code_repos (
  project_id      uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  org_id          uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  enabled         boolean NOT NULL DEFAULT false,
  -- what was indexed: e.g. "github:acme/shop", "url:https://…", "path:/srv/repo" (a change wipes the index)
  source          text NOT NULL DEFAULT '',
  branch          text,
  -- queued | syncing | ready | error | no-repo (contracts: CodeRepoStatus; 'off' = enabled false)
  status          text NOT NULL DEFAULT 'queued',
  indexed_commit  text,
  files           integer NOT NULL DEFAULT 0,
  bytes           integer NOT NULL DEFAULT 0,
  -- files left out, by reason (size, binary, vendored, unsupported, limit)
  skipped         jsonb NOT NULL DEFAULT '{}'::jsonb,
  truncated       boolean NOT NULL DEFAULT false,
  last_error      text,
  last_synced_at  timestamptz,
  enabled_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX knowledge_code_repos_org_idx ON knowledge_code_repos (org_id);

-- Indexed files at `indexed_commit`. blob_sha makes re-indexing incremental: unchanged blobs are kept.
CREATE TABLE knowledge_code_files (
  id          bigserial PRIMARY KEY,
  project_id  uuid NOT NULL REFERENCES knowledge_code_repos (project_id) ON DELETE CASCADE,
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  path        text NOT NULL,
  language    text NOT NULL,
  blob_sha    text NOT NULL,
  size        integer NOT NULL,
  lines       integer NOT NULL,
  UNIQUE (project_id, path)
);

CREATE TABLE knowledge_code_chunks (
  id          bigserial PRIMARY KEY,
  file_id     bigint NOT NULL REFERENCES knowledge_code_files (id) ON DELETE CASCADE,
  project_id  uuid NOT NULL REFERENCES knowledge_code_repos (project_id) ON DELETE CASCADE,
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  path        text NOT NULL,
  language    text NOT NULL,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  start_line  integer NOT NULL,
  end_line    integer NOT NULL,
  symbol      text,
  -- declaration line of the enclosing unit when the chunk is a piece of a large class/module
  context     text,
  content     text NOT NULL,
  -- NULL until the semantic indexer embedded the chunk (or when semantic search is off)
  embedding   vector(384),
  index_key   text,
  search      tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', regexp_replace(path, '[/._-]+', ' ', 'g')), 'A')
    || setweight(to_tsvector('simple', knowledge_code_words(symbol)), 'A')
    || setweight(to_tsvector('simple', knowledge_code_words(content)), 'C')
  ) STORED,
  UNIQUE (file_id, chunk_index)
);
CREATE INDEX knowledge_code_chunks_search_idx ON knowledge_code_chunks USING gin (search);
CREATE INDEX knowledge_code_chunks_embedding_idx ON knowledge_code_chunks USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
CREATE INDEX knowledge_code_chunks_project_idx ON knowledge_code_chunks (project_id);
-- the embedding backlog (chunks without an up-to-date vector)
CREATE INDEX knowledge_code_chunks_pending_idx ON knowledge_code_chunks (org_id, id) WHERE embedding IS NULL;
