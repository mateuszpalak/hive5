# team — shared Claude limits and handing work off (PLAN §5a)

- Migrations 870–879: `team_settings` (per org + user: limit visibility nobody/selected/org,
  accepts requests, auto-accept rules, default runner) and `team_handoffs`.
- Service `team` (`packages/contracts/src/team.ts`): `limits`, `canSeeLimits`, `pendingFor`.
- Limits come from the agents module (`providers.latestLimits` → `provider_limit_snapshots`,
  pulled by the CLI or pushed by runs' `rate_limit` events), devices from `runners.devicesOf`.
- Accepting a handoff starts `agents.runAgent({ actingUserId: requester, executorUserId,
  runnerTarget, maxTurns, idempotencyKey: handoff:<id> })`; workflow steps go through
  `workflows.handoffStep`. `agent.run.finished` closes the handoff (usage, audit, notification;
  chat handoffs post the answer into the conversation) and proposes a handoff when a run failed on
  exhausted limits. A minute sweeper expires old requests and stops runs past `maxMinutes`
  (`HIVE_TEAM_BACKGROUND=0` disables it in tests).
- Dashboard contribution: pending requests to the person (`kind: handoff`).
- Events `team.handoff.changed` (requester + executor), `team.settings.changed` (the user).
