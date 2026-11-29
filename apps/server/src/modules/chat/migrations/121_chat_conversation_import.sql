-- PLQ-436: a DM tab can hold a conversation imported from Claude Code CLI on the user's device.
-- `import_meta` (contracts `ChatConversationImport`): source, deviceId, Claude sessionId, title,
-- projectPath, gitBranch, importedBy, importedAt, messageCount, imported, truncated, continuedAt.
-- NULL = a normal tab; existing rows stay NULL (nothing is backfilled).
ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS import_meta jsonb;
