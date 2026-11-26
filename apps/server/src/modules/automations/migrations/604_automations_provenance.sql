-- v3 (PLAN §15.1 p.3b): why an automation run started — RunProvenance
-- { kind: user|schedule|webhook|event|agent|workflow, actorId?, sourceId?, onBehalfOfOwner }.
-- Null for runs recorded before v3.
ALTER TABLE automation_runs ADD COLUMN provenance jsonb;
