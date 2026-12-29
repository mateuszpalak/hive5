CREATE TABLE agent_review_flows (
  run_id      uuid PRIMARY KEY REFERENCES agent_runs (id) ON DELETE CASCADE,
  org_id      uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  review_id   uuid REFERENCES agent_result_reviews (id) ON DELETE CASCADE,
  version     integer CHECK (version >= 1),
  asked_by    uuid REFERENCES users (id) ON DELETE CASCADE,
  flows       jsonb CHECK (flows IS NULL OR jsonb_typeof(flows) = 'array'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((review_id IS NULL) = (version IS NULL) AND (review_id IS NULL) = (asked_by IS NULL))
);
CREATE INDEX agent_review_flows_review_idx ON agent_review_flows (review_id, version, created_at) WHERE review_id IS NOT NULL;
