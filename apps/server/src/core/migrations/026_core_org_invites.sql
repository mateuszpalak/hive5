-- PLQ-477: invitations to an org from Settings, Members, and removed members.
--
-- An invite lets one e-mail sign in even without an entry in HIVE_ALLOWED_EMAILS /
-- HIVE_ALLOWED_DOMAINS, and makes that person join this org with the invited role. `status` is
-- what a person did with it; an invite past `expires_at` that is still `pending` reads as expired
-- (no sweep needed). At most one pending invite per org and e-mail.
--
-- org_member_removals remembers who an admin removed, so the allowlist fallback ("join the oldest
-- org") does not silently add them back on their next login. A new accepted invite clears it.

CREATE TABLE org_invites (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  email       text NOT NULL CHECK (email = lower(email) AND email LIKE '%_@_%'),
  role        text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked')),
  invited_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_by uuid REFERENCES users (id) ON DELETE SET NULL,
  revoked_at  timestamptz,
  revoked_by  uuid REFERENCES users (id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX org_invites_pending_key ON org_invites (org_id, email) WHERE status = 'pending';
CREATE INDEX org_invites_email_idx ON org_invites (email) WHERE status = 'pending';

CREATE TABLE org_member_removals (
  org_id     uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  removed_by uuid REFERENCES users (id) ON DELETE SET NULL,
  removed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
