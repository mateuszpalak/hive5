-- A private conversation is identified by its members (`dm_key`). Until now an agent @mentioned in
-- a DM / group DM it was not part of became a member of it, while the conversation kept its old
-- `dm_key` (and a 1:1 stayed `kind = 'dm'` with three members). „Napisz wiadomość” to the original
-- agent / person then found that conversation by the old key, so a real 1:1 could not be opened
-- any more. Mentioned agents now answer such a turn as guests and never join (agent-runner.ts).
--
-- Repair of existing data — nothing is deleted or moved, history and tabs stay where they are:
-- every DM / group DM with agent members that are not part of its `dm_key` (they can only have
-- joined through such a mention) becomes what it already looks like — a group DM of its key's
-- members plus those agents, under that set's key. The old key is freed, so the next
-- „Napisz wiadomość” / POST /dms creates a fresh 1:1. If a conversation with the new member set
-- already exists (another repaired one included), the repaired one gets a key no lookup produces
-- (`<key>#<channel id>`), so it stays reachable from the sidebar without taking over the other.
DO $$
DECLARE
  r record;
  new_key text;
BEGIN
  FOR r IN
    SELECT c.id, c.org_id, c.dm_key,
           array_agg(DISTINCT 'agent:' || lower(cm.member_id::text)) AS extra
    FROM chat_channels c
    JOIN chat_channel_members cm ON cm.channel_id = c.id AND cm.member_kind = 'agent'
    WHERE c.kind IN ('dm', 'group_dm') AND c.dm_key IS NOT NULL
      AND NOT ('agent:' || lower(cm.member_id::text)) = ANY (string_to_array(c.dm_key, ','))
    GROUP BY c.id, c.org_id, c.dm_key
    ORDER BY c.created_at, c.id
  LOOP
    -- same shape as dmKey() in service.ts: distinct `kind:id`, sorted by code unit, joined with ','
    SELECT string_agg(k, ',' ORDER BY k COLLATE "C") INTO new_key
    FROM (SELECT DISTINCT k FROM unnest(string_to_array(r.dm_key, ',') || r.extra) AS k) keys;
    IF EXISTS (SELECT 1 FROM chat_channels WHERE org_id = r.org_id AND dm_key = new_key) THEN
      new_key := new_key || '#' || r.id::text;
    END IF;
    UPDATE chat_channels SET kind = 'group_dm', dm_key = new_key, updated_at = now() WHERE id = r.id;
  END LOOP;
END $$;
