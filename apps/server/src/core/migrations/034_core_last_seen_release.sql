-- D77: "What's new" shows once per person per new app version, after sign-in, when the running
-- version is newer than `UserSettings.lastSeenRelease`. A person without the value is treated as
-- brand new: the client stamps the running version and shows nothing (first-run onboarding greets
-- them instead). People who already signed in before this migration used the app before "What's
-- new" existed (version 0.1.x), so they get `lastSeenRelease: "0.1.0"` and see the notes of every
-- newer version once. Their other settings stay; people who never signed in and a value already
-- stored are untouched. Idempotent: a second run finds no signed-in person without the value.

INSERT INTO user_settings (user_id, settings)
SELECT u.id, '{"lastSeenRelease": "0.1.0"}'::jsonb
FROM users u
WHERE u.last_login_at IS NOT NULL
ON CONFLICT (user_id) DO UPDATE
SET settings = user_settings.settings || '{"lastSeenRelease": "0.1.0"}'::jsonb,
    updated_at = now()
WHERE NOT (user_settings.settings ? 'lastSeenRelease');
