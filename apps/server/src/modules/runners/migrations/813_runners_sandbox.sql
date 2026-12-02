-- PLQ-554 (D53): the sandbox settings of a device, set by its owner: the switch and the extra paths
-- the sandboxed agent may see.
--   {"enabled": true, "paths": [{"path": "~/datasets", "access": "read"}]}
-- NULL = the default: the sandbox is on, no extra paths. Existing rows stay NULL (on by default, as
-- D53 decides for desktop runners); nothing is rewritten. Idempotent.
ALTER TABLE runner_devices ADD COLUMN IF NOT EXISTS sandbox jsonb;
