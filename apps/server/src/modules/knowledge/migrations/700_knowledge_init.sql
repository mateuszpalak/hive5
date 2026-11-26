-- Knowledge module (PLAN §10): documents with scopes, versions, links, memories, project rules.

-- Immutable helper so tags can be part of the generated tsvector (array_to_string is only STABLE).
CREATE OR REPLACE FUNCTION knowledge_tags_text(tags text[]) RETURNS text
  LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
BEGIN
  RETURN coalesce(array_to_string(tags, ' '), '');
END
$$;

CREATE TABLE knowledge_docs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  scope_kind     text NOT NULL CHECK (scope_kind IN ('org', 'project', 'user', 'agent')),
  project_id     uuid REFERENCES projects (id) ON DELETE CASCADE,
  user_id        uuid REFERENCES users (id) ON DELETE CASCADE,
  -- agents live in a lower-numbered module but we keep a plain uuid (no hard dependency)
  agent_id       uuid,
  type           text NOT NULL CHECK (type IN ('note', 'prd', 'adr', 'acceptance_criteria', 'guideline', 'artifact', 'memory')),
  title          text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  body           text NOT NULL DEFAULT '',
  tags           text[] NOT NULL DEFAULT '{}',
  author_kind    text NOT NULL CHECK (author_kind IN ('user', 'agent', 'system')),
  author_id      uuid,
  version        integer NOT NULL DEFAULT 1,
  -- 'marketplace' = materialized from an installed guideline (read-only in the UI)
  source         text NOT NULL DEFAULT 'hive' CHECK (source IN ('hive', 'marketplace')),
  source_slug    text,
  source_version text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  search         tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('hive', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('hive', knowledge_tags_text(tags)), 'B') ||
    setweight(to_tsvector('hive', coalesce(body, '')), 'C')
  ) STORED,
  CONSTRAINT knowledge_docs_scope_chk CHECK (
    (scope_kind = 'org' AND project_id IS NULL AND user_id IS NULL AND agent_id IS NULL) OR
    (scope_kind = 'project' AND project_id IS NOT NULL AND user_id IS NULL AND agent_id IS NULL) OR
    (scope_kind = 'user' AND user_id IS NOT NULL AND project_id IS NULL AND agent_id IS NULL) OR
    (scope_kind = 'agent' AND agent_id IS NOT NULL AND project_id IS NULL AND user_id IS NULL)
  )
);
CREATE INDEX knowledge_docs_scope_idx ON knowledge_docs (org_id, scope_kind, project_id, updated_at DESC);
CREATE INDEX knowledge_docs_user_idx ON knowledge_docs (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX knowledge_docs_agent_idx ON knowledge_docs (agent_id) WHERE agent_id IS NOT NULL;
CREATE INDEX knowledge_docs_search_idx ON knowledge_docs USING gin (search);
CREATE INDEX knowledge_docs_title_trgm_idx ON knowledge_docs USING gin (hive_unaccent(title) gin_trgm_ops);
CREATE INDEX knowledge_docs_tags_idx ON knowledge_docs USING gin (tags);
CREATE UNIQUE INDEX knowledge_docs_marketplace_key ON knowledge_docs (org_id, source_slug) WHERE source = 'marketplace';
CREATE TRIGGER knowledge_docs_touch BEFORE UPDATE ON knowledge_docs FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

-- Full snapshot of every version (including the current one).
CREATE TABLE knowledge_doc_versions (
  doc_id      uuid NOT NULL REFERENCES knowledge_docs (id) ON DELETE CASCADE,
  version     integer NOT NULL,
  type        text NOT NULL,
  title       text NOT NULL,
  body        text NOT NULL,
  tags        text[] NOT NULL DEFAULT '{}',
  author_kind text NOT NULL CHECK (author_kind IN ('user', 'agent', 'system')),
  author_id   uuid,
  message     text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_id, version)
);

CREATE TABLE knowledge_links (
  from_doc_id uuid NOT NULL REFERENCES knowledge_docs (id) ON DELETE CASCADE,
  to_doc_id   uuid NOT NULL REFERENCES knowledge_docs (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (from_doc_id, to_doc_id),
  CHECK (from_doc_id <> to_doc_id)
);
CREATE INDEX knowledge_links_to_idx ON knowledge_links (to_doc_id);

-- remember / recall (per user and per agent)
CREATE TABLE knowledge_memories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  owner_kind text NOT NULL CHECK (owner_kind IN ('user', 'agent')),
  owner_id   uuid NOT NULL,
  content    text NOT NULL CHECK (length(content) BETWEEN 1 AND 20000),
  tags       text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  search     tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('hive', knowledge_tags_text(tags)), 'B') ||
    setweight(to_tsvector('hive', coalesce(content, '')), 'C')
  ) STORED
);
CREATE INDEX knowledge_memories_owner_idx ON knowledge_memories (org_id, owner_kind, owner_id, created_at DESC);
CREATE INDEX knowledge_memories_search_idx ON knowledge_memories USING gin (search);
CREATE TRIGGER knowledge_memories_touch BEFORE UPDATE ON knowledge_memories FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

-- Per-project knowledge settings: which org-wide guidelines are switched off for the project.
CREATE TABLE knowledge_project_settings (
  project_id             uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  org_id                 uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  disabled_guideline_ids uuid[] NOT NULL DEFAULT '{}',
  updated_at             timestamptz NOT NULL DEFAULT now()
);
