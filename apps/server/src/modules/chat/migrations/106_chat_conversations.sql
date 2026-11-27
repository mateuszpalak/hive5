-- PLQ-407: tabs in private conversations. A DM / group DM can hold several separate
-- conversations („jak w ChatGPT”), each with its own history and, for agents, its own provider
-- session. Messages without a conversation (`conversation_id IS NULL`) are the main tab
-- („Główna”), so all existing history stays where it was — nothing is moved or backfilled.
--
--   chat_conversations         — shared by everyone in the DM: title, archive
--   chat_conversation_members  — per person: read position (unread per tab) and „closed” tabs
CREATE TABLE IF NOT EXISTS chat_conversations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  channel_id      uuid NOT NULL REFERENCES chat_channels (id) ON DELETE CASCADE,
  -- '' until the first message names it (title_source = 'auto') or someone renames it ('manual')
  title           text NOT NULL DEFAULT '' CHECK (char_length(title) <= 80),
  title_source    text NOT NULL DEFAULT 'auto' CHECK (title_source IN ('auto', 'manual')),
  -- plain uuid so deleting a user keeps the conversation
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz,
  archived_at     timestamptz
);
CREATE INDEX IF NOT EXISTS chat_conversations_channel_idx ON chat_conversations (channel_id, created_at);

CREATE TABLE IF NOT EXISTS chat_conversation_members (
  conversation_id uuid NOT NULL REFERENCES chat_conversations (id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  last_read_at    timestamptz,
  -- the person closed the tab (it comes back on a new message or when reopened)
  hidden_at       timestamptz,
  PRIMARY KEY (conversation_id, user_id)
);

-- NULL = the main tab. Deleting a conversation row would move its messages back to the main tab
-- instead of deleting them (conversations are archived, never deleted, by the app).
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS conversation_id uuid REFERENCES chat_conversations (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS chat_messages_conversation_idx ON chat_messages (conversation_id, created_at DESC) WHERE conversation_id IS NOT NULL;
