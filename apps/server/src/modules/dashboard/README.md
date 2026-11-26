# dashboard — "co teraz ważne" (PLAN §14)

`GET /api/dashboard?projectId=` merges what every module contributes for the signed-in person
(`packages/contracts/src/dashboard.ts`). Modules register a `DashboardContributor` in `onReady`:

| module | contributes |
|---|---|
| agents | tool approvals waiting for the person, agents working/blocked, finished runs |
| workflows | gates (approver), „Sprawdź ręcznie” steps, human_task steps assigned to the person, run counters, finished runs, artifacts |
| tasks | tasks per status (mine / team), Sentry errors + 7-day trend, tasks in review, finished tasks |
| automations | failing automations, PRs awaiting review (GitHub deliveries) |
| runners | devices online |
| chat | unanswered mentions and DMs (7 days) |
| knowledge | new / changed PRDs, ADRs, artifacts |
| team | handoff requests to the person |

Contributors run in parallel with a 5 s timeout; failures are logged and listed in
`unavailable`. The person's Claude limits (snapshot first, fresh read with a short timeout) and a
summary of „Limity zespołu” are added here. No migrations; widget settings live in
`UserSettings.dashboard`.
