-- PLQ-868 (D152): someone who is not the agent's owner may only suggest a change of a team memory.
-- Such a suggestion is an owner-only row that names the memory it is about and what to do with it;
-- the change happens when the owner accepts it.
--
-- Existing rows: both columns stay NULL; no visibility changes. Deleting the memory drops its suggestions.
ALTER TABLE knowledge_memories ADD COLUMN IF NOT EXISTS change_kind text CHECK (change_kind IN ('edit', 'remove'));
ALTER TABLE knowledge_memories ADD COLUMN IF NOT EXISTS change_memory_id uuid REFERENCES knowledge_memories (id) ON DELETE CASCADE;

ALTER TABLE knowledge_memories DROP CONSTRAINT IF EXISTS knowledge_memories_change_check;
ALTER TABLE knowledge_memories ADD CONSTRAINT knowledge_memories_change_check
  CHECK ((change_kind IS NULL) = (change_memory_id IS NULL));

CREATE INDEX IF NOT EXISTS knowledge_memories_change_idx ON knowledge_memories (change_memory_id) WHERE change_memory_id IS NOT NULL;
