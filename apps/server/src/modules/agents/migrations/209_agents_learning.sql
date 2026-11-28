-- Agents learn from people.
--
-- 1. agent_feedback: a person's private 👍 / 👎 on one agent reply in the chat. Never shown as a
--    public count in the channel; the agent's owner (and admins) see the totals and the comments.
--    A 👎 with reasons or a comment becomes a lesson in the agent's memory (memory_id): from the
--    owner it is shared with the team at once, from anyone else it waits for the owner (an
--    owner-only memory tagged `sugestia` that runs do not use until the owner shares it).
-- 2. agent_instruction_proposals: the agent proposes new instructions for itself (hive tool
--    `propose_instructions_change`); the owner or an admin accepts (optionally edited) or rejects.

CREATE TABLE IF NOT EXISTS agent_feedback (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  agent_id    uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  run_id      uuid REFERENCES agent_runs (id) ON DELETE SET NULL,
  -- chat message / channel (no FK: the chat module owns those tables)
  message_id  uuid NOT NULL,
  channel_id  uuid NOT NULL,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  rating      text NOT NULL CHECK (rating IN ('up', 'down')),
  reasons     text[] NOT NULL DEFAULT '{}',
  comment     text NOT NULL DEFAULT '' CHECK (char_length(comment) <= 2000),
  -- the lesson written to the agent's memory (no FK: the knowledge module owns that table)
  memory_id   uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS agent_feedback_agent_idx ON agent_feedback (agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_feedback_user_channel_idx ON agent_feedback (user_id, channel_id);

CREATE TABLE IF NOT EXISTS agent_instruction_proposals (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                 uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  agent_id               uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  run_id                 uuid REFERENCES agent_runs (id) ON DELETE SET NULL,
  -- the person whose run proposed it
  proposed_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  base_instructions      text NOT NULL,
  proposed_instructions  text NOT NULL CHECK (char_length(proposed_instructions) <= 50000),
  rationale              text NOT NULL DEFAULT '' CHECK (char_length(rationale) <= 4000),
  status                 text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'superseded')),
  decided_by             uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at             timestamptz,
  -- rejection reason / note
  decision_note          text NOT NULL DEFAULT '' CHECK (char_length(decision_note) <= 2000),
  -- what was applied (the proposal edited before accepting)
  applied_instructions   text,
  created_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_instruction_proposals_agent_idx ON agent_instruction_proposals (agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_instruction_proposals_pending_idx ON agent_instruction_proposals (org_id) WHERE status = 'pending';
