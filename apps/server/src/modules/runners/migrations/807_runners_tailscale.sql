-- PLQ-532 (D51): an org's Tailscale integration for Settings → Devices → "Add VPS" (PLQ-507).
-- Opt-in: no row = not connected. The OAuth client secret or API key is sealed (AES-256-GCM, key
-- derived from SESSION_SECRET) in `secret_enc` and never leaves the server. One row per org.
CREATE TABLE runner_tailscale_integrations (
  org_id       uuid NOT NULL PRIMARY KEY REFERENCES orgs (id) ON DELETE CASCADE,
  auth_kind    text NOT NULL CHECK (auth_kind IN ('oauth', 'api_key')),
  tailnet      text NOT NULL DEFAULT '-',
  secret_enc   text NOT NULL,
  -- scopes the OAuth token reported when it was connected (empty when unknown or for an API key)
  scopes       text[] NOT NULL DEFAULT '{}',
  -- the admin allowed one-time auth keys for new runners
  auth_keys    boolean NOT NULL DEFAULT false,
  connected_by uuid REFERENCES users (id) ON DELETE SET NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  verified_at  timestamptz
);
