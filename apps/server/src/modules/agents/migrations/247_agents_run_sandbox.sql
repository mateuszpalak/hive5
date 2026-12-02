-- PLQ-556 (D53): the OS sandbox a run actually got on the server: 'bwrap' or 'none' (as reported by
-- Hive5 Core for the session; in-process Agent SDK runs are always 'none'). Device runs and every
-- existing run stay NULL (unknown); the run page treats an unknown server run as unsandboxed.
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS sandbox text;
