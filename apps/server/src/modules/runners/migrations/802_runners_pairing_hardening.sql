-- Pairing confirmation shows where a request came from; a device paired through a link is not
-- the `my-device` target until its owner says so (a stranger's machine must never receive runs).
ALTER TABLE runner_pairings ADD COLUMN IF NOT EXISTS requester_ip text;
ALTER TABLE runner_pairings ADD COLUMN IF NOT EXISTS requester_agent text;
ALTER TABLE runner_devices ADD COLUMN IF NOT EXISTS my_device boolean NOT NULL DEFAULT true;
