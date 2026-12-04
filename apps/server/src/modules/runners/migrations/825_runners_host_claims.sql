-- PLQ-590 (D64 2b, extends D48): the host runner server.sh sets up at install time, unpaired.
-- The host secret never reaches the database: the server knows only its SHA-256
-- (HIVE_HOST_RUNNER_SECRET_HASH in .env). A row exists once the first admin claimed the host
-- runner or an admin removed it; an unclaimed host runner has no row and no device.
CREATE TABLE runner_host_claims (
  -- SHA-256 (hex) of the host secret: one row per secret, so a claim or a removal happens once
  secret_hash      text PRIMARY KEY,
  org_id           uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  status           text NOT NULL CHECK (status IN ('claimed', 'delivered', 'removed')),
  -- the admin who claimed (the device's owner) or removed it
  decided_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at       timestamptz NOT NULL DEFAULT now(),
  -- the one-time pairing token minted for the claimant (runner_pairing_tokens, D48)
  pairing_token_id uuid REFERENCES runner_pairing_tokens (id) ON DELETE SET NULL,
  -- that token, AES-GCM sealed, kept only until the host runner picked it up once
  token_enc        text,
  -- what the runner said about itself when it was claimed
  name             text,
  os               text,
  runner_version   text
);
CREATE INDEX runner_host_claims_org_idx ON runner_host_claims (org_id);
