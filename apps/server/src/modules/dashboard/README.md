# dashboard: "what matters now" (PLAN §14)

`GET /api/dashboard?projectId=` merges what every module contributes for the signed-in person
(`packages/contracts/src/dashboard.ts`). Modules register a `DashboardContributor` in `onReady`:

| module | contributes |
|---|---|
| agents | tool approvals waiting for the person, agents working/blocked, finished runs |
| workflows | gates (approver), "Review manually" steps, steps blocked on the person as the payer, human_task steps assigned to the person, run counters, finished runs, artifacts |
| tasks | tasks per status (mine / team), Sentry errors + 7-day trend, tasks in review, finished tasks |
| automations | failing automations, PRs awaiting review (GitHub deliveries) |
| runners | devices online |
| chat | unanswered mentions and DMs (7 days) |
| knowledge | new / changed PRDs, ADRs, artifacts |
| team | handoff requests to the person |

A contributor has two readers, each a function or `null` when the module has nothing of that kind:
`decisions` (what waits for the person) and `overview` (counters and activity). The dashboard reads
both, the Inbox reads only `decisions`.

Contributors run in parallel with a 5 s timeout; failures are logged and listed in
`unavailable`. The person's Claude limits (snapshot first, fresh read with a short timeout) and a
summary of "Team limits" are added here. Widget settings live in
`UserSettings.dashboard`.

## v3: Inbox and new widgets (PLAN §15.1 p.9, p.2, p.8)

**Inbox** (preview feature `inbox`, on by default since D108; routes return 404 when it is off for the person) is a tab
of the dashboard and the panel of the notification bell in the top bar (web `InboxBell`: the 20 newest items, "Load more" with `before`). `GET /api/dashboard/inbox?filter=&projectId=&before=&limit=` merges:

| source id | what | how |
|---|---|---|
| `decisions` | everything the dashboard contributors report as waiting (gates, tool approvals, handoffs, human tasks), without chat mentions and DMs (D133) | runs only the `decisions` reader of the dashboard contributors and maps `DashboardDecision` → `InboxItem`; unavailable when every such reader fails |
| `agent-activity` | runs on the person's account: finished (7 days) or blocked | local query on `agent_runs` |
| `drafts` | unsent replies typed in the details panel | `dashboard_inbox_drafts` |

Modules can add items through the `inbox` service (`register(InboxContributor)`); e.g. the agents
module's `agents.decisions` adds one `agent_decision` item per "Decide and report" flow
(`flow:<flowId>`, PLQ-561, D57: filter `agent_decisions`, also `agent_activity`, never
`needs_action`; the web renders its decisions in the `dashboard.decision` slot). A registered
contributor with the id of a built-in source replaces it. Fired reminders come from the chat
module's contributor `chat.reminders`. A source that fails is listed in `unavailable`; the others
still answer.
Contributors always get `filter: 'all'`; filtering, unread counts and paging happen here.

Every item has a stable `conversationId` (`thread:<channel>:<root>`, `channel:<dm>`,
`workflow:<run>:<node>`, `approval:<id>`, `handoff:<id>`, `run:<id>`, `reminder:<id>`,
`draft:<channel>[:<thread>]`); one conversation collapses into one item (the strongest kind wins).
Per-person state lives in `dashboard_inbox_state` (migration 880): read / done / snoozed. Done or
read items come back when they have newer activity; a snooze that ran out brings the item back
unread.

`GET /inbox/count?projectId=` is the counter on the Dashboard's Inbox tab (`InboxCountResponse`):
the visible items (same sources, state and project scope as the list) that are unread **or** need
action, each counted once. A decision waiting for the person stays counted after it was opened,
until it is decided, done or snoozed; a read conversation drops out. `unread` and `needsAction` are
the two parts. The web refetches it on `inbox.changed` and the dashboard's live events.

Other routes: `POST /inbox/state`, `POST /inbox/read-all`, `GET /inbox/conversation` (messages
for the details panel), `GET|PUT /inbox/drafts`, `POST /inbox/reminders/:id/snooze|done`.
Replies are posted by the web straight to `POST /api/chat/channels/:id/messages`.

Code: `routes/index.ts` (`registerInbox`) registers one file per resource (`inbox.ts`,
`conversation.ts`, `reminders.ts`, `usage.ts`) and the state prune;
`routes/access.ts` holds the shared guards and the source collector, `routes/schemas.ts` the zod
schemas.

**Widgets**: `GET /api/dashboard/reminders` (due + upcoming, "Reminders") and
`GET /api/dashboard/usage?tzOffset=` ("Agent cost": today / 7 days, per agent, in the viewer's
time zone). Reminders come from `chat.reminders` and usage from `agents.usage.report` (chat and
agents are always on, D86); when that service fails, only this widget shows an error. Owners and
admins see the whole org, members their own turns.

## "Ask an agent" and "Since your last visit" (web only)

Both are widgets of the dashboard grid (hide / move like the rest) and need no server code:

- **Ask an agent** opens the agent's DM (`POST /api/chat/dms`), a new conversation tab
  (`POST /api/chat/channels/:id/conversations`, titled from the request's first line) and posts the
  request there as the person, so the run goes on their Claude limit. The picker remembers the last
  agent per org in `UserSettings.dashboard.askAgentId`. Sending always stays on Home and follows the
  run from chat WS events (D115). Shortcut: `/` on the dashboard.
- **Since your last visit** is assembled in the browser from `GET /api/dashboard` (decisions + activity),
  grouped, collapsed and deduplicated, with no model call. "Mark as reviewed" stores the feed's
  `generatedAt` per org in `UserSettings.dashboard.recapSeenAt`; without it the recap covers 24 h.
