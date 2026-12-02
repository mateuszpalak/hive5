-- PLQ-542 (D52, D28): the result review lists the code review runs of each version: runs with a
-- reviewer choice in the same task. Partial index, so only review runs are indexed; no data change.
CREATE INDEX IF NOT EXISTS agent_runs_review_task_idx ON agent_runs ((context ->> 'taskId'), started_at) WHERE context ? 'reviewer';
