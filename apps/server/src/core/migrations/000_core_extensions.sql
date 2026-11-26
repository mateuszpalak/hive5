-- Extensions + shared full-text configuration.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Full-text config for mixed PL/EN content: simple dictionary + accent folding.
-- Usage: to_tsvector('hive', title || ' ' || body), websearch_to_tsquery('hive', $1)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_ts_config WHERE cfgname = 'hive') THEN
    CREATE TEXT SEARCH CONFIGURATION hive (COPY = simple);
    ALTER TEXT SEARCH CONFIGURATION hive
      ALTER MAPPING FOR hword, hword_part, word WITH unaccent, simple;
  END IF;
END
$$;

-- Immutable unaccent wrapper usable in indexes / generated columns (e.g. trigram search on names).
CREATE OR REPLACE FUNCTION hive_unaccent(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

-- updated_at trigger helper: CREATE TRIGGER … BEFORE UPDATE … EXECUTE FUNCTION hive_touch_updated_at();
CREATE OR REPLACE FUNCTION hive_touch_updated_at() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
