-- D72: bubbles became the default chat layout with D70, but a person who saved the chat appearance
-- before kept `layout: 'flat'`. Until now the client saved every field on any change, so a stored
-- 'flat' is usually only the old W5 default written along with a text size or wallpaper, not a
-- choice. Every stored appearance without a `version` (the marker the client writes from D72 on)
-- whose layout is 'flat' moves to 'bubbles' and gets `version: 2`; its other fields stay. Bubbles,
-- other values and people without a stored appearance are untouched. Idempotent: a second run
-- finds no unversioned 'flat', and a 'flat' saved with the version (a choice) is never matched.

UPDATE user_settings
SET settings = jsonb_set(settings, '{chatAppearance}', (settings -> 'chatAppearance') || '{"layout": "bubbles", "version": 2}'::jsonb),
    updated_at = now()
WHERE jsonb_typeof(settings -> 'chatAppearance') = 'object'
  AND NOT (settings -> 'chatAppearance' ? 'version')
  AND settings -> 'chatAppearance' ->> 'layout' = 'flat';
