-- Idea U8: channel categories (Czat) and agent groups (Agenci) in the section sidebar.
-- One row per person and scope (their own groups and collapsed state) and, with user_id NULL, the
-- org default an admin published. `groups` NULL on a person's row = follow the org default (the row
-- then only remembers what they collapsed). Shape: [{ "id", "name", "items": [uuid, …] }].

CREATE TABLE sidebar_layouts (
  org_id     uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  user_id    uuid REFERENCES users (id) ON DELETE CASCADE,
  scope      text NOT NULL CHECK (scope IN ('channels', 'agents')),
  groups     jsonb CHECK (groups IS NULL OR jsonb_typeof(groups) = 'array'),
  collapsed  jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(collapsed) = 'array'),
  updated_by uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sidebar_layouts_owner_key UNIQUE NULLS NOT DISTINCT (org_id, scope, user_id),
  CONSTRAINT sidebar_layouts_default_has_groups CHECK (user_id IS NOT NULL OR groups IS NOT NULL)
);
