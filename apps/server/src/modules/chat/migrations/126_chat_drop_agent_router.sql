-- D79: the opt-in router for channel messages without an @mention (idea F3, migration 117) is
-- removed. Agents answer in channels only when someone @mentions them.
--
-- Existing data: every channel's router setting (`chat_channels.agent_router`) and the router's
-- decision log (`chat_router_decisions`) are deleted. Agent replies the router started stay in the
-- conversations as ordinary messages (their `metadata.routed` is no longer shown). Idempotent.

DROP TABLE IF EXISTS chat_router_decisions;
ALTER TABLE chat_channels DROP COLUMN IF EXISTS agent_router;
