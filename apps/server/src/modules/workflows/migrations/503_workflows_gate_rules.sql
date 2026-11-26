-- v3 (PLAN §15.1 p.3a, p.12): gate rules card.
-- Org / project defaults (admins, Ustawienia → Reguły bramek); a gate snapshots the levels when
-- it opens, so a run keeps the rules it started with.
CREATE TABLE workflow_gate_rules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  -- null = organization defaults
  project_id  uuid REFERENCES projects(id) ON DELETE CASCADE,
  -- GateRuleSet: { minApprovals?, requiredRoles?, requiredUserIds?, requiredChecks?, requiredArtifacts?, independentReview? }
  rules       jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX workflow_gate_rules_org ON workflow_gate_rules (org_id) WHERE project_id IS NULL;
CREATE UNIQUE INDEX workflow_gate_rules_project ON workflow_gate_rules (org_id, project_id) WHERE project_id IS NOT NULL;
CREATE TRIGGER workflow_gate_rules_touch BEFORE UPDATE ON workflow_gate_rules FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

-- { org: GateRuleSet | null, project: GateRuleSet | null, workflow: GateRuleSet } at gate open
ALTER TABLE workflow_approvals ADD COLUMN rule_levels jsonb;
-- criteria checklist: [{ id, label, checkedBy, checkedAt }]
ALTER TABLE workflow_approvals ADD COLUMN checklist jsonb NOT NULL DEFAULT '[]'::jsonb;
-- decisions of agents (never counted): [{ agentId, agentName, ownerId, decision, comment, at }]
ALTER TABLE workflow_approvals ADD COLUMN agent_opinions jsonb NOT NULL DEFAULT '[]'::jsonb;
-- last evaluated rules card (GateCard)
ALTER TABLE workflow_approvals ADD COLUMN card jsonb;
-- commit / PR whose CI checks the gate requires: { repo, ref, pullNumber }
ALTER TABLE workflow_approvals ADD COLUMN ci_target jsonb;
-- people besides approver_ids who may decide (required people / roles of the rule levels)
ALTER TABLE workflow_approvals ADD COLUMN decider_ids uuid[] NOT NULL DEFAULT '{}';
CREATE INDEX workflow_approvals_deciders ON workflow_approvals USING gin (decider_ids);
