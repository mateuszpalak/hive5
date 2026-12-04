-- PLQ-615 (PLQ-604 a2, D66): "Share" a run with a person or a channel. The content of a run
-- (prompt, transcript, tools, result, live stream) is for its participants; a share adds one
-- person, or the current readers of one channel, to them (`agents/access.ts` `runSharedWith`).
--
-- One row per target: either `shared_with_user_id` or `channel_id`, never both, at most once per
-- run. Rows go away with their run, their person or their org. `channel_id` is a plain uuid (the
-- chat tables are not always there when this module migrates; a share of a deleted channel
-- grants nothing because nobody reads that channel any more).
--
-- Existing rows: none (new table). Idempotent: IF NOT EXISTS everywhere.

CREATE TABLE IF NOT EXISTS agent_run_shares (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  run_id               uuid NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
  shared_with_user_id  uuid REFERENCES users (id) ON DELETE CASCADE,
  channel_id           uuid,
  shared_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agent_run_shares_one_target CHECK ((shared_with_user_id IS NULL) <> (channel_id IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS agent_run_shares_user_uniq ON agent_run_shares (run_id, shared_with_user_id) WHERE shared_with_user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS agent_run_shares_channel_uniq ON agent_run_shares (run_id, channel_id) WHERE channel_id IS NOT NULL;
