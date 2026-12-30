ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_hidden boolean NOT NULL DEFAULT false;
