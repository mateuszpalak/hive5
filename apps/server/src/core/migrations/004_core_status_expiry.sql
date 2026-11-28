-- F11: a person's status may clear itself („do końca dnia”, „1 h”, own time). NULL = until changed.
-- Expired statuses are masked when users are read (identity.ts), so nothing has to sweep them.
ALTER TABLE users ADD COLUMN IF NOT EXISTS status_expires_at timestamptz;
