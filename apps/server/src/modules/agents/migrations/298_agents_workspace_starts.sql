-- PLQ-747: the commit a server workspace (worktree or task copy) was created from, recorded by the
-- server when it creates the workspace. A merged result is squashed onto the previous merged
-- result of the branch or onto this commit, never onto refs the agent can write.
-- Existing workspaces get no row: their merge uses the previous merged result or is refused.
CREATE TABLE IF NOT EXISTS agent_workspace_starts (
  workspace    text PRIMARY KEY,
  org_id       uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  branch       text,
  start_commit text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
