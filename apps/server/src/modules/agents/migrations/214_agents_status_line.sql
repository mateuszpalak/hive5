-- F11: the agent's one-line status („🔍 Przeglądam PR #42”) set by the hive tool `set_status`.
-- Without an expiry it belongs to the run that set it (line_run_id) and is cleared when that run
-- ends; with an expiry it stays until then. Expired lines are masked when agents are read.
ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS line_emoji      text CHECK (line_emoji IS NULL OR char_length(line_emoji) <= 16),
  ADD COLUMN IF NOT EXISTS line_text       text CHECK (line_text IS NULL OR char_length(line_text) <= 80),
  ADD COLUMN IF NOT EXISTS line_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS line_set_at     timestamptz,
  ADD COLUMN IF NOT EXISTS line_run_id     uuid;
