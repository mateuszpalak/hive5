-- Chat module: channels (public/private/dm/group_dm), membership (users + agents), messages with
-- threads, reactions and full-text search. Owned by apps/server/src/modules/chat.

CREATE TABLE chat_channels (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  project_id  uuid REFERENCES projects (id) ON DELETE SET NULL,
  kind        text NOT NULL CHECK (kind IN ('public', 'private', 'dm', 'group_dm')),
  name        text NOT NULL DEFAULT '',
  topic       text NOT NULL DEFAULT '',
  -- canonical, sorted member list ("agent:<id>,user:<id>") — makes DMs unique per member set
  dm_key      text,
  -- default channels: every org member is added automatically (e.g. #ogólny)
  is_default  boolean NOT NULL DEFAULT false,
  -- user (or agent) that created the channel; plain uuid so deleting a user keeps history
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CHECK ((kind IN ('dm', 'group_dm')) = (dm_key IS NOT NULL))
);
CREATE UNIQUE INDEX chat_channels_dm_key ON chat_channels (org_id, dm_key) WHERE dm_key IS NOT NULL;
CREATE UNIQUE INDEX chat_channels_name_key ON chat_channels (org_id, lower(name))
  WHERE kind IN ('public', 'private') AND archived_at IS NULL;
CREATE INDEX chat_channels_org_idx ON chat_channels (org_id, kind);
CREATE INDEX chat_channels_name_trgm ON chat_channels USING gin (hive_unaccent(name) gin_trgm_ops);
CREATE TRIGGER chat_channels_touch BEFORE UPDATE ON chat_channels FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

CREATE TABLE chat_channel_members (
  channel_id   uuid NOT NULL REFERENCES chat_channels (id) ON DELETE CASCADE,
  member_kind  text NOT NULL CHECK (member_kind IN ('user', 'agent')),
  member_id    uuid NOT NULL,
  -- 'owner' may manage the channel (rename, members, archive) besides org admins
  role         text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  last_read_at timestamptz,
  joined_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, member_kind, member_id)
);
CREATE INDEX chat_channel_members_member_idx ON chat_channel_members (member_kind, member_id);

CREATE TABLE chat_messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  channel_id    uuid NOT NULL REFERENCES chat_channels (id) ON DELETE CASCADE,
  thread_id     uuid REFERENCES chat_messages (id) ON DELETE CASCADE,
  author_kind   text NOT NULL CHECK (author_kind IN ('user', 'agent', 'system')),
  author_id     uuid,
  body          text NOT NULL DEFAULT '',
  mentions      jsonb NOT NULL DEFAULT '[]'::jsonb,
  attachments   jsonb NOT NULL DEFAULT '[]'::jsonb,
  metadata      jsonb NOT NULL DEFAULT '{}'::jsonb,
  reply_count   integer NOT NULL DEFAULT 0,
  last_reply_at timestamptz,
  edited_at     timestamptz,
  deleted_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  search        tsvector GENERATED ALWAYS AS (to_tsvector('hive', coalesce(body, ''))) STORED
);
CREATE INDEX chat_messages_channel_idx ON chat_messages (channel_id, created_at DESC) WHERE thread_id IS NULL;
CREATE INDEX chat_messages_thread_idx ON chat_messages (thread_id, created_at) WHERE thread_id IS NOT NULL;
CREATE INDEX chat_messages_channel_all_idx ON chat_messages (channel_id, created_at);
CREATE INDEX chat_messages_search_idx ON chat_messages USING gin (search);
CREATE INDEX chat_messages_mentions_idx ON chat_messages USING gin (mentions jsonb_path_ops);

CREATE TABLE chat_reactions (
  message_id uuid NOT NULL REFERENCES chat_messages (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  emoji      text NOT NULL CHECK (char_length(emoji) BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (message_id, user_id, emoji)
);
