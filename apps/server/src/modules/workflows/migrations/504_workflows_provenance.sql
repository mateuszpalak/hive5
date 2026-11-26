-- v3 (PLAN §15.1 p.3b): why a workflow run started — RunProvenance
-- { kind: user|schedule|webhook|event|agent|workflow, actorId?, sourceId?, onBehalfOfOwner }.
-- Null for runs recorded before v3.
ALTER TABLE workflow_runs ADD COLUMN provenance jsonb;
