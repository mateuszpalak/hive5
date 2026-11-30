-- PLQ-456 (D36): a Linear team = a Hive5 board. A board may name the Linear team (key such as
-- ENG, or the team id) whose issues land on it; status changes are pushed back to that team's
-- workflow states. One Linear team may serve several Hive5 projects (one board in each); inside a
-- project a team links to at most one board.
--
-- Existing data: a project whose settings name a Linear team (`settings.linearTeamId`, the mapping
-- before D36) gets that team on its default board, so issues keep landing where they did. Other
-- boards stay unlinked. Idempotent.

ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS linear_team text
  CHECK (linear_team IS NULL OR linear_team ~ '^[A-Za-z0-9_-]{1,64}$');

CREATE UNIQUE INDEX IF NOT EXISTS task_boards_linear_team ON task_boards (project_id, lower(linear_team)) WHERE linear_team IS NOT NULL;
CREATE INDEX IF NOT EXISTS task_boards_linear_team_org ON task_boards (org_id, lower(linear_team)) WHERE linear_team IS NOT NULL;

UPDATE task_boards b SET linear_team = btrim(p.settings ->> 'linearTeamId')
FROM projects p
WHERE b.project_id = p.id
  AND b.is_default
  AND b.linear_team IS NULL
  AND btrim(coalesce(p.settings ->> 'linearTeamId', '')) ~ '^[A-Za-z0-9_-]{1,64}$'
  AND NOT EXISTS (
    SELECT 1 FROM task_boards o
    WHERE o.project_id = b.project_id AND o.linear_team IS NOT NULL AND lower(o.linear_team) = lower(btrim(p.settings ->> 'linearTeamId'))
  );
