-- PLQ-883 (D154): an automation runs on its owner's account, so only the owner turns it on.
-- automation_runs.owner_id: whose authority the run used; only that person reads its output, also
-- after the automation gets another owner. Existing runs: the automation's current owner, who can
-- already read them.
ALTER TABLE automation_runs ADD COLUMN IF NOT EXISTS owner_id uuid;
UPDATE automation_runs r SET owner_id = a.owner_id
FROM automations a WHERE a.id = r.automation_id AND r.owner_id IS NULL;

-- Existing automations: one that somebody else created or changed for its owner, and that the owner
-- has not saved or switched since, is turned off until the owner turns it on. Every other row keeps
-- its state. Idempotent: turning it on is a later change by the owner.
UPDATE automations a SET enabled = false
WHERE a.enabled AND EXISTS (
  SELECT 1 FROM audit_log other
  WHERE other.org_id = a.org_id AND other.target = a.id::text AND other.actor_kind = 'user' AND other.actor_id <> a.owner_id
    AND (other.action = 'automations.created'
      OR (other.action = 'automations.updated' AND other.data->'fields' ?| ARRAY['ownerId', 'trigger', 'actions', 'projectId', 'dedupeKey', 'runWhere']))
    AND NOT EXISTS (
      SELECT 1 FROM audit_log own
      WHERE own.org_id = a.org_id AND own.target = a.id::text AND own.actor_id = a.owner_id
        AND own.action IN ('automations.created', 'automations.updated') AND own.created_at > other.created_at
    )
);
