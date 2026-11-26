-- PLAN §4a: per-conversation runner override — where agents answering in this channel / DM run
-- on behalf of this member (server | my-device | device:<id>; NULL = the agent's default).
ALTER TABLE chat_channel_members ADD COLUMN IF NOT EXISTS agent_runner text
  CHECK (agent_runner IS NULL OR agent_runner ~ '^(server|my-device|device:[A-Za-z0-9_-]{1,80})$');
