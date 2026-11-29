-- PLQ-428 „Zawsze pozwalaj na…”: persistent permission rules created by a person from a tool
-- approval. A rule auto-allows later tool calls of the same narrow shape (see
-- packages/contracts/src/permission-rules.ts) for one agent in one project (agent_id set) or for
-- every agent of a project (agent_id NULL), and only for the runs of `applies_to_user_id`
-- (NULL = everyone; only an admin creates such a rule). Revoked rules are kept for the audit trail.
CREATE TABLE agent_permission_rules (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  -- NULL: runs without a project (only for an agent-scoped rule)
  project_id         uuid REFERENCES projects (id) ON DELETE CASCADE,
  -- NULL: every agent of the project
  agent_id           uuid REFERENCES agents (id) ON DELETE CASCADE,
  applies_to_user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  kind               text NOT NULL CHECK (kind IN ('bash_exact', 'bash_prefix', 'edit_path', 'write_path', 'mcp_tool', 'web_domain')),
  pattern            text NOT NULL CHECK (length(pattern) BETWEEN 1 AND 2000),
  created_by         uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  source_approval_id uuid REFERENCES agent_approvals (id) ON DELETE SET NULL,
  revoked_at         timestamptz,
  revoked_by         uuid REFERENCES users (id) ON DELETE SET NULL,
  use_count          integer NOT NULL DEFAULT 0,
  last_used_at       timestamptz,
  CHECK (agent_id IS NOT NULL OR project_id IS NOT NULL)
);

CREATE INDEX agent_permission_rules_lookup_idx ON agent_permission_rules (org_id, project_id) WHERE revoked_at IS NULL;
CREATE INDEX agent_permission_rules_agent_idx ON agent_permission_rules (agent_id) WHERE revoked_at IS NULL;
-- one active rule per scope + shape (creating it again returns the existing one)
CREATE UNIQUE INDEX agent_permission_rules_unique_idx ON agent_permission_rules (
  org_id,
  COALESCE(project_id, '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE(agent_id, '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE(applies_to_user_id, '00000000-0000-0000-0000-000000000000'::uuid),
  kind,
  pattern
) WHERE revoked_at IS NULL;

-- the audit trail: a tool call allowed by a rule is an approval row decided by that rule
-- (status 'approved', decided_by NULL)
ALTER TABLE agent_approvals ADD COLUMN rule_id uuid REFERENCES agent_permission_rules (id) ON DELETE SET NULL;
CREATE INDEX agent_approvals_rule_idx ON agent_approvals (rule_id) WHERE rule_id IS NOT NULL;
