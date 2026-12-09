-- PLQ-640 (D86): the channel document moves from the preview flag `channel-canvas` to the module
-- switch. An org whose admin switched the preview feature off for the whole org gets the canvas
-- module off, once; its documents are kept. An org that already has a canvas row in org_modules
-- keeps it. The org-level flag rows are then removed: the server no longer reads them.
-- Idempotent: running it again finds no `channel-canvas` flag rows.

INSERT INTO org_modules (org_id, module_id, enabled, updated_by, updated_at)
SELECT f.org_id, 'canvas', false, f.updated_by, f.updated_at
FROM org_feature_flags f
WHERE f.feature_id = 'channel-canvas' AND NOT f.enabled
ON CONFLICT (org_id, module_id) DO NOTHING;

DELETE FROM org_feature_flags WHERE feature_id = 'channel-canvas';
