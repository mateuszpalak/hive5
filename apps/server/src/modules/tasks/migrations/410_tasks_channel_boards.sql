-- PLQ-459 (D36 step 9/10): a team channel may have a default board. A task created from one of
-- its messages (or by an agent answering in it) lands on that board unless a board is chosen.
--
-- - One row per channel (public / private channels only; the service refuses DMs).
-- - Deleting the channel or the board deletes the row: the channel's tasks then go to the
--   project's default board, as before.
-- - A channel that belongs to a project may only point at a board of that project (checked by the
--   service; when the channel moves to another project the row is deleted). A channel without a
--   project may point at a board of any project of its organization.
--
-- Existing data: none (no channel has a default board yet), so nothing changes until a person
-- sets one. Idempotent.

CREATE TABLE IF NOT EXISTS task_channel_boards (
  channel_id  uuid PRIMARY KEY REFERENCES chat_channels (id) ON DELETE CASCADE,
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  board_id    uuid NOT NULL REFERENCES task_boards (id) ON DELETE CASCADE,
  -- who set it; plain uuid so deleting a user keeps the setting
  updated_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_channel_boards_board_idx ON task_channel_boards (board_id);
CREATE INDEX IF NOT EXISTS task_channel_boards_org_idx ON task_channel_boards (org_id);
DROP TRIGGER IF EXISTS task_channel_boards_touch ON task_channel_boards;
CREATE TRIGGER task_channel_boards_touch BEFORE UPDATE ON task_channel_boards FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();
