-- PLQ-573 (D60, d1): a person's preferred device in an org. A run without a device choice goes
-- there when it is online, else to any other of the person's online devices. Only the owner's
-- own device can be preferred (checked by the route). Removing the device removes the preference.
CREATE TABLE IF NOT EXISTS runner_preferred_devices (
  org_id     uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  device_id  uuid NOT NULL REFERENCES runner_devices (id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
