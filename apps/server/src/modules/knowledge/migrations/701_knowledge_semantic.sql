-- Semantic search (v2): chunks of documents and memories with local embeddings (pgvector),
-- per-source index state and per-org settings. Vectors: 384 dims (Xenova/multilingual-e5-small),
-- L2-normalized → cosine distance with an HNSW index.

-- What a source looks like to the indexer. The indexer compares this hash with the hash stored
-- in knowledge_embedding_state, so any write path (service, marketplace sync, SQL) triggers a
-- re-embed without hooks. Must stay in sync with the text used by semantic/chunking.ts.
CREATE OR REPLACE FUNCTION knowledge_doc_embed_hash(title text, tags text[], body text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT md5(coalesce(title, '') || chr(31) || knowledge_tags_text(tags) || chr(31) || coalesce(body, ''))
$$;

CREATE OR REPLACE FUNCTION knowledge_memory_embed_hash(tags text[], content text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT md5(knowledge_tags_text(tags) || chr(31) || coalesce(content, ''))
$$;

-- Stored, so finding stale sources is a cheap comparison instead of hashing every body per pass.
ALTER TABLE knowledge_docs ADD COLUMN embed_hash text GENERATED ALWAYS AS (knowledge_doc_embed_hash(title, tags, body)) STORED;
ALTER TABLE knowledge_memories ADD COLUMN embed_hash text GENERATED ALWAYS AS (knowledge_memory_embed_hash(tags, content)) STORED;

CREATE TABLE knowledge_chunks (
  id          bigserial PRIMARY KEY,
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  doc_id      uuid REFERENCES knowledge_docs (id) ON DELETE CASCADE,
  memory_id   uuid REFERENCES knowledge_memories (id) ON DELETE CASCADE,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  content     text NOT NULL,
  embedding   vector(384) NOT NULL,
  CONSTRAINT knowledge_chunks_source_chk CHECK ((doc_id IS NULL) <> (memory_id IS NULL))
);
CREATE INDEX knowledge_chunks_embedding_idx ON knowledge_chunks USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
CREATE UNIQUE INDEX knowledge_chunks_doc_idx ON knowledge_chunks (doc_id, chunk_index) WHERE doc_id IS NOT NULL;
CREATE UNIQUE INDEX knowledge_chunks_memory_idx ON knowledge_chunks (memory_id, chunk_index) WHERE memory_id IS NOT NULL;
CREATE INDEX knowledge_chunks_org_idx ON knowledge_chunks (org_id);

-- One row per indexed source: hash of the content that was embedded and the index key
-- (model + chunker version). Missing row or different hash/key = stale → background re-embed.
CREATE TABLE knowledge_embedding_state (
  id           bigserial PRIMARY KEY,
  org_id       uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  doc_id       uuid UNIQUE REFERENCES knowledge_docs (id) ON DELETE CASCADE,
  memory_id    uuid UNIQUE REFERENCES knowledge_memories (id) ON DELETE CASCADE,
  content_hash text NOT NULL,
  index_key    text NOT NULL,
  chunks       integer NOT NULL DEFAULT 0,
  indexed_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT knowledge_embedding_state_source_chk CHECK ((doc_id IS NULL) <> (memory_id IS NULL))
);
CREATE INDEX knowledge_embedding_state_org_idx ON knowledge_embedding_state (org_id, indexed_at DESC);

-- Per-organization knowledge settings (admins: Wiedza → Wyszukiwanie).
CREATE TABLE knowledge_settings (
  org_id           uuid PRIMARY KEY REFERENCES orgs (id) ON DELETE CASCADE,
  semantic_enabled boolean NOT NULL DEFAULT true,
  updated_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
