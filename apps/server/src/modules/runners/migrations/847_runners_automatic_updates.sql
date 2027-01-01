ALTER TABLE runner_devices ADD COLUMN IF NOT EXISTS automatic_updates boolean NOT NULL DEFAULT false;
