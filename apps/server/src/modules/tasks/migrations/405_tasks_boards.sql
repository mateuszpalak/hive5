-- PLQ-452 (D36): a project has 1..N boards (streams of work, usually one team). Columns and tasks
-- belong to a board; task numbering stays per project (`task_counters` is unchanged), so existing
-- task keys (PLAT-42) do not change. The team is a label only (no visibility restriction in v1).

CREATE TABLE IF NOT EXISTS task_boards (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  project_id  uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  slug        text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  description text NOT NULL DEFAULT '',
  -- optional team label („Płatności”); filters and notifications later, never a barrier
  team        text CHECK (team IS NULL OR length(team) BETWEEN 1 AND 80),
  position    integer NOT NULL DEFAULT 0,
  -- takes tasks created without a board (API, Linear, automations, older clients)
  is_default  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, slug)
);
CREATE UNIQUE INDEX IF NOT EXISTS task_boards_one_default ON task_boards (project_id) WHERE is_default;
CREATE INDEX IF NOT EXISTS task_boards_project_idx ON task_boards (project_id, position);
DROP TRIGGER IF EXISTS task_boards_touch ON task_boards;
CREATE TRIGGER task_boards_touch BEFORE UPDATE ON task_boards FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

-- Data: every project (archived ones too) gets one default board „Główna”. Idempotent: projects
-- that already have a board are skipped.
INSERT INTO task_boards (org_id, project_id, name, slug, position, is_default)
SELECT p.org_id, p.id, 'Główna', 'glowna', 0, true
FROM projects p
WHERE NOT EXISTS (SELECT 1 FROM task_boards b WHERE b.project_id = p.id);

-- Columns: per board instead of per project. Existing columns move to their project's default
-- board unchanged (same keys, names, colours, order).
ALTER TABLE task_columns ADD COLUMN IF NOT EXISTS board_id uuid REFERENCES task_boards (id) ON DELETE CASCADE;
UPDATE task_columns c SET board_id = b.id
FROM task_boards b
WHERE c.board_id IS NULL AND b.project_id = c.project_id AND b.is_default;
ALTER TABLE task_columns ALTER COLUMN board_id SET NOT NULL;
ALTER TABLE task_columns DROP CONSTRAINT IF EXISTS task_columns_project_id_key_key;
CREATE UNIQUE INDEX IF NOT EXISTS task_columns_board_key ON task_columns (board_id, key);
CREATE INDEX IF NOT EXISTS task_columns_board_idx ON task_columns (board_id, position);

-- Tasks: every existing task lands on its project's default board, same status and position.
-- No ON DELETE action: a board is deleted only after its tasks moved to another board; deleting
-- the project removes both in one statement.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS board_id uuid REFERENCES task_boards (id);
UPDATE tasks t SET board_id = b.id
FROM task_boards b
WHERE t.board_id IS NULL AND b.project_id = t.project_id AND b.is_default;
ALTER TABLE tasks ALTER COLUMN board_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS tasks_board_lane_idx ON tasks (board_id, status, position);
