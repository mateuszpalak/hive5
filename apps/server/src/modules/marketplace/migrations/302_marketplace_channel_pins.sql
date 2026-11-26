-- PLAN §15.1 p.10 — channels created from a channel template: which template (and variables) made
-- the channel, and the workflows / automations pinned in its header.

CREATE TABLE channel_template_instances (
  channel_id   uuid PRIMARY KEY REFERENCES chat_channels (id) ON DELETE CASCADE,
  org_id       uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  slug         text NOT NULL,
  version      text NOT NULL,
  source       text NOT NULL DEFAULT 'builtin' CHECK (source IN ('builtin', 'org')),
  variables    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX channel_template_instances_org_idx ON channel_template_instances (org_id, slug);

CREATE TABLE channel_pins (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  channel_id  uuid NOT NULL REFERENCES chat_channels (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('workflow', 'automation')),
  -- catalog slug of the pinned item
  slug        text NOT NULL,
  -- workflow definition / automation id in the org (null = not available when pinned)
  ref_id      uuid,
  label       text NOT NULL,
  position    integer NOT NULL DEFAULT 0,
  created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel_id, kind, slug)
);
CREATE INDEX channel_pins_channel_idx ON channel_pins (channel_id, position);
