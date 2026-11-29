-- PLQ-436: „Kontynuuj” after a restart. A run interrupted by a hive-server / Hive5 Core / device
-- restart no longer resumes by itself (nor fails right away): it waits in `blocked` with a pause of
-- reason `restart` (window_id 'restart', used_percent 0) until a person continues or cancels it.
-- Existing pauses are limit pauses (default 'limit').
ALTER TABLE agent_run_pauses ADD COLUMN IF NOT EXISTS reason text NOT NULL DEFAULT 'limit' CHECK (reason IN ('limit', 'restart'));
