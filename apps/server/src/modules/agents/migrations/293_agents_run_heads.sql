ALTER TABLE agent_runs ADD COLUMN start_head text, ADD COLUMN end_head text;
CREATE INDEX agent_runs_end_head_idx ON agent_runs (org_id, end_head) WHERE end_head IS NOT NULL;
CREATE INDEX agent_result_reviews_merge_sha_idx ON agent_result_reviews (org_id, merge_sha) WHERE merge_sha IS NOT NULL;
