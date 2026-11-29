-- PLQ-434 „Reguły zatrzymania”: an organisation's own stop rules, on top of the built-in ones in
-- packages/contracts/src/stop-rules.ts (which can't be switched off). A tool call matching any of
-- them always waits for a person: no „Zawsze pozwalaj” rule and no „pełny dostęp” mode allows it.
-- project_id NULL = the whole organisation. Removed rules are kept for the audit trail.
CREATE TABLE agent_stop_rules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  project_id  uuid REFERENCES projects (id) ON DELETE CASCADE,
  label       text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
  pattern     text NOT NULL CHECK (length(pattern) BETWEEN 1 AND 300),
  description text CHECK (description IS NULL OR length(description) <= 500),
  created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz,
  revoked_by  uuid REFERENCES users (id) ON DELETE SET NULL
);

CREATE INDEX agent_stop_rules_org_idx ON agent_stop_rules (org_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX agent_stop_rules_unique_idx ON agent_stop_rules (
  org_id,
  COALESCE(project_id, '00000000-0000-0000-0000-000000000000'::uuid),
  pattern
) WHERE revoked_at IS NULL;

-- the stop rule a tool approval hit ({id, label, description, builtin}), shown on the card
ALTER TABLE agent_approvals ADD COLUMN stop_rule jsonb;
