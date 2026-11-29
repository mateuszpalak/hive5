-- PLQ-430 autonomy levels Ask / Auto / Full (packages/contracts/src/autonomy.ts, D32).
-- One row per scope (org / project / agent / channel / automation / run) and person: `user_id`
-- NULL is an admin's value for everyone at that scope, otherwise the person's own value for their
-- own runs. No row = inherit from the next wider scope; nothing anywhere = Ask. `scope_id` points
-- to rows of different modules (channels, automations, runs), so it carries no foreign key.
CREATE TABLE agent_autonomy_levels (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id    uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  scope     text NOT NULL CHECK (scope IN ('org', 'project', 'agent', 'channel', 'automation', 'run')),
  scope_id  uuid NOT NULL,
  user_id   uuid REFERENCES users (id) ON DELETE CASCADE,
  level     text NOT NULL CHECK (level IN ('ask', 'auto', 'full')),
  set_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  set_at    timestamptz NOT NULL DEFAULT now(),
  -- no org-wide Full
  CHECK (scope <> 'org' OR level <> 'full'),
  -- an org value is the org itself
  CHECK (scope <> 'org' OR scope_id = org_id),
  -- automations and single runs: only an admin's value (an automation) or the run's own (a run)
  CHECK (scope NOT IN ('automation', 'run') OR user_id IS NULL)
);

CREATE UNIQUE INDEX agent_autonomy_levels_unique_idx ON agent_autonomy_levels (org_id, scope, scope_id, COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX agent_autonomy_levels_scope_idx ON agent_autonomy_levels (scope_id);

-- the audit trail: a tool call allowed by a level is an approval row decided by it (status
-- 'approved', decided_by NULL, rule_id NULL) with the level and where it came from
ALTER TABLE agent_approvals
  ADD COLUMN autonomy_level text CHECK (autonomy_level IS NULL OR autonomy_level IN ('auto', 'full')),
  ADD COLUMN autonomy_source text CHECK (autonomy_source IS NULL OR char_length(autonomy_source) <= 300);
CREATE INDEX agent_approvals_auto_decided_idx ON agent_approvals (acting_user_id, decided_at DESC) WHERE rule_id IS NOT NULL OR autonomy_level IS NOT NULL;
