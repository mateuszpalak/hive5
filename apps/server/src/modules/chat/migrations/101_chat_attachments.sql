-- Chat attachments (v2): uploaded files referenced by messages. Bytes live in the files module's
-- blob store (namespace `chat`, content-addressed by sha256); this table decides who may see them.
--   uploaded (message_id NULL)  → visible to the uploader only, garbage-collected after 24 h
--   posted   (message_id set)   → visible to whoever may read the channel
--   deleted  (deleted_at set)   → message deleted: nobody, bytes removed when unreferenced

CREATE TABLE chat_attachments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  uploaded_by   uuid NOT NULL,
  -- channel the upload is meant for (checked again when posting) / where it was posted
  channel_id    uuid REFERENCES chat_channels (id) ON DELETE CASCADE,
  message_id    uuid REFERENCES chat_messages (id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  mime_type     text NOT NULL,
  size          bigint NOT NULL CHECK (size >= 0),
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  width         integer,
  height        integer,
  has_thumbnail boolean NOT NULL DEFAULT false,
  -- beginning of text files (search)
  content_text  text NOT NULL DEFAULT '',
  position      smallint NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  posted_at     timestamptz,
  deleted_at    timestamptz,
  search        tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('hive', regexp_replace(name, '[._-]+', ' ', 'g')), 'A') || setweight(to_tsvector('hive', content_text), 'C')
  ) STORED
);
CREATE INDEX chat_attachments_message_idx ON chat_attachments (message_id, position) WHERE message_id IS NOT NULL;
CREATE INDEX chat_attachments_channel_idx ON chat_attachments (channel_id, posted_at DESC) WHERE message_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX chat_attachments_org_idx ON chat_attachments (org_id, posted_at DESC) WHERE message_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX chat_attachments_pending_idx ON chat_attachments (created_at) WHERE message_id IS NULL AND deleted_at IS NULL;
CREATE INDEX chat_attachments_sha_idx ON chat_attachments (sha256);
CREATE INDEX chat_attachments_search_idx ON chat_attachments USING gin (search);
