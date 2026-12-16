-- PLQ-743: a merge claims its review as 'merging' inside the workspace lock before any git work,
-- so a revise or a second merge cannot interleave. Existing rows are unchanged.
ALTER TABLE agent_result_reviews DROP CONSTRAINT IF EXISTS agent_result_reviews_status_check;
ALTER TABLE agent_result_reviews ADD CONSTRAINT agent_result_reviews_status_check CHECK (status IN ('pending', 'revising', 'accepted', 'merging', 'merged'));
