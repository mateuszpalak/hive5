# team: shared Claude limits and handing work off (PLAN §5a)

- Migrations 870–879: `team_settings` (per org + user: limit visibility nobody/selected/org,
  accepts requests, auto-accept rules, default runner) and `team_handoffs`.
- Service `team` (`packages/contracts/src/team.ts`): `limits`, `canSeeLimits`, `pendingFor`.
- Limits come from the agents module (`providers.latestLimits` → `provider_limit_snapshots`,
  pulled by the CLI or pushed by runs' `rate_limit` events), devices from `runners.devicesOf`.
- Who may hand off what: a run, the person who started it; a chat message, a person who can write in
  the conversation; a workflow step, the person who started or pays for the run or an org admin, and
  only a step that failed or waits for a limit, an account or a device (`workflows.checkStepHandoff`,
  checked at the request and again when it is accepted); a task or an agent, any member, because
  every member can already see tasks and start agents.
- Accepting a handoff starts `agents.runAgent({ actingUserId: requester, executorUserId,
  runnerTarget, maxTurns, idempotencyKey: handoff:<id> })`; workflow steps go through
  `workflows.handoffStep`. `agent.run.finished` closes the handoff (usage, audit, notification;
  chat handoffs post the answer into the conversation) and proposes a handoff when a run failed on
  exhausted limits. A minute sweeper expires old requests and stops runs past `maxMinutes`
  (`HIVE_TEAM_BACKGROUND=0` disables it in tests).
- Dashboard contribution: pending requests to the person (`kind: handoff`).
- Events `team.handoff.changed` (requester + executor), `team.settings.changed` (the user).

## Turned off in an org (PLQ-641, D86)

The module is optional. While an org admin has it off: `/api/team/*` answers 404 `module_off`; the
service refuses `limits`, `saveSettings`, `create` and `decide` with 404 `module_off`, `canSeeLimits`
shows only the person's own limits and `pendingFor` is empty (no dashboard card, no team limits on
the dashboard). A run stopped by its payer's limit or account gets no handoff offer: the caller
pays (D9 unchanged). Handoffs that already run finish and are closed as usual; pending ones wait
(or expire). Data is kept; turning it on restores everything.
