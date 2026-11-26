-- catalog workflows use `minApprovals` (N of the approvers must approve); null = mode decides
ALTER TABLE workflow_approvals ADD COLUMN min_approvals integer CHECK (min_approvals IS NULL OR min_approvals >= 1);
