CREATE TABLE webhook_deliveries (
  org_id     uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  app        text NOT NULL,
  body_hash  text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (org_id, app, body_hash)
);
CREATE INDEX webhook_deliveries_expires_idx ON webhook_deliveries (expires_at);
