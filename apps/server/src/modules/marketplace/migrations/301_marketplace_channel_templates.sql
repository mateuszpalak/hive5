-- PLAN §15.1 p.10 — marketplace kind `channel-template` (catalog/channel-templates/<slug>/<version>).

ALTER TABLE installations DROP CONSTRAINT IF EXISTS installations_kind_check;
ALTER TABLE installations ADD CONSTRAINT installations_kind_check
  CHECK (kind IN ('agent', 'skill', 'app', 'workflow', 'automation', 'guideline', 'provider', 'channel-template'));

ALTER TABLE marketplace_org_items DROP CONSTRAINT IF EXISTS marketplace_org_items_kind_check;
ALTER TABLE marketplace_org_items ADD CONSTRAINT marketplace_org_items_kind_check
  CHECK (kind IN ('agent', 'skill', 'workflow', 'automation', 'guideline', 'channel-template'));
