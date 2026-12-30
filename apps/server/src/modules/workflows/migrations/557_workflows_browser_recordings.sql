ALTER TABLE workflow_browser_checks ADD COLUMN recording jsonb CHECK (recording IS NULL OR jsonb_typeof(recording) = 'object');
