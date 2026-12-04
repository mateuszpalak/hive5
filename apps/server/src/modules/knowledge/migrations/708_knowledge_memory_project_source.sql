-- PLQ-610 (D66, amends D10): an agent memory remembers the project and the run it came from, and a
-- memory an agent wants to keep from a private conversation (DM / group DM) waits for the person
-- who asked ("Save for the team" / "Keep personal") instead of going straight to the team.
--
-- Existing rows: project_id, source_run_id and pending_user_id stay NULL; no visibility changes.
-- project_id and source_run_id are plain uuids (projects and runs may be deleted; a memory stays).
-- pending_user_id is set only while visibility = 'pending'.
ALTER TABLE knowledge_memories ADD COLUMN IF NOT EXISTS project_id uuid;
ALTER TABLE knowledge_memories ADD COLUMN IF NOT EXISTS source_run_id uuid;
ALTER TABLE knowledge_memories ADD COLUMN IF NOT EXISTS pending_user_id uuid REFERENCES users (id) ON DELETE CASCADE;

ALTER TABLE knowledge_memories DROP CONSTRAINT IF EXISTS knowledge_memories_visibility_check;
ALTER TABLE knowledge_memories ADD CONSTRAINT knowledge_memories_visibility_check
  CHECK (visibility IN ('owner', 'team', 'pending'));
ALTER TABLE knowledge_memories DROP CONSTRAINT IF EXISTS knowledge_memories_pending_user_check;
ALTER TABLE knowledge_memories ADD CONSTRAINT knowledge_memories_pending_user_check
  CHECK ((visibility = 'pending') = (pending_user_id IS NOT NULL));

CREATE INDEX IF NOT EXISTS knowledge_memories_pending_idx ON knowledge_memories (org_id, pending_user_id) WHERE pending_user_id IS NOT NULL;
