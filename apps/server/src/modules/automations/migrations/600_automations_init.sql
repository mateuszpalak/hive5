-- Automations / routines (PLAN §9). Owned by the automations module.

CREATE TABLE automations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  project_id      uuid REFERENCES projects (id) ON DELETE SET NULL,
  name            text NOT NULL,
  description     text NOT NULL DEFAULT '',
  enabled         boolean NOT NULL DEFAULT true,
  trigger         jsonb NOT NULL,
  -- denormalised trigger fields for fast matching
  trigger_kind    text NOT NULL CHECK (trigger_kind IN ('schedule', 'webhook', 'event')),
  trigger_source  text,
  trigger_event   text,
  actions         jsonb NOT NULL DEFAULT '[]'::jsonb,
  dedupe_key      text NOT NULL DEFAULT '',
  -- user on whose behalf actions run (their Claude account, permissions)
  owner_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  catalog_slug    text,
  last_run_at     timestamptz,
  last_status     text,
  -- minute slot of the last scheduled fire (claimed atomically → no double runs)
  last_fired_slot timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX automations_org_idx ON automations (org_id, created_at DESC);
CREATE INDEX automations_match_idx ON automations (trigger_kind, trigger_event) WHERE enabled;
CREATE TRIGGER automations_touch BEFORE UPDATE ON automations FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

CREATE TABLE automation_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  automation_id   uuid NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  org_id          uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  status          text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'no_changes')),
  trigger_kind    text NOT NULL CHECK (trigger_kind IN ('schedule', 'webhook', 'event', 'manual')),
  trigger_event   text,
  trigger_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key      text,
  steps           jsonb NOT NULL DEFAULT '[]'::jsonb,
  output          jsonb,
  error           text,
  -- consecutive "no changes" runs collapse into one row
  repeat_count    integer NOT NULL DEFAULT 1,
  last_repeat_at  timestamptz,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);
CREATE INDEX automation_runs_automation_idx ON automation_runs (automation_id, started_at DESC);
CREATE INDEX automation_runs_dedupe_idx ON automation_runs (automation_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX automation_runs_running_idx ON automation_runs (status) WHERE status = 'running';

-- Settings of app integrations (GitHub, Sentry …) per org. Secret fields are AES-256-GCM
-- encrypted (key derived from SESSION_SECRET) and never returned by the API.
CREATE TABLE automation_integrations (
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  slug        text NOT NULL,
  enabled     boolean NOT NULL DEFAULT true,
  settings    jsonb NOT NULL DEFAULT '{}'::jsonb,
  secrets     text,
  updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, slug)
);
CREATE TRIGGER automation_integrations_touch BEFORE UPDATE ON automation_integrations FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();
