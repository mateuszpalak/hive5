-- PLQ-431: line comments on an agent's changes („Wyślij agentowi”).
--
-- A comment is anchored to lines of one file: on a result version (review_id + version) or on the
-- live changes of a run's worktree (version NULL). `snapshot` is the commit (version) or tree (live)
-- the commented lines were read from and `base` the tree-ish of the old side; both let the server
-- tell later whether the lines changed („nieaktualny”). Drafts are visible only to their author;
-- sending records how the comment reached the agent (turn / steer / chat) and the run.
-- New table only: existing rows are untouched.

CREATE TABLE IF NOT EXISTS agent_diff_comments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  run_id           uuid NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
  review_id        uuid REFERENCES agent_result_reviews (id) ON DELETE CASCADE,
  version          integer CHECK (version IS NULL OR version >= 1),
  workspace        text NOT NULL,
  snapshot         text NOT NULL,
  base             text NOT NULL,
  path             text NOT NULL,
  side             text NOT NULL CHECK (side IN ('old', 'new')),
  start_line       integer NOT NULL CHECK (start_line >= 1),
  end_line         integer NOT NULL,
  quote            text NOT NULL,
  body             text NOT NULL,
  author_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  state            text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'sent')),
  sent_at          timestamptz,
  sent_via         text CHECK (sent_via IS NULL OR sent_via IN ('turn', 'steer', 'chat')),
  sent_run_id      uuid REFERENCES agent_runs (id) ON DELETE SET NULL,
  -- no FK: chat messages may be deleted independently
  sent_message_id  uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (end_line >= start_line),
  CHECK ((review_id IS NULL) = (version IS NULL))
);
CREATE INDEX IF NOT EXISTS agent_diff_comments_review_idx ON agent_diff_comments (review_id, created_at) WHERE review_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS agent_diff_comments_run_idx ON agent_diff_comments (run_id, created_at);
