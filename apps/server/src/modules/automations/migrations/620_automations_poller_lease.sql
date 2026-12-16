ALTER TABLE automation_pollers ADD COLUMN IF NOT EXISTS leased_until timestamptz;
