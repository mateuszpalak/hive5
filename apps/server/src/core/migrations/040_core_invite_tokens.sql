-- PLQ-858 (D150): every invite carries a random single-use token; only its SHA-256 is stored.
--
-- A password sign-up needs the token from the invite link, because a password form does not prove
-- that the person owns the invited mailbox. Existing invites keep NULL: they still work through
-- Google, and an admin sends them again to get a link that works with a password.

ALTER TABLE org_invites ADD COLUMN token_hash text;
CREATE UNIQUE INDEX org_invites_token_hash_key ON org_invites (token_hash) WHERE token_hash IS NOT NULL;
