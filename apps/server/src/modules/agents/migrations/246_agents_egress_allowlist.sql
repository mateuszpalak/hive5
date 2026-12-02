-- PLQ-555 (D53): the egress allowlist of agent runs (packages/contracts/src/egress.ts).
--
-- agent_egress_settings: the org policy; no row = not enforced, the default list, no own entries.
-- agent_egress_projects: a project's override: `enforce` (restrict this project even when the
--   org does not), `add` (extend) and `remove` (narrow: entries of the org list, defaults
--   included). Entries are validated and normalized by the server (`parseEgressEntry`).
-- New tables only; no existing rows change.

CREATE TABLE IF NOT EXISTS agent_egress_settings (
  org_id            uuid PRIMARY KEY REFERENCES orgs (id) ON DELETE CASCADE,
  enforced          boolean NOT NULL DEFAULT false,
  include_defaults  boolean NOT NULL DEFAULT true,
  allow             text[] NOT NULL DEFAULT '{}' CHECK (cardinality(allow) <= 200),
  updated_by        uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agent_egress_projects (
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  project_id  uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  enforce     boolean NOT NULL DEFAULT false,
  add_entries     text[] NOT NULL DEFAULT '{}' CHECK (cardinality(add_entries) <= 200),
  remove_entries  text[] NOT NULL DEFAULT '{}' CHECK (cardinality(remove_entries) <= 200),
  updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, project_id)
);

CREATE INDEX IF NOT EXISTS agent_egress_projects_project_idx ON agent_egress_projects (project_id);
