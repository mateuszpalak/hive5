-- PLQ-573 (D60): a handoff executor's default runner is their own devices (`my-device`), not the
-- server. Existing rows keep their value: a stored `server` still means the server while the
-- transitional server mode (HIVE_SERVER_AGENTS) is on and means "no choice" once it is off
-- (agents/runner.ts). Idempotent.
ALTER TABLE team_settings ALTER COLUMN default_runner SET DEFAULT 'my-device';
