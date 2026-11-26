-- Channel document — canvas (PLAN §15.1 p.11): one markdown document per chat channel with an
-- append-only revision history. Every write bumps `revision` (optimistic concurrency:
-- writers send the revision they based the edit on; a stale one is a conflict).

CREATE TABLE canvas_documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  channel_id         uuid NOT NULL UNIQUE REFERENCES chat_channels (id) ON DELETE CASCADE,
  title              text NOT NULL DEFAULT '',
  body               text NOT NULL DEFAULT '',
  -- 0 = never written; incremented by every successful write
  revision           integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_by_kind    text CHECK (updated_by_kind IN ('user', 'agent', 'system')),
  updated_by_id      uuid,
  -- knowledge document the canvas was last published to (no FK: the knowledge module is optional)
  published_doc_id   uuid,
  published_at       timestamptz,
  published_revision integer,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX canvas_documents_org_idx ON canvas_documents (org_id);
CREATE TRIGGER canvas_documents_touch BEFORE UPDATE ON canvas_documents FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

CREATE TABLE canvas_revisions (
  canvas_id     uuid NOT NULL REFERENCES canvas_documents (id) ON DELETE CASCADE,
  revision      integer NOT NULL CHECK (revision >= 1),
  title         text NOT NULL DEFAULT '',
  body          text NOT NULL DEFAULT '',
  author_kind   text CHECK (author_kind IN ('user', 'agent', 'system')),
  author_id     uuid,
  -- set when this revision restored an older one
  restored_from integer,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (canvas_id, revision)
);
