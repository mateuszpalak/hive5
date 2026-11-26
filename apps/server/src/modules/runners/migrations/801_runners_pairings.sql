-- docs/HIVE-CORE.md §10.2: device-code pairing of runners (headless `hive-core pair`, and the
-- desktop app's "Sparuj to urządzenie" which the logged-in user confirms in the app).
CREATE TABLE runner_pairings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_code       text NOT NULL UNIQUE,
  poll_token_hash text NOT NULL,
  name            text NOT NULL,
  os              text NOT NULL DEFAULT '',
  runner_version  text,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'expired', 'delivered')),
  -- who approved / denied, and the device created on approval
  decided_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  org_id          uuid REFERENCES orgs (id) ON DELETE CASCADE,
  device_id       uuid REFERENCES runner_devices (id) ON DELETE CASCADE,
  -- device token, AES-GCM encrypted, kept only until the runner polled it once
  token_enc       text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  decided_at      timestamptz
);
CREATE INDEX runner_pairings_expires_idx ON runner_pairings (expires_at);
