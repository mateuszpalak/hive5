-- Tasks & kanban (PLAN §7). Owned by the tasks module.

-- Configurable kanban columns per project. `key` is the task status stored on tasks.status.
CREATE TABLE task_columns (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  key        text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9_]{0,39}$'),
  name       text NOT NULL,
  color      text,
  position   integer NOT NULL DEFAULT 0,
  -- tasks in this column count as finished (used for "done" semantics, e.g. Linear sync)
  is_done    boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, key)
);
CREATE INDEX task_columns_project_idx ON task_columns (project_id, position);
CREATE TRIGGER task_columns_touch BEFORE UPDATE ON task_columns FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

-- Per-project sequence for task numbers (HIVE-12).
CREATE TABLE task_counters (
  project_id  uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  last_number integer NOT NULL DEFAULT 0
);

CREATE TABLE tasks (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  project_id         uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number             integer NOT NULL,
  title              text NOT NULL,
  description        text NOT NULL DEFAULT '',
  status             text NOT NULL,
  priority           text NOT NULL DEFAULT 'none' CHECK (priority IN ('none', 'low', 'medium', 'high', 'urgent')),
  assignee_kind      text CHECK (assignee_kind IN ('user', 'agent')),
  assignee_id        uuid,
  labels             text[] NOT NULL DEFAULT '{}',
  source_kind        text NOT NULL DEFAULT 'hive' CHECK (source_kind IN ('hive', 'linear', 'sentry', 'github')),
  source_external_id text,
  source_url         text,
  context            jsonb NOT NULL DEFAULT '{}'::jsonb,
  links              jsonb NOT NULL DEFAULT '[]'::jsonb,
  position           double precision NOT NULL DEFAULT 0,
  created_by_kind    text NOT NULL CHECK (created_by_kind IN ('user', 'agent', 'system')),
  created_by_id      uuid,
  due_at             timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  search             tsvector GENERATED ALWAYS AS (
    to_tsvector('hive', coalesce(title, '') || ' ' || coalesce(description, ''))
  ) STORED,
  UNIQUE (project_id, number),
  CHECK ((assignee_kind IS NULL) = (assignee_id IS NULL))
);
CREATE INDEX tasks_board_idx ON tasks (project_id, status, position);
CREATE INDEX tasks_org_idx ON tasks (org_id, updated_at DESC);
CREATE INDEX tasks_assignee_idx ON tasks (assignee_kind, assignee_id) WHERE assignee_id IS NOT NULL;
CREATE INDEX tasks_labels_idx ON tasks USING gin (labels);
CREATE INDEX tasks_search_idx ON tasks USING gin (search);
CREATE INDEX tasks_context_idx ON tasks USING gin (context jsonb_path_ops);
CREATE UNIQUE INDEX tasks_source_key ON tasks (org_id, source_kind, source_external_id) WHERE source_external_id IS NOT NULL;
CREATE TRIGGER tasks_touch BEFORE UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

CREATE TABLE task_comments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  task_id     uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  author_kind text NOT NULL CHECK (author_kind IN ('user', 'agent', 'system')),
  author_id   uuid,
  body        text NOT NULL,
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  edited_at   timestamptz,
  seq         bigint GENERATED ALWAYS AS IDENTITY,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX task_comments_task_idx ON task_comments (task_id, seq);

CREATE TABLE task_activity (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  task_id    uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  actor_kind text NOT NULL CHECK (actor_kind IN ('user', 'agent', 'system')),
  actor_id   uuid,
  kind       text NOT NULL,
  -- insertion order (several entries share one transaction timestamp)
  seq        bigint GENERATED ALWAYS AS IDENTITY,
  data       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX task_activity_task_idx ON task_activity (task_id, seq);

-- Externally sourced tasks deleted in Hive: the sync must not re-create them.
CREATE TABLE task_source_tombstones (
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  source_kind text NOT NULL,
  external_id text NOT NULL,
  deleted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, source_kind, external_id)
);
