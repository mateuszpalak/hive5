-- PLQ-506: one-time runner pairing tokens for headless machines (a VPS installed with
-- https://hive5.run/runner.sh, later Settings → Devices → "Add VPS", PLQ-507). An admin mints a
-- token; the machine redeems it once for a device token. Only the HMAC of the token is stored.
CREATE TABLE runner_pairing_tokens (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  -- the admin who minted it; the paired device belongs to them
  created_by       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash       text NOT NULL UNIQUE,
  scope            text NOT NULL DEFAULT 'runner' CHECK (scope IN ('runner')),
  -- device name to use instead of the one the machine sends
  name             text,
  my_device        boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  used_at          timestamptz,
  used_ip          text,
  device_id        uuid REFERENCES runner_devices (id) ON DELETE SET NULL,
  revoked_at       timestamptz
);
CREATE INDEX runner_pairing_tokens_org_idx ON runner_pairing_tokens (org_id, created_at DESC);
