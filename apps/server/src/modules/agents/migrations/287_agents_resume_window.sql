-- PLQ-617 (D67 b1 c1): the resume window of a device run. `resume_window_ms` is the payer's window
-- (1 h / 24 h / 7 days), recorded only when the run went to a device that keeps its session folder
-- (runner feature `resume_window`); NULL = no window (older devices, server runs, every run before
-- this migration), so existing rows keep today's behaviour. `resume_released_at` is set by "End"
-- or when a same-session continuation takes the session over. Idempotent; no data is changed.
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS resume_window_ms integer;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS resume_released_at timestamptz;
