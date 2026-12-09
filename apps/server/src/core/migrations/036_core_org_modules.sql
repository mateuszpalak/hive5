-- PLQ-636 (D86): per-org switch of optional server modules.
-- No row = the module is on (default: every module is on). Turning a module off keeps its data;
-- its migrations still run. Core modules are never stored here as off (the server refuses it).

CREATE TABLE IF NOT EXISTS org_modules (
  org_id     uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  module_id  text NOT NULL CHECK (module_id ~ '^[a-z][a-z0-9-]{1,48}$'),
  enabled    boolean NOT NULL,
  updated_by uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, module_id)
);
