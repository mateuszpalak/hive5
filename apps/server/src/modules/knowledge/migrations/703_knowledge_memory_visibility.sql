-- PLQ-414 „shared agent, the caller pays”: an agent's memory is shared with everyone who calls the
-- agent, but only memories written from now on. Everything that exists before this migration was
-- written in the owner's runs (owner-only access until now) and stays private to the agent's owner
-- (`owner`); the owner can share chosen ones with the team („Udostępnij zespołowi”).
-- New agent memories get `team` (set by the service); user memories are always `owner`.
ALTER TABLE knowledge_memories
  ADD COLUMN visibility text NOT NULL DEFAULT 'owner' CHECK (visibility IN ('owner', 'team'));
