-- PLAN §15.1 p.7: org-level server flags of preview features (preview-features.json).
-- No row = the feature is allowed in the org; per-user toggles live in user_settings.settings.previewFeatures.

CREATE TABLE org_feature_flags (
  org_id     uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  feature_id text NOT NULL CHECK (feature_id ~ '^[a-z][a-z0-9-]{1,48}$'),
  enabled    boolean NOT NULL,
  updated_by uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, feature_id)
);
