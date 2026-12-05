-- D76: the first-run onboarding is shown to a person until `settings.onboardingFlow.completedAt` is
-- set. Every account that exists when this migration runs predates the onboarding and already uses
-- Hive5, so it is marked as done (`existing: true`) and never sees the flow; a person can still open it
-- from Settings ("Run the setup again"). An account without a settings row gets one. A stored
-- `onboardingFlow` is left as it is. Only accounts created after this migration see the flow.
-- Idempotent: a second run finds every existing account already marked.
-- `UserSettings.onboarding` (the Dashboard's "First steps" bar, per org) is a different key and is untouched.

INSERT INTO user_settings (user_id, settings)
SELECT u.id, jsonb_build_object('onboardingFlow', jsonb_build_object('version', 1, 'completedAt', to_jsonb(now()), 'existing', true))
FROM users u
WHERE NOT EXISTS (SELECT 1 FROM user_settings s WHERE s.user_id = u.id);

UPDATE user_settings
SET settings = settings || jsonb_build_object('onboardingFlow', jsonb_build_object('version', 1, 'completedAt', to_jsonb(now()), 'existing', true)),
    updated_at = now()
WHERE jsonb_typeof(settings) = 'object' AND NOT (settings ? 'onboardingFlow');
