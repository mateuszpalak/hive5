-- Marketplace (PLAN §6): per-org installations of catalog items and org-local (user-created) items.

CREATE TABLE installations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('agent', 'skill', 'app', 'workflow', 'automation', 'guideline', 'provider')),
  slug         text NOT NULL,
  version      text NOT NULL,
  -- where the installed version comes from: built-in catalog/plugins or the org's own marketplace
  source       text NOT NULL DEFAULT 'builtin' CHECK (source IN ('builtin', 'org')),
  -- content hash of the installed version (integrity / audit)
  sha256       text NOT NULL DEFAULT '',
  enabled      boolean NOT NULL DEFAULT true,
  -- app/provider settings; secret fields are stored as {"$enc": "..."} (AES-256-GCM)
  settings     jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- false = pulled in only as a dependency (removed automatically once nothing needs it)
  explicit     boolean NOT NULL DEFAULT true,
  installed_by uuid REFERENCES users (id) ON DELETE SET NULL,
  installed_at timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, kind, slug)
);
CREATE INDEX installations_org_idx ON installations (org_id, kind);
CREATE TRIGGER installations_touch BEFORE UPDATE ON installations FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

-- Items created by users of an org (skills, guidelines, agents, workflows, automations).
-- Every (slug, version) row is immutable once published; at most one draft per item.
CREATE TABLE marketplace_org_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('agent', 'skill', 'workflow', 'automation', 'guideline')),
  slug         text NOT NULL,
  version      text NOT NULL,
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  name         text NOT NULL,
  description  text NOT NULL DEFAULT '',
  -- full manifest.json (validated with @hive/plugin-sdk manifestSchema)
  manifest     jsonb NOT NULL,
  -- content files: { "SKILL.md": "...", ... } (manifest.json excluded)
  files        jsonb NOT NULL DEFAULT '{}'::jsonb,
  sha256       text NOT NULL DEFAULT '',
  created_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  search       tsvector GENERATED ALWAYS AS (to_tsvector('hive', coalesce(name, '') || ' ' || coalesce(description, '') || ' ' || slug)) STORED,
  UNIQUE (org_id, kind, slug, version)
);
CREATE UNIQUE INDEX marketplace_org_items_one_draft ON marketplace_org_items (org_id, kind, slug) WHERE status = 'draft';
CREATE INDEX marketplace_org_items_org_idx ON marketplace_org_items (org_id, kind, slug);
CREATE INDEX marketplace_org_items_search_idx ON marketplace_org_items USING gin (search);
CREATE TRIGGER marketplace_org_items_touch BEFORE UPDATE ON marketplace_org_items FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();
