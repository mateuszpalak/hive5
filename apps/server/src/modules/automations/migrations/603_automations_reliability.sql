-- Reliability (v2): schedule catch-up after downtime, polling triggers (integrations without a
-- public webhook URL), cross-channel de-duplication of integration events.

-- start of the period the scheduler is responsible for: created / (re-)enabled / trigger changed.
-- Missed ticks are only those after max(last_fired_slot, schedule_anchor).
ALTER TABLE automations ADD COLUMN schedule_anchor timestamptz;
UPDATE automations SET schedule_anchor = coalesce(last_fired_slot, created_at);
ALTER TABLE automations ALTER COLUMN schedule_anchor SET DEFAULT now();
ALTER TABLE automations ALTER COLUMN schedule_anchor SET NOT NULL;

ALTER TABLE automations DROP CONSTRAINT IF EXISTS automations_trigger_kind_check;
ALTER TABLE automations ADD CONSTRAINT automations_trigger_kind_check CHECK (trigger_kind IN ('schedule', 'webhook', 'event', 'poll'));
ALTER TABLE automation_runs DROP CONSTRAINT IF EXISTS automation_runs_trigger_kind_check;
ALTER TABLE automation_runs ADD CONSTRAINT automation_runs_trigger_kind_check CHECK (trigger_kind IN ('schedule', 'webhook', 'event', 'manual', 'poll'));

-- One row per polling job: `integration` scope = the app's events feed every webhook automation
-- of that source (as if delivered by a webhook); `automation` scope = a poll trigger of one automation.
CREATE TABLE automation_pollers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  scope            text NOT NULL CHECK (scope IN ('integration', 'automation')),
  source           text NOT NULL,
  poller           text NOT NULL,
  automation_id    uuid REFERENCES automations (id) ON DELETE CASCADE,
  enabled          boolean NOT NULL DEFAULT true,
  interval_seconds integer NOT NULL CHECK (interval_seconds BETWEEN 60 AND 604800),
  params           jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- opaque cursor returned by the plugin (since-timestamp, etag …); null = next poll is the baseline
  cursor           text,
  last_polled_at   timestamptz,
  next_poll_at     timestamptz NOT NULL DEFAULT now(),
  last_error       text,
  failures         integer NOT NULL DEFAULT 0,
  last_event_count integer NOT NULL DEFAULT 0,
  last_event_at    timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope = 'automation') = (automation_id IS NOT NULL))
);
CREATE UNIQUE INDEX automation_pollers_integration_uq ON automation_pollers (org_id, source, poller) WHERE scope = 'integration';
CREATE UNIQUE INDEX automation_pollers_automation_uq ON automation_pollers (automation_id) WHERE scope = 'automation';
CREATE INDEX automation_pollers_due_idx ON automation_pollers (next_poll_at) WHERE enabled;
CREATE TRIGGER automation_pollers_touch BEFORE UPDATE ON automation_pollers FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();

-- Integration events already delivered (webhook or poll), by their dedupe key. `channel` is the
-- app slug for integration-wide delivery or "automation:<id>" for a poll trigger.
CREATE TABLE automation_seen_events (
  org_id     uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  channel    text NOT NULL,
  item_key   text NOT NULL,
  via        text NOT NULL CHECK (via IN ('webhook', 'poll')),
  seen_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, channel, item_key)
);
CREATE INDEX automation_seen_events_age_idx ON automation_seen_events (seen_at);

-- Last webhook delivery per integration (status "webhook / polling" in the UI).
CREATE TABLE automation_integration_activity (
  org_id          uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  slug            text NOT NULL,
  last_webhook_at timestamptz,
  last_webhook_event text,
  webhook_count   integer NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, slug)
);
