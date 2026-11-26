-- v3 (PLAN §15.1 p.6): quiet notifications by default.
--   chat_channel_members.notification_level — all | mentions | none (NULL = default for the kind:
--     DMs „all”, channels „mentions”)
--   chat_thread_subscriptions — follow / mute a thread per person (auto-follow when you post in
--     it, are mentioned in it or started it)
--   chat_messages.also_sent_to_channel — thread reply that is also shown in the channel
ALTER TABLE chat_channel_members
  ADD COLUMN IF NOT EXISTS notification_level text CHECK (notification_level IS NULL OR notification_level IN ('all', 'mentions', 'none'));

CREATE TABLE IF NOT EXISTS chat_thread_subscriptions (
  thread_id  uuid NOT NULL REFERENCES chat_messages (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES chat_channels (id) ON DELETE CASCADE,
  state      text NOT NULL CHECK (state IN ('following', 'muted', 'none')),
  -- false = set automatically (posting / mention); an explicit choice is never overridden
  explicit   boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (thread_id, user_id)
);
CREATE INDEX IF NOT EXISTS chat_thread_subscriptions_user_idx ON chat_thread_subscriptions (user_id, state);

ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS also_sent_to_channel boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS chat_messages_also_sent_idx ON chat_messages (channel_id, created_at DESC) WHERE also_sent_to_channel;
