-- v3 (PLAN §15.1 p.2): „Przypomnij mi później”. Private to the owner. A reminder points at a chat
-- message or is a plain note; when `remind_at` passes it becomes `fired` and stays due until the
-- owner snoozes it, marks it done or deletes it.
CREATE TABLE IF NOT EXISTS chat_reminders (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  target_kind  text NOT NULL CHECK (target_kind IN ('message', 'note')),
  channel_id   uuid REFERENCES chat_channels (id) ON DELETE CASCADE,
  message_id   uuid REFERENCES chat_messages (id) ON DELETE CASCADE,
  thread_id    uuid,
  note         text NOT NULL DEFAULT '' CHECK (char_length(note) <= 2000),
  remind_at    timestamptz NOT NULL,
  -- IANA zone the presets were resolved in (display / snooze presets)
  time_zone    text,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'fired', 'done', 'cancelled')),
  snooze_count integer NOT NULL DEFAULT 0,
  fired_at     timestamptz,
  completed_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((target_kind = 'message') = (message_id IS NOT NULL AND channel_id IS NOT NULL)),
  CHECK (target_kind = 'message' OR char_length(note) > 0)
);
CREATE INDEX IF NOT EXISTS chat_reminders_due_idx ON chat_reminders (remind_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS chat_reminders_user_idx ON chat_reminders (user_id, org_id, status, remind_at);
CREATE INDEX IF NOT EXISTS chat_reminders_message_idx ON chat_reminders (message_id) WHERE message_id IS NOT NULL;
CREATE TRIGGER chat_reminders_touch BEFORE UPDATE ON chat_reminders FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();
