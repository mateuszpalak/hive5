CREATE TABLE agent_review_marks (
  review_id      uuid NOT NULL REFERENCES agent_result_reviews (id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  org_id         uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  key_change_id  text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (review_id, user_id, key_change_id)
);
