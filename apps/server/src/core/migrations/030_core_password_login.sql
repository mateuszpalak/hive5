-- PLQ-523 (D50): e-mail + password login next to Google.
--
-- `password_hash` is a self-describing scrypt hash (`scrypt$N$r$p$salt$hash`, see
-- core/auth/passwords.ts); NULL means the account has no password and signs in with Google only.
-- Only the first-admin setup (POST /api/setup/admin) sets one today. Existing rows keep NULL:
-- nothing changes for accounts created before this migration.

ALTER TABLE users
  ADD COLUMN password_hash       text,
  ADD COLUMN password_changed_at timestamptz;
