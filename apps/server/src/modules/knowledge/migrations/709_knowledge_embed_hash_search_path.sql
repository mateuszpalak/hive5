-- PLQ-938: pg_dump restores with an empty search_path, so the functions behind the generated
-- embed_hash columns name the schema of knowledge_tags_text. Same text in, same hash out: replacing a
-- function does not rewrite the stored values, and the indexer finds nothing new to embed.
CREATE OR REPLACE FUNCTION knowledge_doc_embed_hash(title text, tags text[], body text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT md5(coalesce(title, '') || chr(31) || public.knowledge_tags_text(tags) || chr(31) || coalesce(body, ''))
$$;

CREATE OR REPLACE FUNCTION knowledge_memory_embed_hash(tags text[], content text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT md5(public.knowledge_tags_text(tags) || chr(31) || coalesce(content, ''))
$$;
