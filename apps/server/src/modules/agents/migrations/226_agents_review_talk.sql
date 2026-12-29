CREATE TABLE agent_review_questions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  review_id   uuid NOT NULL REFERENCES agent_result_reviews (id) ON DELETE CASCADE,
  version     integer NOT NULL CHECK (version >= 1),
  path        text NOT NULL,
  side        text NOT NULL CHECK (side IN ('old', 'new')),
  start_line  integer NOT NULL CHECK (start_line >= 1),
  end_line    integer NOT NULL CHECK (end_line >= start_line),
  quote       text NOT NULL,
  body        text NOT NULL,
  author_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  run_id      uuid NOT NULL UNIQUE REFERENCES agent_runs (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_review_questions_review_idx ON agent_review_questions (review_id, created_at);

CREATE TABLE agent_review_opinions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  review_id   uuid NOT NULL REFERENCES agent_result_reviews (id) ON DELETE CASCADE,
  version     integer NOT NULL CHECK (version >= 1),
  asked_by    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  run_id      uuid NOT NULL UNIQUE REFERENCES agent_runs (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_review_opinions_review_idx ON agent_review_opinions (review_id, version, created_at);

CREATE TABLE agent_review_send_backs (
  review_id   uuid NOT NULL REFERENCES agent_result_reviews (id) ON DELETE CASCADE,
  version     integer NOT NULL CHECK (version >= 1),
  reason      text NOT NULL,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  agent_id    uuid NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  rule_state  text NOT NULL DEFAULT 'open' CHECK (rule_state IN ('open', 'saved', 'dismissed')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (review_id, version, reason, user_id)
);
CREATE INDEX agent_review_send_backs_open_idx ON agent_review_send_backs (org_id, agent_id, user_id, reason) WHERE rule_state = 'open';
