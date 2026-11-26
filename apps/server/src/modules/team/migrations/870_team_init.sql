-- PLAN §5a: shared Claude limits and handing work off to a teammate with free limits.

-- who may see my limits, whether I accept handoff requests (and auto-accept rules)
CREATE TABLE team_settings (
  org_id                  uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  user_id                 uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  visibility              text NOT NULL DEFAULT 'nobody' CHECK (visibility IN ('nobody', 'selected', 'org')),
  selected_user_ids       uuid[] NOT NULL DEFAULT '{}',
  accepts_requests        boolean NOT NULL DEFAULT false,
  auto_accept_from        uuid[] NOT NULL DEFAULT '{}',
  auto_accept_min_free_5h integer CHECK (auto_accept_min_free_5h BETWEEN 0 AND 100),
  auto_accept_max_turns   integer CHECK (auto_accept_max_turns BETWEEN 1 AND 200),
  default_runner          text NOT NULL DEFAULT 'server',
  updated_at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);

-- "Zleć wykonanie…": requester asks executor to run an agent turn on the executor's account
CREATE TABLE team_handoffs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  requester_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  executor_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- plain uuids: agents / runs live in other modules (and may be archived)
  agent_id       uuid,
  prompt         text NOT NULL DEFAULT '',
  context        jsonb NOT NULL DEFAULT '{}'::jsonb,
  source         jsonb NOT NULL,
  estimate       text NOT NULL DEFAULT '',
  max_turns      integer,
  max_minutes    integer,
  runner_target  text,
  status         text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'accepted', 'running', 'done', 'failed', 'rejected', 'cancelled', 'expired')),
  auto_accepted  boolean NOT NULL DEFAULT false,
  comment        text,
  run_id         uuid,
  usage          jsonb,
  deadline_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_at     timestamptz,
  finished_at    timestamptz,
  expires_at     timestamptz NOT NULL DEFAULT now() + interval '24 hours'
);
CREATE INDEX team_handoffs_executor_idx ON team_handoffs (executor_id, created_at DESC);
CREATE INDEX team_handoffs_requester_idx ON team_handoffs (requester_id, created_at DESC);
CREATE INDEX team_handoffs_pending_idx ON team_handoffs (expires_at) WHERE status = 'pending';
CREATE UNIQUE INDEX team_handoffs_run_idx ON team_handoffs (run_id) WHERE run_id IS NOT NULL;
