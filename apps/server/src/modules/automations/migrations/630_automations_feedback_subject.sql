-- PLQ-907, D180: the loop guard looks up the runs that feedback on one pull request already started.
CREATE INDEX automation_runs_feedback_subject_idx
  ON automation_runs (org_id, (trigger_payload #>> '{feedback,subject}'), started_at DESC)
  WHERE trigger_payload #>> '{feedback,subject}' IS NOT NULL;
