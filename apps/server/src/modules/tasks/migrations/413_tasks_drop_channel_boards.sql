-- D79: a channel's default board (PLQ-459, migration 410) is removed. A task created from a chat
-- message lands on the board the person picks in the dialog, else on the project's default board.
--
-- Existing data: every channel's default board setting (`task_channel_boards`) is deleted. Tasks
-- that already landed on such a board stay where they are. Idempotent.

DROP TABLE IF EXISTS task_channel_boards;
