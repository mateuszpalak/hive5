-- PLQ-576 (D60): the provider logins a device reports about itself (`device.providers`, feature
-- `provider_status`). The server keeps no provider login of its own; "has an account" for a payer
-- is answered from these reports.
--   {"claude": {"loggedIn": true, "email": "a@b.c", "plan": "max", "checkedAt": "2026-12-03T20:00:00Z"}}
-- NULL = the device never reported (a Hive5 app older than PLQ-576). Existing rows stay NULL;
-- nothing is rewritten. Idempotent.
ALTER TABLE runner_devices ADD COLUMN IF NOT EXISTS provider_logins jsonb;
