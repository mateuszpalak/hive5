-- PLQ-460 (D36 step 10/10): the top bar is the only project context. The dashboard's own project
-- filter (`user_settings.settings.dashboard.projectId`, unused since PLQ-441) is removed from the
-- stored settings; the server also drops it from every later settings write (identity.ts).
-- Other `dashboard` keys (widgets, recapSeenAt, askAgentId, askStay) stay. Idempotent: a second
-- run finds no row with the key.

UPDATE user_settings
SET settings = settings #- '{dashboard,projectId}', updated_at = now()
WHERE jsonb_typeof(settings -> 'dashboard') = 'object'
  AND settings -> 'dashboard' ? 'projectId';
