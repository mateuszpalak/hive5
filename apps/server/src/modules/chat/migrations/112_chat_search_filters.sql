-- Search operators (from:, in:, has:, is:, before:/after:/on:). A filter-only search (no words)
-- walks the readable messages of the org newest first; authors, links and task confirmations
-- get their own (partial) indexes so `from:` / `has:link` / `has:zadanie` stay index scans.
-- Attachments (`has:plik|obraz`) use chat_attachments_message_idx, mentions the existing GIN.
CREATE INDEX IF NOT EXISTS chat_messages_org_created_idx ON chat_messages (org_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS chat_messages_author_idx ON chat_messages (author_kind, author_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS chat_messages_links_idx ON chat_messages (org_id, created_at DESC) WHERE deleted_at IS NULL AND body ~* 'https?://';
CREATE INDEX IF NOT EXISTS chat_messages_task_created_idx ON chat_messages (thread_id) WHERE (metadata ->> 'kind') = 'task_created';
