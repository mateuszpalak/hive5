-- Runners module (PLAN §4a): devices that execute agent runs locally (desktop app runner).
CREATE TABLE runner_devices (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  owner_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name           text NOT NULL,
  os             text NOT NULL DEFAULT '',
  token_hash     text NOT NULL UNIQUE,
  runner_version text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_seen_at   timestamptz,
  revoked_at     timestamptz
);
CREATE INDEX runner_devices_owner_idx ON runner_devices (org_id, owner_id) WHERE revoked_at IS NULL;

-- the owner may let other people (and agents acting for them) run on the device
CREATE TABLE runner_device_shares (
  device_id  uuid NOT NULL REFERENCES runner_devices (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, user_id)
);
