# Hive5: architecture & conventions for module authors

`docs/PLAN.md` is the product spec. This file is the **engineering contract**: how the foundation
works and how a module plugs into it. The seven modules below were first developed in parallel and
then integrated into one app (shared types consolidated in `packages/contracts`, cross-module calls
typed, catalog formats pinned by tests):

| module | server dir | web dir | migration numbers | provides service(s) |
|---|---|---|---|---|
| chat | `apps/server/src/modules/chat` | `apps/web/src/modules/chat` | 100–199 | `chat` |
| agents | `…/modules/agents` | `…/modules/agents` | 200–299 | `agents`, `providers` (+ `plugins/claude`) |
| marketplace | `…/modules/marketplace` | `…/modules/marketplace` | 300–399 | `marketplace` (+ `plugins/github|linear|sentry`, `catalog/`) |
| tasks | `…/modules/tasks` | `…/modules/tasks` | 400–499 | `tasks` |
| workflows | `…/modules/workflows` | `…/modules/workflows` | 500–599 | `workflows` |
| automations | `…/modules/automations` | `…/modules/automations` | 600–699 | `automations`, `appAutomations` port (D100) |
| apps | `…/modules/apps` | - (settings UI is Settings → Integrations of automations) | - (table `automation_integrations` from automations 600) | `apps` (app plugin runtime: settings, tools, actions, project mapping, webhook route, D100) |
| knowledge | `…/modules/knowledge` | `…/modules/knowledge` | 700–799 | `knowledge` |
| runners | `…/modules/runners` | `…/modules/runners` | 800–849 | `runners` (device registry, `/ws/runner`), `deviceWorkspace` (devices and the hub for `workspace-tools`) |
| desktop | `…/modules/desktop` | - | - | Tauri updater endpoint `/api/desktop/updates/…` |
| files | `…/modules/files` | `…/modules/files` (Files page) | - | `files` (blob storage, signed URLs, agent run input) |
| a2a | `…/modules/a2a` | `…/modules/a2a` | 850–869 | `a2a` (remote A2A agents, published agents at `/a2a/…`) |
| team | `…/modules/team` | `…/modules/team` (Team limits) | 870–879 | `team` (PLAN §5a: limit sharing, handoffs) |
| dashboard | `…/modules/dashboard` | `…/modules/dashboard` (Dashboard) | 880–889 | `dashboard` (PLAN §14: contributors registry, `/api/dashboard`), `inbox` (v3 Inbox) |
| canvas | `…/modules/canvas` | `…/modules/canvas` | 890–899 | `canvas` (v3: channel document, agent tools) |
| readiness | `…/modules/readiness` | `…/modules/readiness` (in the project settings) | 900–909 | none; repository readiness reports and "Fix it" tasks (D187) |
| integrations-linear | `…/modules/integrations-linear` | inside `…/modules/tasks` (Linear indicator) | - | none; uses the `tasks` service and the `taskSync` port (D97) |
| integrations-github | `…/modules/integrations-github` | - | - | `github` (GitHub access, bounded repository reads, CI checks); registers the GitHub project mapping with apps (D97, D100) |
| integrations-sentry | `…/modules/integrations-sentry` | - | - | `sentry` (bounded reads of releases, deploys and release health, D193); registers the Sentry project mapping with apps (D97, D100) |
| tailscale | `…/modules/tailscale` | `…/modules/tailscale` (Integrations → Tailscale) | - (table from runners 807) | `tailscale` (one-time auth keys for the runner install command, D98) |
| workspace-tools | `…/modules/workspace-tools` | `…/modules/workspace-tools` (herdr, Orca, Rex) | - (tables from runners 803, 811, 815) | `workspaceGate` port; uses the `deviceWorkspace` service of runners (D98) |

Core owns 000–099; 880–889 dashboard (v3 Inbox), 890–899 canvas, 900–999 are for future modules.

Core modules (always on, D86): chat, agents, runners, marketplace, files, dashboard, desktop,
tasks, apps (D100). Optional modules (an org admin or owner switches them off per org): canvas, a2a, knowledge,
workflows, automations, team, integrations-linear, integrations-github, integrations-sentry (D97), tailscale, workspace-tools (D98). See "Module manifest and the per-org switch" below.

### Dashboard (PLAN §14)

`packages/contracts/src/dashboard.ts`: every module registers a `DashboardContributor` in its
`onReady` (`ctx.services.optional('dashboard')?.register(...)`) that returns what it knows for one
person and optional project: pending decisions (`workflow_gate`, `workflow_review`, `workflow_blocked`, `human_task`,
`tool_approval`, `handoff`, `mention`, `dm` with the ids the web needs to act), counters (errors
with a 7-day trend, tasks per status, PRs/tasks in review, workflow runs, agents working, failing
automations, devices online) and activity. Decisions come from the contributor's `decisions` reader,
counters and activity from `overview` (`null` when a module has none), so the Inbox reads decisions
alone. The dashboard module runs them in parallel with a
timeout (a failing contributor is listed in `unavailable`), adds the person's Claude limits and a
"Team limits" summary. The web page (first nav item) refreshes on WS events (debounced) and keeps
widget order/visibility and the project filter in `UserSettings.dashboard`.

### Team limits and handoffs (PLAN §5a)

`packages/contracts/src/team.ts`. `team_settings` (who sees my limits: nobody / selected / org,
do I accept requests, auto-accept from chosen people above a free-5h threshold, max turns, default
runner) and `team_handoffs` (requester, executor, agent, prompt/context, source task / run /
workflow step / chat, estimate, caps, status, run id, usage). Accepting starts
`agents.runAgent({ actingUserId: requester, executorUserId: executor, runnerTarget, maxTurns })`:
the run uses the executor's `CLAUDE_CONFIG_DIR`, hive5-core uid and devices, while tools, knowledge
scope and results stay the requester's (`agent_runs.executor_user_id`; tool approvals go to the
executor, who can also stop the run). Workflow steps are handed off with
`WorkflowsService.handoffStep` (`workflow_runs.step_executors[nodeId]`, failed runs are retried). Limits
come from `provider_limit_snapshots` (agents module: pulled by the CLI or pushed by runs'
`rate_limit` events; also hive5-core and device runs), one reading per provider account (D85: a
person may use different accounts on different devices; a run's checks read its device's account). A run that fails on exhausted limits sends
its requester a proposal with the best candidate. Every step is in the audit log.

### Collaboration model: shared agent, the caller pays (PLQ-414)

One agent = one identity, role and settings for the whole team; nobody gets a private copy. Who
pays is decided in one place: `resolveRunPayer` (`packages/contracts/src/payer.ts`), used by
`RunManager.start` for the executing account and by the API (`run.payer {userId, name, rule}` on
run detail / lists, `perRun[].payer` and `perUser` in usage reports):

| trigger | payer (`rule`) |
|---|---|
| DM with the agent, channel @mention, thread reply, agent → agent chain | the human who wrote the triggering message (`caller`) |
| task "Run agent", manual run, A2A | the person who started it (`caller`) |
| accepted "Hand off…" | the executor (`handoff`) |
| workflow step | started by hand → that person; event / schedule / webhook (also via an automation) → the workflow **author**, never the org owner; started by an agent → the human behind it, else the author (`workflow`) |
| automation agent action | the automation owner (`automation_owner`) |

The payer is a property of the triggering message, not of the conversation structure (DM tabs /
threads). An unattended workflow start whose author is not the person who set up the trigger gets
no owner authority (`onBehalfOfOwner: false` → server runner, least privilege); an author outside
the org fails the agent step instead of falling back to anyone. D60 moves such starts from the
server to the author's runner with a required sandbox, still without owner authority (PLQ-574,
see "Where agents run" below).

**No silent fallback.** Before any run executes (server (Agent SDK, Hive5 Core) or the payer's
own device), the payer's last limit snapshot is checked (`exhaustedLimitWindow`); an exhausted
5 h / 7 day window, a missing account or a CLI limit error fails the run with a message
`payerBlockReason` recognises. Then:
- chat: the reply carries `metadata.payerBlocked` (`limit` | `no_account`) and the caller gets
  "Hand off…"; a handoff of such a chat run (`source: {kind: 'run'}`) becomes a `chat`
  handoff and the executor's answer is posted back into the same conversation / thread with
  `metadata.payerId = executor`. Agent replies carry `metadata.payerId` → "on the limit of: <person>";
- workflow agent step: no retries on the same account; the step goes `blocked` with
  `output/meta.payerBlocked` (`limit` | `no_account` | `no_runner`); the payer gets a `workflow_blocked`
  decision, and the run page offers the fix, "Try again" (the payer only, D170, D176) and "Hand off…"; an accepted handoff
  (`WorkflowsService.handoffStep` → `engine.resumePayerBlockedStep`) starts a fresh attempt on the
  executor's account. The team module's proposal links to the workflow run.

**Agent memory** (`knowledge_memories.visibility`, migration 703): agent memories written from
PLQ-414 on are `team`: read by everyone who calls the agent themselves
(`RunCapabilities.agentMemory`). Only the agent's owner adds to it directly: a memory from anyone
else's run, or from an admin through REST, is an owner-only suggestion that no run uses until the
owner accepts it (D152; a suggested edit or removal names its entry in `change_memory_id`). Memories that existed before are `owner`: visible, editable and
used only by the agent's owner (`agentPrivateMemory` = owner authority; `recall({ sharedOnly })`
for everyone else; REST `GET /api/knowledge/memories?agentId` filters them for non-owners, admins
included, and returns `canShare`; `PATCH … { visibility: 'team' }` ("Share with team")
only by the owner). The agent's `agent` knowledge scope stays owner-only. User memories are always
`owner`.
Since D66 f1 (PLQ-610, migration 708) a memory records its project and source run
(`knowledge_memories.project_id`, `source_run_id`, plain uuids; older rows NULL), and `recall({
projectId })` ranks the current project first, then memories without a project, then other
projects, without filtering. A `remember about=agent` from a DM / group DM is stored as `pending`
with `pending_user_id` = the requester: only that person sees it (list and WS events), no run
recalls it, and the agent's owner and admins can't edit or delete it. The requester decides on the
agent's Memory card (`POST /api/knowledge/memories/:id/resolve`): "Save for the team" (`team`, or a
suggestion for the owner when someone else decides, D152),
"Keep personal" (moved into their own memory) or "Discard". Knowledge documents, rules and the
code index stay org-wide.

**Private conversations.** A 1:1 DM with the agent is its own channel per person (`dm_key`). Run
content (detail, events, activity, live stream) from a DM / group DM is readable only by its
members, not by org admins (`access.ts`); `agent.run.finished` for such runs goes only to the
acting user and the executor. Admins keep usage and cost: `GET /api/agents/runs/:id/usage` (no
content) and the per-run / per-person usage reports (prompt hidden, `private: true`). Since D66
(PLQ-607) the same holds for every run (next section).

### Who reads a run (D66, PLQ-604)

The rule (D66, supersedes in part D11; server and web since PLQ-607, sharing since PLQ-615). One rule in `agents/access.ts` decides every view of run
content: prompt, transcript, events, tool calls and output, result, diffs and review versions
(D28), plans, decisions, activity, the live topic `agent.run:<id>` and summaries.

| who | content | usage, cost, status, error |
|---|---|---|
| the acting user (started or triggered the run; the payer for a human start, D9) | yes | yes |
| the executor of an accepted handoff | yes | yes |
| members of the DM / group DM of a DM run (D11, D14) | yes | yes |
| people or channels the run is shared with ("Share") | yes | yes |
| the agent's owner | only when shared | yes |
| org admins | never | yes, every run |
| members of the channel the agent answered in | the agent's message only; the work block says "Worked 12 s" | no |
| anyone else in the org | no; a project's lists show that the run exists and its status | no |

- Workflow runs: the run page (step outputs, artifacts) and `workflow.run:<id>` are for the
  starter, the workflow author, people with a gate role on that run (D17) and step executors; a
  step's transcript follows the table above. Task runs: comments as today, the transcript for the
  requester. Automation runs: the automation owner.
- Nothing bypasses the rule: `agent.run.finished` and the agent status line go only to
  participants, the Dashboard and chat summaries show no result of someone else's run, and the
  automation trigger "agent run finished" fires only on runs the automation owner may read.
- Result reviews (D28): whoever reads every run of a review reads it, comments on lines and
  uses "Revise". Accepting a version and "Create commit and PR" write to the payer's repository
  and branch: only the acting user or the handoff executor of a run that worked in the worktree
  does them (PLQ-618); DM members and people or channels the run is shared with get 403.
- Existing runs follow the rule at once (D66 g1); no run content changes.
- DM content on the device (D11, D67 c1, PLQ-595): a DM / group DM run executes on the payer's
  device (D60), who is a member (D14). The job carries `privateConversation` (runner feature
  `private_retention`): without a project it works in that conversation's own scratch folder, and
  its hive5-core session (transcript, logs), that folder and a kept worktree are removed when the
  resume window ends or on "End" (`run.release`), never right after the run. Other runs keep the
  device's 14-day session retention. What stays on the device and why: HIVE5-CORE.md §8.2, §10.3.
- Projects (D66 e2): a run has `agent_runs.project_id` (migration 284, backfilled from the run's
  context, channel, task or workflow run). Lists of runs, tasks, workflows, workflow runs,
  automations and the Inbox follow the current project with "All projects" and "No project". In
  a project run the agent's task tools act only in that project and it posts only in the run's
  conversation and in channels of that project or without one. People keep seeing every project
  (no project membership).

| part | status | PR |
|---|---|---|
| decision and docs | done | PLQ-606 |
| participant rule (no admin or org-level access), `agent.run.finished`, status line, Dashboard / chat summaries, automation trigger, "Private: you see usage and cost" in the web | done (`access.ts` levels content / usage / status, `privateView` on runs, `private` summaries; shares: `agent_run_shares`, PLQ-615) | PLQ-607 |
| workflow run list per project, run page and live topic for participants | done (status-only view and "Private" chip for everyone else; admins also see the error) | PLQ-608 |
| `agent_runs.project_id` and the project filter on every list | planned; today the project is only in `context` | PLQ-609 |
| memories with project and source run, DM confirmation | done (migration 708) | PLQ-610 |
| sharing a run (migration 285) | done (`agent_run_shares`; "Share" on the run page: a person, or the readers of a channel now; the person who started the run or its executor shares and unshares, both audited; never a DM run) | PLQ-615 |
| project boundary in agent tools (`get_task`, `create_task`, `update_task`, `post_message`) | done | PLQ-614 |
| post-merge verification with PLQ-605 (D21) | planned | later PR |

### Runner per run (PLAN §4a)

`RunAgentOptions.runnerTarget` is the choice for one start (D65): the agent page run form, tasks
(assign-agent `runnerTarget`) and accepting a handoff (with the executor's default handoff runner in
Settings → Team). Without a choice the payer's preferred device (Settings → Devices) decides: it is
the only default for where a person's runs go. Conversations, workflow agent nodes and automation
actions name no device: the chat module no longer reads `chat_channel_members.agent_runner` (the
column stays, unused; `PUT /api/chat/channels/:id/agent-runner` is gone), and a stored
`config.runner` / `run_agent.runner` is accepted but ignored. Unattended starts use the workflow's
or automation's "Where to run" (PLQ-574). The web pickers list only the viewer's own devices. Fixed
devices are validated when saved (team settings) and when a run starts: a fixed device must be the
person's own (D60, c1; device shares no longer grant runs and new shares are refused).
Every start path (manual run, chat mentions / DMs / D14 guests, D19 chains, tasks, handoffs, A2A
inbound, marketplace template channels, reviews) goes through `runAgent`, which decides the runner
with `resolveRunRunner` (below, PLQ-573).

### Runners (PLAN §4a)

`packages/contracts/src/runner-jobs.ts` defines `Runner` (`start(job, sink) → { steer, interrupt }`) and the
`RunnerJob` a runner receives; `runner-protocol.ts` holds the `/ws/runner` protocol. The agents module prepares every run
(instructions, guidelines, memories, tools) and executes it on a device runner from the `runners` service. Runs whose device
is offline are persisted as `waiting_for_runner` with their job (`agent_runs.runner_job`) and are
started when the device connects (`runner.device.changed`; the runner is resolved again first). A
waiting run has a deadline (`agent_runs.runner_wait_until`: chat 30 min, workflow steps and
automations 24 h); "Hand off..." is offered right away, and after the deadline the run fails with
a `no_runner` reason (`payerBlockReason`), so the chat, the run page and workflow steps offer
"Hand off..." (D60, a1).

**No server runs (D60, D146).** The agent runtime inside `hive-server` is removed. A run or an
attended choice that names `server` is blocked with `runnerBlockedError('server_disabled')` ("Hand
off..." / choose a device), never moved to another runner or payer (D9). Rows with `runner = 'server'`
stay readable: transcript, cost, `agent_runs.sandbox` and the "No sandbox" badge on the run page
(`SandboxBadge.tsx`), and an accepted result can still be committed from its server worktree.

### Where agents run (D60, PLQ-568)

The server keeps the database, chat, knowledge, embeddings (local model), the
code index, decisions, result reviews and the `/ws/runner` hub. Every agent session and every
model call made for a person runs on a runner the run's **payer** (`resolveRunPayer`, D9) owns:
their desktop app or their VPS. The server keeps no provider login.

| rule | target | today | lands in |
|---|---|---|---|
| runner choice | the run's choice, else the payer's preferred device, else any of their online devices; one pure function `resolveRunRunner` in contracts next to `resolveRunPayer` | done (PLQ-573): `agents/run/routing.ts` `placeRun` + `runner-choice.ts`; preferred device: `GET/PUT /api/runners/preferred-device` | PLQ-570, PLQ-573 |
| whose device | a device runs only its owner's runs (DM runs therefore stay with a member, D11, D14) | done (PLQ-573) | PLQ-573 |
| defaults | agents and team `defaultRunner`: `my-device`; an agent names requirements, not a device | new rows `my-device` (migrations 279, 875); an agent's stored `server` is not used as a choice, a person's (team `defaultRunner`, an attended start) blocks the run until they pick a device (D146) | PLQ-573 |
| no online device | `waiting_for_runner` with "Hand off...", blocked after 30 min (chat) / 24 h (workflows); no device at all: blocked at once with "Add device" | done (PLQ-573) | PLQ-573 |
| event / schedule / webhook starts | the author's runner chosen in the workflow or automation, without owner authority (D5), only with a working sandbox and the network restriction; offline queue up to 24 h | done (PLQ-574, PLQ-573): "Where to run" of the workflow / automation (`runWhere`, migrations 515, 612), held steps wait up to 24 h then blocked (`runnerHold`); a device job of an unattended start always carries the network restriction | PLQ-574 |
| judge calls (router D18, workflow draft, multi-review D52) | a tool-less job on the payer's device | done (PLQ-571): `judge.start` job on the payer's own device (§10.7 of HIVE5-CORE.md) | PLQ-571 |
| result review (D28, D52, D57) | snapshots and bounded diffs taken on the device | done (PLQ-572): `run.snapshot` and `review.git` on the device (§10.8 of HIVE5-CORE.md), commit and push after acceptance on the device; only runs in a mapped repository | PLQ-572 |
| server runtime (`core` / `sdk`) | removed | done (PLQ-575 turned it off by default, PLQ-593 / D146 removed it): no `HIVE_LEGACY_SERVER_RUNTIME`, `HIVE_AGENT_RUNTIME`, `GET /api/agents/runtime` or session daemon in the container | PLQ-593 |
| provider logins and limits | on devices only | landed (PLQ-576): devices report their logins (`device.providers`) and read their plan limits every 5 minutes (`device.limits`, D129) besides the readings from device runs; a login stored on the server earlier is unused and removed by "Remove server login", never automatically | PLQ-576 |
| UI | "Where to run" for a person, a workflow and an automation; "Add device"; the self-host wizard offers `runner.sh` on the same host | done (PLQ-574, PLQ-577): the agent form shows "On a device of the person who pays" (no device pin; requirements are not enforced by `resolveRunRunner` yet); "Add a device" card on the Dashboard (desktop app, "Add server (VPS)", this host for admins, opened right after the first admin is created); one "waiting for a device" notice with the countdown in chat, the run page, workflow steps and automation history (`apps/web/src/modules/runners/AddDevice.tsx`, `apps/web/src/app/DeviceWait.tsx`); the forced network restriction of unattended runs is recorded (`AgentRunNetwork.forced`) | PLQ-577 |
| end to end | `npm run smoke` with a real `hive5-core` device runner and no server runtime; post-merge verification (D21) | done (PLQ-578): the D60 part of the smoke ("End-to-end smoke test" below) | PLQ-578 |

Until a part has landed, the code behaves as in the "today" column; module READMEs say the same.
A self-hosted install registers its host as one person's runner (`docs/SELF-HOSTING.md`,
`docs/RUNNER-VPS.md`).

### Hive5 Core (PLAN §4b)

`crates/hive5-core` (Rust) is our own agent runtime daemon (no herdr dependency; an opt-in herdr
integration shows Hive5 sessions in herdr and herdr sessions in Hive5, HIVE5-CORE.md §17); design in
`docs/HIVE5-CORE.md`. JSON-RPC 2.0 over a unix socket (`schema/hive5-core.openrpc.json`), TS client
`packages/hive5-core-client` (+ `FakeCore` for tests). Agent sessions = one long-lived
`claude -p --input-format stream-json` per session (steer, interrupt, `--resume`, approvals through
a per-session permission MCP server), terminal sessions = PTY + vt100 screen.

- Tools of a run go through `POST /mcp/run` (run tokens `hive_run_…`); a tool with side effects runs only with an
  unused approval of that call (D195). Steering
  (`AgentsService.steerRun`, `POST /runs/:id/steer`) works for runs whose device has the feature
  (otherwise 409 `not_steerable`, and the chat queues the message for the next turn,
  idea F4, `apps/server/src/modules/chat/README.md` "A burst of messages").
- Device runs: `runners` module hub, `/ws/runner` protocol v2 (seq/ack, resume, approval relay,
  device-code pairing); the device is `hive5-core runner` (desktop sidecar or standalone).
- Docker: `hive-server` contains no daemon and runs as `node` (D146).

### v2 modules and shared types

Contracts: `runner-jobs.ts`, `runner-protocol.ts`, `runner-pairing.ts` (protocol v2, `RunnerSink.approval/progress`, orphan adoption, pairing),
`attachments.ts` (uploads + `FilesService` run input), `search.ts` (semantic/hybrid,
`SemanticStatus`), `a2a.ts` (remote agents, `ExposedAgentView`, mentionables), `core.ts`;
`workflows.ts` and `automations.ts` have `needs_review`, idempotency/dedupe keys and the `poll` automation trigger.
Plugin SDK: `AppPlugin.actionChecks` (did an action with this idempotency key happen?) and
`AppPlugin.pollers` (polling instead of webhooks). Cross-module hooks:

- chat → agents: trigger attachments as `RunAgentOptions.attachments` (+ `context.inlinedAttachmentIds`
  for text the chat already inlined); agents → `files.prepareRunInput` (server runs: images as image
  blocks, files in the server workspace's `.hive/attachments/<runId>/`) or `files.toRunAttachments`
  (device jobs: Hive5 Core keeps them in its own `<state>/srun/<session>/attachments/<turn>/`, never in
  the device workspace, PLQ-750).
- a2a → chat (bus listener on `chat.message.created`, `@slug`), → workflows (agent node
  `remoteAgent`/`remoteAgentId`), → agents (`a2a.agentTools(orgId)` added to every run's tool set;
  declared server-side because tool definitions come from the plugin SDK).
- workflows → agents: `runAgent({ idempotencyKey })` returns the existing run for the same key
  (`agent_runs.idempotency_key`), so a recovered step re-attaches instead of starting a second run.

### v3 (PLAN §15.1): contracts and connections between modules

The shared v3 types are in `packages/contracts` (no extensions through *declaration merging* in modules):
`reminders.ts` (`ChatRemindersService`), `agents-v3.ts` (run cause, the "who can call
me" policy, `RunGuardSpec`, `AgentsUsageService`, activity rows), `gates.ts` (rules card,
the `criteria` requirement kind, `CiChecksQuery/Result`), `canvas.ts` (`CANVAS_MCP_TOOLS` with
`canvas_append`, `CanvasAgentToolsInput`), `channel-templates.ts`, `inbox.ts`, `chat-v3.ts`,
`features.ts`. The `channel-template` kind belongs to `MARKETPLACE_KINDS`, and its manifest to
`manifestSchema` in plugin-sdk. `HiveNotification` has the delivery hints `activeElsewhere` /
`activeClientIds`; `AgentRunEvent` has the `guard` event; `RunnerJob`, `ProviderSessionOptions` and
`AgentSessionSpec` (hive5-core-client) have `guards`. Optional services (check with `?.`):
`chat.reminders`, `chat.createChannel`, `agents.usage`, `workflows.decideGateAsAgent`,
`workflows.gateCardsForTask`, `canvas.append/restore/listRevisions/getRevision`
(`canvas.agentTools` is declared by the canvas module, because the tool definitions come from plugin-sdk).

Connections:

- agents → canvas: every run gets `canvas_get` / `canvas_set` / `canvas_append`
  (`canvas.agentTools`); a run without owner authority (`postAnywhere: false`) sees only
  the document of its own conversation and of public channels (`onlyRunChannelOrPublic`).
- agents → workflows: the `workflow_gate_decide` tool records the agent's opinion on a gate
  (`decideGateAsAgent`): it counts as the owner's decision and never satisfies a required human
  approval. The agent's owner or an admin can record such an opinion through
  `POST /api/workflows/runs/:runId/approvals/:nodeId/agent`.
- agents → runners → workflows: the `browser_check` tool asks the run's device to open the project
  application (`RunnersService.checkInBrowser`) and records the result, with an optional recording
  (D230), next to a criterion (`agentWorkflows.recordBrowserCheck`, D189).
- workflows → agents, runners: the evidence pack asks where a result version is (`AgentsService.filesOfVersion`) and has
  the device run the named commands on it (`RunnersService.runCommandChecks`, D239).
- knowledge `/mcp`: channel document tools for the user's token (access as in chat).
- automations → tasks → workflows: `CreateTaskInput.startWorkflowProvenance` and
  `TasksService.runWorkflow(…, { provenance })`: a workflow started by a task from a webhook has
  no owner authority.
- chat → agents: an agent becomes a channel member only when the run has really started
  (a policy refusal, `!off` and owner commands do not add it to the channel); a reply with "Also send
  to channel" notifies the thread's followers as well.
- marketplace → chat / canvas / automations: a channel from a template through `chat.createChannel` (TTL,
  `templateSlug`), the starter document through `canvas.set`, automation pins through
  `automations.listAutomations` (`catalogSlug`).
- dashboard: the Inbox and the "Reminders" / "Agent cost" widgets use `chat.reminders` and
  `agents.usage`, and without them their own queries.

In the web app modules still import only `@/shell`, `@/ui`, `@hive/contracts` and their own code. Other
modules' screens are extended through **slots** (`WebModule.slots`, rendered by
`<ModuleSlot name props>` from `@/shell`): `channel.header` (pinned workflows),
`channel.panel` (document panel next to the conversation), `channel.options` (the channel's "Always
plan first" in its settings dialog, D82), `chat.composer.tools` (the composer bar where agents answer: "Plan" for
the next message, where the agents work (repository, my device), the autonomy level, the model, D82,
D87; options of the next message go through `composerOptions`), `task.top` (what waits for a person and the stage strip, under the title of a task, D192), `task.card` (the
stage chip on a board card, D192), `task.card.edge` (the bottom edge of a board card outside done columns: the stage bar, D207), `task.panel` (result, pull requests and gate rules card on the task
page), `workflow.run.changes` (the changes of a result on a gate with evidence, D185), `workflow.run.diff` (the
newest result of the given agent runs as a read-only diff), `dashboard.decision.details` (read-only details of an item
on "Needs you", D190; a mutation that answers such an item carries `meta: { answersADecision: true }`); **menu items** `WebModule.menuItems['channel.create']` ("New channel from template" in the
"+" menu next to Channels, `moduleMenuItems()`); **settings cards** `WebModule.settingsCards` (slots
`profile`, `notifications`, `app`, `experimental`), **settings sections** `WebModule.settingsSections` (the shell owns the list of panels, a module puts a section in one of them, D212) and **⌘K commands** (`NavItem.commands`,
`WebModule.paletteCommands`, `usePaletteCommands()` for the screen that is mounted).

The web shell (`apps/web/src/app`) calls no module's HTTP API either (PLQ-635, PLQ-624): what used to
live there belongs to the module that owns the data and reaches the shell and other modules through
module contributions, so a module that is switched off takes its UI with it:

- **`WebModule.provides`** (`ModuleProvides` in `apps/web/src/module-api.ts`): components, hooks and
  actions with one provider each. The consumer imports the same-named facade from `@/shell`
  (`app/module-provided.tsx`), which uses the provider or, without it, renders nothing / returns
  empty data. runners: `RunnerSelect`, `RunnerField`, `RunWhereField`, `useRunnerDeviceList`,
  `NoDeviceHint`, `useDeviceSetup` (the device part of the setup card on Home); agents: `useAgentList`,
  `useProviderConnected`, `openNewAgent`, `agentTeamTemplate`, `useAgentProfile`, `useOrgAgents`,
  `useProviderNames`; team: `HandoffButton`, `HandoffDialog`; chat: `useChatChannels`,
  `useChatDirectory`, `startDm`; dashboard: `fetchDashboard` (the status bar and ⌘J, in the picked project); marketplace:
  `InstallDialog`, `PublishDialog` (behind `usePublishMenu`, D216), `useCatalogItems`, `useCatalogItem` (PLQ-643);
  canvas: `useChannelDocument` (the row in the channel's "…" menu, D216). The
  registry (`lib/provides.ts`) is filled once at startup, so a provided hook is the same function on
  every render.
- **`WebModule.paletteSources`**: the module's items of the ⌘K palette (chat: channels, DMs, agents,
  message hits, "Mark as read" / "Next unread", the people of ⇧⌘K; tasks, knowledge, workflows: their
  search hits). The shell keeps its own items, the debounce and the ranking.
- **`WebModule.onboardingFacts`**: the onboarding (D76) reads my devices (runners), my Claude account
  and the agents (agents) through the owning module; the shell reads only members and invites.
- Chat's Alt+↑/↓, Esc "mark as read" and the activity heartbeat run in the chat
  module's `Background`.

What stays in the shell: `runnerLabel` / `RunnerSettingsLink` (no API call), the "waiting for a
device" notice (`DeviceWaitNotice`, which shows the runners module's `NoDeviceHint`), the first-run
setup (`app/first-run`, it runs before an org exists) and the offer of this host as a runner
(`app/offer-host-runner.ts`, read by the runners module).

### Decide and report (PLQ-561, D57)

A run works in one of two decision modes (`DecisionMode` in `packages/contracts/src/agent-decisions.ts`):
`ask` (default) or `decide_and_report`, where the agent answers its own questions with its recommended
option and a reason, and each answer is recorded as an agent decision for people to review and change.

- **Switching it on:** only through `RunAgentOptions.longFlow` (`LongFlowRequest`: settings, who,
  `via`), built by routes from the authenticated person. `RunManager.start` checks
  `canEnableDecideAndReport` (the payer or an org admin, `via: 'app'`; never `api` tokens, never
  agents or agent-started runs) and drops any `longFlow` / `decisionMode` a caller put into the
  context. The settings (`longFlowSettingsSchema`: budget required, `toolApprovalPolicy`,
  `planFirstAtStart`) are stored in `agent_run_long_flow`; no row = `ask`. `planFirstAtStart: true`
  makes the run plan first (one human stop at the start, D35).
- **Records:** `agent_run_decisions` (agents module; flows, workflow runs, channels and
  conversations are plain uuids). `AgentsService.recordDecision`; events `agent.decision.recorded` and `agent.decision.changed` go to the
  conversation (when there is one) and the person reported to. Options, reasons and context are
  agent output: bounded, shown as data.
- **"Change to…":** `POST /api/agents/decisions/:id/change` (app session only, first click wins,
  idempotent by `requestId`, a changed-again decision gets a new record with `supersedes`). The
  person who clicks pays (D9, refused up front without an account or limit); the agent gets a steer
  of the running turn, the change queued for the end of the run, the next turn of the same session
  or a new run with context; a worktree with a result review goes through "Revise" (new version,
  D28). A workflow decision point's change starts a revision run of the workflow from that node
  (PLQ-561 part 6, `WorkflowsService.startRevision`: earlier steps copied, the changed option taken,
  repeated external effects to `needs_review`, gates wait again, the same flow budget; a running
  flow is stopped first only with `stopRunning`, else 409 `workflow_run_running`). Details in the
  agents and workflows READMEs.
- **Flow budget** (PLQ-561 PR 7, `agents/flow-budget.ts`, `agent_flow_budgets`): unreviewed
  decisions, runs, the payer's 5-hour window share per provider summed across windows since the
  flow started (`tallyWindowShare`, D40) and duration. A chat / task run parks after the current
  step on a `flow_budget` pause; a workflow asks `AgentsService.checkFlowBudget` before each agent
  step and waits for `agent.flow_budget.decided`. Only the payer decides "Continue (+N)", an admin can
  choose "End" (D170), in an app session; the 95 % pause (D19) and restarts (D31) are unchanged.
- Never an approval (D5): gates, tool approvals, stop rules, plan approval, result acceptance, the
  payer, DM privacy and lessons are unchanged.
- **Refuse and continue** (`toolApprovalPolicy: 'refuse_after_15m'`, part 8): a tool approval nobody
  answered in 15 minutes is refused (never approved), recorded in `agent_tool_refusals` and shown on
  the run page with "Approve and finish" (the next turn of the same session, paid by the clicker,
  where that one call is allowed once; first click wins). Stop rules and `request_approval` always
  wait. Details: `apps/server/src/modules/agents/README.md`.

### Agent sandbox

Agent tool calls pass `SandboxGuard` (plugin `claude`): only the run's workspace is reachable;
`HIVE_DATA_DIR`, the server checkout, plugins/catalog, the secrets file and `/proc` are denied
(`agentSandbox()` in `agents/runner.ts`). Hosts must pass `ProviderSessionOptions.sandbox`.

## Golden rules

1. **Stay in your directories.** Shared code (`apps/server/src/core`, `apps/server/src/app.ts`,
   `packages/contracts`, `packages/plugin-sdk`, `apps/web/src/{app,ui,lib,platform}`, root configs)
   changes only together with every module that uses it. Something another module needs (a wire
   type, an event, a service method) goes into **`packages/contracts`** (a domain file such as `tasks.ts`, `modules.ts`,
   `events.ts`, `services/<module>.ts`), never a private copy in the module. Write down real gaps in your
   module README.
2. **No `npm install`.** Every dependency is already installed at the root (see `package.json` of
   each workspace). Use what is there.
3. **Talk to other modules only through `ctx.services.<name>` and bus events**, never import
   another module's files.
4. **UI text follows the language rule in `AGENTS.md` §2**, code/comments in English. Tailwind tokens from `apps/web/src/styles.css`;
   dark + light must both work; layouts must work at phone width (future mobile app).
5. **Native features only via `platform`** (`apps/web/src/platform`). Never import `@tauri-apps/*`
   in a module.
6. `npm run typecheck`, `npm run build`, `npm test` must stay green.

## Repository layout

```
apps/server            Fastify 5 API (Node 26 runs the .ts sources directly, no build step)
  src/main.ts          entry (loads .env, buildApp, listen)
  src/app.ts           buildApp(): db, migrations, auth, ws, plugins, modules, static web
  src/sdk.ts           ← the ONLY import surface for server modules
  src/core/            config, db, migrate, bus, ws, services, auth/*, identity, plugins, errors
  src/core/migrations/ 000_core_extensions.sql, 001_core_init.sql
  src/modules/<name>/  index.ts (register), migrations/, *.test.ts, README.md
  test/                helpers.ts (createTestApp), test-db.ts, global-setup.ts, core tests
apps/web               React 19 + Vite + Tailwind 4 SPA (browser and Tauri)
  src/main.tsx         entry; src/app/* shell (router, session, sidebar, nav, login, settings)
  src/shell.ts         ← import surface for web modules (useSession, api, ws hooks, platform …)
  src/ui/              UI kit (Button, Input, Dialog, Menu, Avatar, Badge, Tabs, Markdown, Toast …)
  src/lib/             api client, ws client, hooks, query client, theme, auth helpers
  src/platform/        native adapter (Tauri ↔ browser fallbacks)
  src/modules/<name>/  module.tsx (default export defineWebModule) + components
apps/desktop           Tauri 2 shell (src-tauri): loads apps/web; see apps/desktop/README.md
packages/contracts     shared types: domain, WS protocol + HiveEventMap, service interfaces, API zod
                       (+ v2: runners protocol v2/pairing, attachments, search, a2a, core)
packages/hive5-core-client  JSON-RPC client for the hive5-core daemon + FakeCore test double
crates/hive5-core       Rust daemon "hive5-core" (Hive5 Core, PLAN §4b); design in docs/HIVE5-CORE.md
packages/plugin-sdk    marketplace manifest schema, ProviderPlugin / AppPlugin / ToolDefinition
plugins/<slug>/<ver>/  code plugins (provider/app), hot-swappable versions
catalog/<kind>/        marketplace content
docker-compose.yml     hive-postgres (127.0.0.1:5442) + hive-server (127.0.0.1:3560)
```

TypeScript rules (enforced by `tsconfig.base.json`): `strict`, `noUncheckedIndexedAccess`,
`verbatimModuleSyntax` (use `import type`), `erasableSyntaxOnly` (**no enums, no namespaces, no
constructor parameter properties**: Node strips types and cannot run them), relative imports on the
server **must include the `.ts` extension** (`import { x } from './x.ts'`). In the web app use
extension-less imports and the `@/` alias.

## Running

```bash
npm run db:up          # docker postgres (pgvector/pg17) on 127.0.0.1:5442
cp .env.example .env   # set ALLOW_DEV_LOGIN=1 for local work
npm run dev            # server :3560 (node --watch) + vite :5173 (proxies /api /auth /ws /mcp /webhooks)
open http://127.0.0.1:5173   # dev login form on the login page
npm test               # vitest: server (real postgres), web (happy-dom), packages
npm run typecheck && npm run build
```

Dev login with curl:

```bash
curl -s -X POST localhost:3560/auth/dev-login -H 'content-type: application/json' \
  -d '{"email":"ala@example.com","name":"Ala","client":"desktop"}'      # → { token, user, expiresAt }
curl -s localhost:3560/api/me -H "authorization: Bearer $TOKEN"
```

## Server modules

### Registering

`apps/server/src/modules/<name>/index.ts`:

```ts
import { z } from 'zod';
import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { notFound } from '../../sdk.ts';
import { createTasksService } from './service.ts';

/** D86: id = directory name; optional = an org admin may switch it off; requires = hard dependencies */
export const manifest = { id: 'tasks', optional: false, requires: [] } satisfies ModuleManifestInput;

export async function register(ctx: ModuleContext): Promise<void> {
  const service = createTasksService(ctx);
  ctx.services.provide('tasks', service);

  // routes are mounted under /api/<name>
  ctx.app.get('/projects/:projectId/tasks', { preHandler: ctx.auth.requireOrgRole('member') }, async (req) => {
    const org = ctx.auth.org(req);               // { id, role }, resolved & checked by the guard
    const user = ctx.auth.user(req);             // AuthUser
    const { projectId } = z.object({ projectId: z.string().uuid() }).parse(req.params);
    …
  });

  ctx.onReady(async () => { /* start workers / schedulers after every module registered */ });
  ctx.onClose(async () => { /* stop them */ });
}
```

Discovery: every directory in `src/modules` that contains `index.ts` is imported in alphabetical
order and `register(ctx)` is awaited inside a Fastify plugin with prefix `/api/<name>`. A directory
without `index.ts` is ignored. A throwing `register` aborts server start (fail fast). All
`index.ts` files are imported (and their manifests validated) before the first `register` runs.

### Module manifest and the per-org switch (D86)

Every module exports `manifest` next to `register` (`ModuleManifestInput`,
`packages/contracts/src/org-modules.ts`):

- `id`: the directory name (a mismatch aborts start);
- `optional`: `false` = core, always on; `true` = an org admin or owner may switch it off;
- `requires`: hard dependencies (modules that must be on while this one is on). Soft dependencies
  (`services.optional(...)`, actions that are hidden) are not listed. All current manifests have
  `requires: []`: every link between optional modules is soft today.
- `settings` (optional, D94): a zod schema over the environment variables the module reads, in the
  module's `settings.ts`. The core parses it against `config.moduleEnv` before the first `register`
  (a rejected value aborts start) and passes the result as `ctx.settings`; the module types its
  context as `ModuleContext<z.output<typeof schema>>`.

A module without a manifest is treated as core. State per org lives in `org_modules` (core
migration 036; no row = on, default all on). Core provides `ctx.services.modules`
(`ModulesService`: `manifests()`, `isEnabled(orgId, id)`, `list(orgId)`, `offIds(orgId)`,
`setEnabled(orgId, id, on, actor)`), with an in-process cache invalidated on every switch.

| route | who | what |
|---|---|---|
| `GET /api/modules` | member | `{ modules: ModuleState[] }` for the current org |
| `PUT /api/orgs/:orgId/modules/:id` `{ enabled }` | admin, owner | switches an optional module; audited `org.module.toggle`; 409 `conflict` for a core module, 409 `module_dependency` (`details.dependents` / `details.missing`) for a dependency refusal |

- **Guard:** `loadModules` adds an `onRequest` hook to every optional module's scoped instance:
  a signed-in member of the request's org (resolved like `requireOrgRole`) gets **404
  `module_off`** while the module is off there. Requests without a session or for an org the
  person is not in fall through to the route's own guard. Routes a module registers on `rootApp`
  (`/a2a/…`, `/webhooks/<app>`, `/mcp`) are not covered: each module checks
  `isModuleOn(ctx, orgId, id)` there itself and refuses with `moduleOff(id)` (both from `sdk.ts`).
- **Clients:** the WS `hello` carries `modulesOff: [{ orgId, ids }]`; a switch emits
  `modules.changed { orgId, moduleId, enabled, modules }` to the org. Capability `org-modules`.
- **Off means:** data kept, migrations still run, routes 404. A module's agent tools, schedulers
  and listeners skipping the org are added per module (`isEnabled` in its own code).

`ModuleContext` (see `src/core/modules.ts`):

| field | what |
|---|---|
| `app` | Fastify instance scoped to `/api/<name>` (decorators/content parsers you add stay local) |
| `rootApp` | root instance, only for paths outside `/api/<name>`: `/mcp` (knowledge), `/webhooks/<app>` (marketplace) |
| `db` | postgres (porsager) client (see Database) |
| `bus` | typed event bus + WS fan-out (see Events) |
| `services` | cross-module service registry (lazy) |
| `auth` | guards & token helpers (`requireUser`, `requireOrgRole(role)`, `user(req)`, `org(req)`, `verifyToken`, `assertOrgRole`, `getOrgRole`, `createApiToken`) |
| `presence` | `status(userId)`, `isOnline(userId)`, `list(orgId?)` |
| `identity` | users/orgs/projects lookups (`getUser`, `listMembers`, `orgMemberIds`, `getProject`, …) |
| `config` | parsed `.env` (`HiveConfig`), e.g. `config.baseUrl`, `config.dataDir`, `config.catalogDir`, `config.pluginsDir`; module settings are not here: a module reads its own typed `ctx.settings`, parsed from its manifest's `settings` schema (D94). Modules never read `process.env` (PLQ-530, lint rule `hive/no-process-env`) |
| `settings` | this module's settings, parsed by the core from `manifest.settings` (D94); typed via `ModuleContext<S>` |
| `plugins` | `PluginRegistry`: `scan()`, `available()`, `load()`, `activate(slug, ver)`, `deactivate`, `getProvider(id)`, `getApp(slug)` |
| `log` | pino child logger `{ module }` |
| `dataDir` | `<HIVE_DATA_DIR>/<name>` (created), e.g. agents put `users/<id>/claude` and workspaces in their own dirs |
| `audit(entry)` | append to `audit_log` |
| `onReady(fn)` / `onClose(fn)` | lifecycle hooks |
| `onProjectDelete(fn)` | PLQ-631 (D89): remove or unlink the module's own rows of an archived project an admin deletes (`DELETE /api/projects/:id`); runs in the delete's transaction, may return work for after the commit (files on disk) |

### HTTP conventions

- Validate every input with **zod** (`schema.parse(req.body)`); a `ZodError` becomes
  `400 { error: { code: 'validation_failed', details } }` automatically (Fastify's own 400s,
  unparseable JSON, bad content length, too).
- Throw `HttpError` helpers from `sdk.ts` (`badRequest`, `unauthorized`, `forbidden`, `notFound`,
  `conflict`) or `new HttpError(status, code, message, details?)` → `{ error: { code, message, details? } }`
  with that status. Messages are human readable (they reach the UI).
- **Error codes are closed** (PLQ-425): `code` is an `ApiErrorCode` from
  `packages/contracts/src/api-errors.ts` (type-enforced). A new code is added there, never renamed;
  the web client gets a fallback text per code in `apps/web/src/lib/api-errors.ts` (exhaustive
  switch) and treats a code it does not know (newer server) as `unknown`. One mapping
  (`toApiError` in `core/errors.ts`) serialises every thrown value; anything unexpected is `500 internal`
  (message hidden in production). Routes that answer directly use `apiErrorBody(code, message)`.
- Access a missing service → `503 service_unavailable` automatically.
- Return plain JSON objects wrapped in a key (`{ task }`, `{ tasks }`), status `201` for creates.
- Auth: every route needs a guard. `requireOrgRole()` resolves the org from route param `orgId`,
  header `x-hive-org` (the web client always sends it), query `orgId`, else the user's first org.
  For entities that carry `org_id`, load the row and call `ctx.auth.assertOrgRole(user.id, row.orgId)`.
- Webhooks for external systems: one public URL per app,
  **`POST /api/plugins/<app>/webhook?org=<orgId>`** (apps module, D100; `linear` is served by the
  integrations-linear module, which also syncs the board, D97). The raw body is kept for the plugin's signature check
  (JSON and GitHub form deliveries), verified events go to `emitTrigger` of the `appAutomations` port *and* the bus
  event `integration.event`. `POST /webhooks/<app>/<orgId>` (marketplace) is a JSON-only alias with
  the same effects. No session auth. Without `?org=` only a server with one organization accepts a
  delivery. `core/webhook-replay.ts` processes a signed GitHub, Sentry or Linear body once per org (hash of the
  signed body, because delivery ids are in unsigned headers).

### Database

- Client: `ctx.db` (porsager `postgres`). Tagged templates are parameterized:
  `` await ctx.db`SELECT * FROM tasks WHERE id = ${id}` ``. Transactions: `ctx.db.begin(async (tx) => …)`.
- **camelCase mapping**: result columns are converted to camelCase (`created_at` → `createdAt`) and
  the `sql(obj)` insert/update helpers convert camelCase keys to snake_case.
  Write SQL in snake_case, read results in camelCase.
- **Timestamps come back as ISO strings** (`IsoDate`), never `Date`.
- JSONB: pass `ctx.db.json(value)` (or `${JSON.stringify(v)}::jsonb`); reads are parsed objects.
- IDs: `uuid PRIMARY KEY DEFAULT gen_random_uuid()`. Always `org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE`
  on top-level entities so permission checks are one lookup.
- `updated_at` triggers: `CREATE TRIGGER x_touch BEFORE UPDATE ON x FOR EACH ROW EXECUTE FUNCTION hive_touch_updated_at();`
- Full-text: config **`hive`** (simple + unaccent; good for PL/EN):
  `search tsvector GENERATED ALWAYS AS (to_tsvector('hive', coalesce(title,'') || ' ' || coalesce(body,''))) STORED`
  + GIN index; query with `websearch_to_tsquery('hive', $q)`, rank with `ts_rank`, snippets with `ts_headline('hive', …)`.
  Trigram search on names: `gin (hive_unaccent(name) gin_trgm_ops)`. `vector` (pgvector) is available.
- Core tables you may reference (FK) and read: `users`, `orgs`, `org_members`, `projects`,
  `project_repos`, `sessions` (don't touch), `user_settings`, `audit_log`, `plugin_kv`.
- **Project repositories (PLQ-451, D36):** `project_repos` holds a project's 0..N repositories
  (slug, role, description, source `github` / `url` / `path`, GitHub name, default branch,
  exactly one `is_primary` when there are any). Read them with `ctx.identity.listProjectRepos(projectId)`,
  or `listOrgRepos(orgId)`; write only through
  `/api/projects/:id/repos`. The primary repository is mirrored into the legacy
  `projects.settings` keys (`githubRepo`, `repoPath`, `repoUrl`, `defaultBranch`) until every
  reader uses `project_repos`; a client that still PATCHes those keys updates the primary
  repository. Event: `project.repos.updated` (org audience).
- **Task boards (PLQ-452, D36):** a project has 1..N boards (`task_boards`, tasks module, migration
  `405_tasks_boards.sql`): a stream of work, usually one team, with its own columns
  (`task_columns.board_id`, unique `(board_id, key)`). Every task has a `board_id`; numbering stays
  per project (`task_counters`), so a task keeps its key when it moves between boards. Exactly one
  board per project `is_default`: it takes tasks created without a board (API, Linear,
  automations, agents, chat). The optional `team` is a label only. Read boards with
  `ctx.services.tasks.listBoards(projectId)` and columns with `listColumns(projectId, boardId?)`
  (default board when absent). Events carry `boardId`; `task.boards.updated` (project audience)
  follows every board change.
- **No channel default board (D79):** PLQ-459's per-channel default board was removed
  (migration `413_tasks_drop_channel_boards.sql`). "Create task from conversation" has a "Board"
  field (the person's last board, else the project's default board) through
  `GET /api/chat/task-boards`; the `task-board-choice` capability says that `boardId` is accepted
  there (`channel-boards` is retired).
- **Linear teams on boards (PLQ-456, D36):** a board may name a Linear team
  (`task_boards.linear_team`, key or id, unique per project; migration `408_tasks_linear_boards.sql`
  moves a project's `settings.linearTeamId` to its default board). The Linear bridge
  (module `integrations-linear`, D97: `bridge.ts`, routing in `routing.ts`; it reaches tasks only
  through the `tasks` service, the `taskSync` port and the `task.updated` event) sends a new issue to a project
  by the plugin's mapping (Linear project, label, team), then `linearProjectId`, then the boards
  linked to its team (one project only), then the legacy `linearTeamId`, then `*` /
  `defaultProject`; inside the project to the named board, the team's board or the default board.
  Statuses map to the task board's columns and are pushed to the issue team's states. The plugin's
  `repoMapping` fills an empty task repository from labels when it names exactly one.
  Capability: `linear-boards`.
- **Repository routing (PLQ-453, D36):** a task may name its repository (`tasks.repo_id`, FK to
  `project_repos`, cleared when the repository is deleted) and a board its default repositories
  (`task_boards.default_repo_ids`; migration `406_tasks_repos.sql`). A run may name one too
  (`AgentRunContext.repoId`, checked against the run's project and task). The agents module picks
  the repository with `resolveRepoRoute` (`packages/contracts/src/repo-routing.ts`): the run's →
  the task's → the board's single default → the project's only repository. It never falls back to
  the primary repository. When it is still ambiguous, the UI asks before the start ("Assign
  to agent", "Assign task"); a start without a UI waits for a person's answer on a decision card
  (D30) asked in the agent's name before the worktree exists, and the answer is saved on the task.
  No answer = the agent's own directory. `WorkspaceManager` clones per repository
  (`repos/<repoId>`; the pre-D36 `repos/<projectId>` clone is reused for its own origin) and a run
  with a repository but no task gets `workspaces/runs/<runId>`. The system prompt carries the
  project's repository map (data, not authority). Capability: `task-repos`.
- **Device repository paths (PLQ-455, D36):** device runs are routed the same way (a run with
  only a project gets the project's only repository; with several, the agent's own directory on
  the device). The routed repository travels as `RunnerJob.repo {id, projectId, slug, name,
  githubRepo, defaultBranch, primary}`. Hive5 Core maps it through `runner.json` `repos
  {<repoId>: path}` (`runner.configure {repos}`, runner feature `repo_paths`); the old `projects
  {<projectId>: path}` key is the fallback for the primary repository only. A device without
  `repo_paths` gets no job for a non-primary repository: the run fails with "Update
  the app". Settings → Devices → This device asks for one path per repository (per
  project for projects without repositories, older servers and older daemons). Capability:
  `device-repo-paths`. Protocol: `docs/HIVE5-CORE.md` §10.1.
- **Code index per repository (PLQ-454, D36):** `knowledge_code_repos` (knowledge module, migration
  `705_knowledge_code_per_repo.sql`) is keyed by `repo_id` (FK to `project_repos`, cascades with the
  repository; files and chunks cascade with it) and keeps `project_id` for filters. Indexing is
  opt-in per repository; a repository that appears later gets its row on `project.repos.updated`
  (or on the next `GET /api/knowledge/code`) switched on when it is the primary repository and off
  otherwise. The source comes from the repository (`source_kind` / `source` / `default_branch`),
  not from `projects.settings`; mirrors live in `code-index/<repoId>.git`. Search and read take
  `repoId` or `repo` (id, slug or GitHub name; unknown or ambiguous = error), hits carry the
  repository. Routes: `PUT /api/knowledge/code/repos/:repoId`, `POST …/repos/:repoId/sync`; the
  per-project routes act on the primary repository. Capability: `code-index-repos`.
- **Webhooks and CI checks per repository (PLQ-457, D36):** a repository may name its Sentry
  project (`project_repos.sentry_project`, core migration `023_core_repo_sentry.sql`, which moves a
  project's `settings.sentryProject` to its primary repository; the settings key stays as the
  project-level fallback). `apps.withProject` hands a webhook / poll payload to the
  app's registered mapping (D97: modules `integrations-github` and `integrations-sentry` map a
  GitHub `repo` or a Sentry `sentryProject` to the project repository) and sets `projectId` and `repoId`; a
  plugin's own `projectId` is kept and only a repository of that project fills `repoId`, a
  plugin's own `repoId` is dropped. `run_agent` passes that `repoId` as `AgentRunContext.repoId`
  and `create_task` as the task's repository (same project only). Workflow gates: the CI target
  carries `repoId`; a node's `ciRepo` may be a repository slug; `github.ciChecks` takes
  `repoId`. A required check may name a repository, `build@payments` or `build@acme/web`
  (`parseCiCheckRef` in `packages/contracts/src/gates.ts`): it applies only when the gate checks
  that repository (the CI target's, else the task's); unknown repository = it applies. Saving org
  or project rules refuses an unknown repository (400). Capability: `repo-webhooks`.
- **File permission rules per repository (PLQ-458, D36):** the only per-repository scope of v1.
  A run records the repository it works in (`agent_runs.repo_id`, plain uuid, set when the
  workspace or the device route is chosen; NULL = no repository). A file "Always allow" rule
  (`edit_path` / `write_path`) stores that repository (`agent_permission_rules.repo_id`, FK to
  `project_repos`, deleted with the repository; agents migration
  `237_agents_permission_rules_repo.sql`) and matches only runs with the same `repo_id` (NULL
  matches only runs without a repository). Command, MCP and domain rules, autonomy levels (D32) and
  stop rules (D33) stay per project. `GET /api/agents/permission-rules` takes `repoId` and returns
  `repoId` / `repoName` / `repoSlug`; rule options return the run's `repo`. Settings › Autonomy and approvals › Approval rules
  shows the repository of each file rule and filters by it. Capability: `permission-rules-repo`.

### Migrations

- File: `apps/server/src/modules/<name>/migrations/NNN_<name>_<description>.sql`, `NNN` inside your
  range, e.g. `400_tasks_init.sql`, `401_tasks_labels.sql`. Names are validated at startup.
- Applied once, in **global numeric order** across modules, all pending ones in a single
  transaction (no `CREATE INDEX CONCURRENTLY`). Applied files are **immutable** (checksum); add a
  new file instead of editing.
- Cross-module foreign keys only to **lower-numbered** modules (they exist first): e.g. tasks (400)
  may reference chat (100) tables; agents (200) may NOT reference tasks (400); store a plain `uuid`
  instead. Core tables are always available.
- Prefix your tables with the module name when ambiguous (`chat_messages`, `workflow_runs`, …).
- A SQL function used by a generated column, an index or a constraint names the schema of what it calls
  (`public.knowledge_tags_text(…)`): `pg_dump` restores with an empty `search_path` (PLQ-938).
- `npm run migrate` applies migrations without starting the server; the server applies them on boot.

### Services (cross-module calls)

Interfaces: `packages/contracts/src/services/<module>.ts`, `HiveServices` in `services/registry.ts` (`ChatService`, `AgentsService`,
`ProvidersService`, `MarketplaceService`, `TasksService`, `WorkflowsService`, `AutomationsService`,
`KnowledgeService`); their wire types (task columns/comments/activity, agent details/approvals,
workflow artifacts, pickers …) are in `packages/contracts/src/modules.ts`. Provide yours in
`register`, consume others **at call time** and call the typed methods, no duck typing
(`typeof svc.x === 'function'`):

```ts
ctx.services.provide('tasks', service);                     // once
await ctx.services.chat.postMessage({ channelId, author: { kind: 'agent', id: agentId }, body });
const knowledge = ctx.services.optional('knowledge');       // undefined when not loaded
```

Never call another service inside `register()` itself (it may not be provided yet); use
`ctx.onReady` for startup work that needs other services.

Service interfaces have no optional members: a method a service declares is implemented, and
callers check whether the module is there (`ctx.services.optional(...)`), never whether a method
exists. Dependencies are passed at construction (arguments, closures), never wired later through a
setter (D95).

**Layers (D95):** `chat` < `agents` < `tasks` < `workflows`. A module calls lower layers' services
directly; it reaches a higher layer only through a **port** from
`packages/contracts/src/services/ports.ts` (`chatAgents`, `chatTasks`, `chatWorkflows`,
`agentTasks`, `agentWorkflows`, `taskWorkflows`): a narrow `Pick` of the higher service, provided by
the higher module next to its service. `runOrphans` (runners → agents, device runs the server does
not know after a restart) is provided by agents in `onReady`. ESLint `hive/service-layers` checks
production code. A test that replaces a higher module with a fake provides its ports too (the same
object).

What each service offers beyond the basics (all typed in contracts):

| service | notable methods used across modules |
|---|---|
| `chat` | `postMessage`, `getThreadTranscript`, `ensureDirectChannel`, `getChannel`, `getMessage`, `addMembers`, `canRead`, `listChannels` |
| `agents` | `runAgent` (handle with events / cancel; idempotent per `idempotencyKey`; `longFlow` for "Decide and report"), `getAgent(BySlug)`, `listAgents`, `getRun`, `recordDecision` (D57), `checkFlowBudget` / `getFlowBudget` (D57 flow budget) |
| `providers` | account status, login start/complete, limits per user |
| `marketplace` | `install`/`uninstall`/`getInstalled(Item)`, `getAppSettings` (decrypted), `getAppTools`, `runAppAction`, `getWorkflowGraph`, `updateSettings`, `setEnabled` |
| `tasks` | `createTask`/`updateTask`/`getTask`, `listTasks`, `moveTask`, `createFromConversation`, `assignToAgent`, `runWorkflow`, comments, activity |
| `workflows` | `startRun`, `approveGate`, `getRun`, `cancelRun`, `getDefinition(BySlug)`, `listDefinitions`, `listRuns` |
| `automations` | `emitTrigger`, `createAutomation`, `runNow` |
| `apps` | `tools` (app tools with project ↔ repo mapping), `runAction`, `checkAction`, `appSettings`, `registerAppMapping`, `withProject` |
| `knowledge` | `search` / `recall` (hybrid by default when semantic search is on), `write`, `get`, `remember`, `guidelinesFor` |
| `runners` | `resolveDevice`, `deviceRunner`, `supportsFeature` (orphaned device runs go to the `runOrphans` port) |
| `files` | `prepareRunInput`, `toRunAttachments`, `signUrl`/`verifyUrl` (+ server-only blob storage by declaration merging) |
| `a2a` | `listRemoteAgents`, `getRemoteAgent(BySlug)`, `send`, `cancel`, `mentionables` (+ server-only `agentTools`) |

The marketplace, automations and apps extensions reference `@hive/plugin-sdk` types, so they are declared
with declaration merging in `apps/server/src/modules/{marketplace,automations,apps}/types.ts` (server
only; contracts must not depend on the plugin SDK). Test fakes implement only what a test needs and
are cast (`fake as unknown as TasksService`).

### Events & realtime

`ctx.bus` is typed by `HiveEventMap` (`packages/contracts/src/events.ts`):

```ts
await ctx.bus.emit('task.created', { task }, { audience: { project: task.projectId } });
ctx.bus.on('chat.message.created', async ({ message }) => { … });   // in-process listener
ctx.bus.onAny((type, payload) => …);                                 // automations use this
```

- `emit` without `audience` = internal only. With an audience the event is also sent over WS:
  `{ users: [ids] }`, `{ org: id }`, `{ project: id }` (org members), `{ channel: id }`
  (channel members who are in the organization now, resolved by the chat module),
  `{ topic: 'workflow.run:<id>' }` (subscribers), or an array. `{ users: [ids], org: id }` keeps only
  the listed people who are organization members now: use it when the frame carries organization data.
- Listeners run asynchronously and never block the emitter; failures are logged. In tests use
  `await t.bus.idle()` or `await t.bus.waitFor('task.created', pred)`.
- Owners register resolvers/authorizers in `register()`:
  - chat: `ctx.bus.registerAudienceResolver('channel', (channelId) => userIdsOfMembers)`
  - topics: `ctx.bus.registerTopicAuthorizer('workflow.run', async (userId, topic) => canSee)`;
    core already authorizes `user:<ownId>` and `org:<orgId>`.
- Notifications: `notifyUsers(ctx, userIds, { kind, title, body, link })` from `sdk.ts` renders the
  text (`sm(...)`, a plain string or `(locale) => string`) in each person's language and emits one
  `notification` event per person, so nobody sees another person's text; `id`, `createdAt`,
  `hintsFor` and `onlyMembersOf` (an org id: only its current members get it) are optional. A failed emit rejects. The shell shows a toast and, when the window is
  in background, a native notification.

WebSocket (`/ws`, protocol in `events.ts`): auth by cookie, `Authorization: Bearer` or `?token=`.
Client frames: `subscribe`/`unsubscribe` topics, `typing {channelId, threadId}` (forwarded to
other channel members; requires the chat `channel` resolver), `presence online|away`, `ping`.
Server frames: `hello` (with online users), `event`, `presence`, `typing`, `subscribed`, `pong`, `error`.

### Contract revision and capabilities (PLQ-421)

`packages/contracts/src/server-contract.ts` is the single source: `API_CONTRACT_REVISION` (integer)
and `SERVER_CAPABILITIES` (stable string ids such as `dm-tabs`, `herdr`, `limit-pause`). The server
announces both in `GET /api/health`, in the WS `hello` and in the runner hello (`/ws/runner`).

- **Additive change** (new endpoint, new optional field): keep the revision; if the UI must know,
  add a capability id (never rename one). **Incompatible change** (field removed or changes
  meaning): bump `API_CONTRACT_REVISION`.
- The web client keeps what it heard in `lib/server-contract.ts` (every WS hello, every health
  check). A lower server revision shows a persistent strip "The server needs an update (version X,
  Y needed)" with what does not work; a higher one shows "Update the app" (desktop: the
  updater, or how to update a pacman install; browser: reload). The status bar's connection item says the same.
- Gate UI on capabilities, never on versions: `useServerCapability('<id>')` from `@/shell` is
  `true`/`false`, or `null` when unknown (not loaded yet); then keep the old behaviour. When it is
  `false`, hide or disable the feature and say why.

**How long a compatibility gate lives (D147).** Supported versions are the current minor version of the
app and the previous one, from the first release (v0.1.0) on: app 0.3.x works with servers and devices
from 0.2.0. Nothing older than v0.1.0 is supported.

- **Mark:** a capability or runner feature that an older supported version lacks is listed with the
  release that introduced it: `GATED_SERVER_CAPABILITIES` (`server-contract.ts`) or
  `GATED_RUNNER_FEATURES` (`runner-protocol.ts`). `useServerCapability` accepts only listed
  capabilities, so a gate on something every supported server has does not compile. A capability
  that v0.1.0 has needs no gate.
- **Remove:** `scripts/compat-gates.test.ts` fails once every supported version has the
  feature (added in 0.1.1: from app version 0.3.0). The pull request that raises the version then
  removes the gate, its dead branch, texts and tests, and the entry. A new major version (x.0) expires
  nothing by itself; its first pull request decides.
- **Keep announcing:** the id stays in `SERVER_CAPABILITIES` / `RUNNER_FEATURES` and is still sent,
  because older apps read it.

### API responses are validated by the client (PLQ-422)

Response schemas (zod) live only in `@hive/contracts` (`api-responses.ts`, helpers in
`wire-schema.ts`). Each schema is tied to its contract interface with `conforms<T>()`, the server
handler builds the same interface (`return { agents } satisfies AgentsResponse`), so drift on either
side fails `tsc`; `apps/server/test/api-contracts.test.ts` parses the real JSON.

- Web: `api.get(path, schema, opts?)` (and `post/put/patch(path, body, schema, opts?)`,
  `delete(path, schema, opts?)`) parses the 2xx body. A mismatch throws `ContractError` (an
  `ApiError` with `code: 'contract_mismatch'`, `endpoint`, `issues`, the server's and the client's
  `contractRevision` and the server version), logs the issues and raises a strip "The server returned
  unexpected data"; `/api/me` shows a full page with the same message.
- Forward compatible on purpose: loose objects (unknown fields pass through), `tolerantEnum`
  (an unknown value falls back to the option that offers the fewest actions, e.g. approval status →
  `cancelled`, role → `member`, run status → `running`), `droppable` optional sub-objects (a run
  payer with an unknown rule is dropped, not mislabelled), `knownKindArray` (unknown run event types
  are skipped). Deep shapes the client only passes along are `unvalidatedObject<T>()`.
- Escape hatch: `api.get<T>(path, opts?)` without a schema trusts `T` unchecked. New endpoints use
  a schema; migrate an old one when you touch it.
- Migrated: `GET /api/health`, `GET /auth/config`, `GET /api/me`, `GET /api/chat/channels`,
  `GET /api/chat/channels/browse`, `GET /api/chat/channels/:id/messages`, `GET /api/agents`,
  `POST /api/agents`, `PATCH /api/agents/:id`, `GET /api/agents/:id`, `GET|POST /api/agents/:id/runs`,
  `GET /api/agents/runs/:id`, `GET /api/agents/approvals`, `GET /api/agents/approvals/channel/:id`,
  `GET|PUT /api/team/settings`, `GET /api/team/limits`, `GET /api/team/handoffs`,
  `GET /api/team/handoffs/:id`, `POST /api/team/handoffs`, `POST /api/team/handoffs/:id/{decide,cancel}`.
- Not migrated yet (unchecked `api.get<T>`): the rest: chat (directory, channel detail, members,
  threads, transcripts, conversations, search, reminders, attachments, pins, router log, canvas),
  agents (options, usage, activity, providers, limits, limit pauses / chain brakes, feedback,
  proposals, memories, approval decisions), org members and projects, tokens, dashboard / inbox,
  tasks, workflows (incl. workflow approvals), automations, marketplace, knowledge, runners /
  devices, a2a, features, sidebar layouts, profile mutations.

### Auth model

- Google OAuth (authorization code + PKCE + nonce, id_token verified against Google JWKS),
  allowlist `HIVE_ALLOWED_EMAILS` / `HIVE_ALLOWED_DOMAINS` (empty = nobody), first user → owner of
  a new org (`HIVE_ORG_NAME`), next users → members of the oldest org.
- Org invites (PLQ-477, D41, table `org_invites`): an e-mail with a valid pending invite, or one
  that belongs to an org through an accepted invite, signs in without the allowlist; on login every valid invite is
  accepted and the person joins that org with the invited role (`Identity.ensureMembership`). The
  allowlist fallback to the oldest org skips people an admin removed (`org_member_removals`); a new
  accepted invite clears that. Removing someone from their last org revokes their sessions.
  Accepting by address needs a proven mailbox, so only Google does it. A password sign-up or sign-in accepts just
  the invite whose single-use token it sends (`inviteToken`, D150); `org_invites.token_hash` keeps its SHA-256
  and creating or resending an invite returns the token once. The first Google login of a password account
  clears the password and revokes its sessions and tokens (`Identity.clearUnverifiedPassword`).
- Sessions are opaque tokens `hive_…` (only an HMAC is stored). Browser: httpOnly cookie
  `hive_session`. Desktop/mobile: `Authorization: Bearer`. Personal API tokens (client `api`,
  Settings → API tokens) authenticate MCP and scripts. They never decide for a person or widen what
  agents may do without asking: such a route calls `requirePersonInApp(auth.user(req))` from the SDK
  (403 for client `api`, D151). An API token cannot create another one.
- Web flow: `GET /auth/google/start` stores a hash of `state` in the short-lived httpOnly cookie `hive_oauth_state`, and
  the callback needs it, so a callback link works only in the browser that started the login. A start on another
  host name first moves to the host of `HIVE_BASE_URL`, where the callback arrives. Native clients have PKCE instead.
- The desktop app drops its session token when the server origin changes and when the server answers
  401 `unauthorized` to it.
- `GET /api/me/password` says whether the account can change its password; `POST /api/me/password
  {currentPassword, newPassword}` changes it and ends every other session and API token (D161).
  Every way to change or clear a password sets `users.password_changed_at`; A2A tokens (D157) made before it are not valid.
- Desktop flow: `GET /auth/google/start?client=desktop&redirect=<hive5://auth | http://127.0.0.1:<port>/…>&challenge=<S256>`
  → Google → `/auth/google/callback` → redirect with one-time `code` (120 s) → `POST /auth/exchange {code, verifier}` → `{ token, user, expiresAt }`.
- `ALLOW_DEV_LOGIN=1` enables `POST /auth/dev-login {email, name?, client?}`. `loadConfig` refuses it in
  production and when `HOST` or `HIVE_BASE_URL` is not loopback (`core/startup-guards.ts`; `NODE_ENV=test`
  is exempt).
- First-run setup and password login (PLQ-523, D50): while the server has no users,
  `GET /api/setup` answers `{ needsSetup: true }` and `POST /api/setup/admin {token, email, name,
  password, client?}` creates the org and its first account (role `owner`) and signs it in like
  any login. `token` is `HIVE_SETUP_TOKEN` (prefix `hive_setup_`) or, without it, a token generated
  at startup and logged once; only its SHA-256 is kept, in memory, and it stops working once any
  account exists (a first Google or dev login closes setup too). `POST /api/auth/password {email,
  password, client?}` signs in accounts that have a password (`users.password_hash`, scrypt from
  `node:crypto`, `core/auth/passwords.ts`); it never creates an account and admits only existing
  members or the invite whose token is sent (no allowlist fallback). `GET /auth/config` says `password: true`
  when an active account has a password. Both POST routes are limited to 10 attempts per IP and
  minute. Errors: `invalid_setup_token`, `already_set_up`, `weak_password` (under 12 characters),
  `invalid_credentials`.
- Roles: `owner > admin > member` (`roleAtLeast` in contracts).

Core REST: `GET /api/health`, `GET /api/me`, `PATCH /api/me/settings`, `GET|POST|DELETE /api/me/tokens`,
`GET|POST /api/me/password`, `GET /api/orgs`, `PATCH /api/orgs/:orgId`, `GET /api/orgs/:orgId/members`,
`PATCH|DELETE /api/orgs/:orgId/members/:userId`, `GET|POST /api/orgs/:orgId/invites`,
`POST /api/orgs/:orgId/invites/:id/resend`, `DELETE /api/orgs/:orgId/invites/:id`, `GET|POST /api/projects`, `GET|PATCH /api/projects/:id`, `GET /api/audit`.

### Plugins (provider / app code)

- `plugins/<slug>/<semver>/manifest.json` (+ entry `index.ts`), schema in
  `packages/plugin-sdk/src/manifest.ts`. Default export: `defineProviderPlugin(host => ProviderPlugin)`
  or `defineAppPlugin(host => AppPlugin)` (interfaces in `packages/plugin-sdk/src/types.ts`).
- `ctx.plugins.load(slug, version?)` imports a version once; `activate(slug, version)` switches the
  active version and disposes others → updates without restart. Highest version is active by default.
- Tools for agents are provider-neutral `ToolDefinition`s (zod input schema + handler); the agents
  module offers them to device runs through the run-scoped MCP server. Apps expose tools/actions/webhooks/sync jobs.
- `createPluginKv(db, plugin, orgId)` (from `sdk.ts`) implements `PluginKv` on the `plugin_kv` table.
- Marketplace content: `catalog/<kind>s/<slug>/<semver>/manifest.json`; `sha256` = `hashPluginDir(dir)`
  from `@hive/plugin-sdk/node` (all files except manifest.json).

### Shared server helpers

- Secrets at rest: `createSecretBox(secret, info, format?)` from `sdk.ts` (AES-256-GCM). The default
  format `hkdf-v1` derives the key with HKDF-SHA256 (salt `hive` unless given) and writes
  `v1.iv.tag.ct`; `sha256-bare` (runner pairing and Tailscale credentials) keeps the older
  `sha256("info:secret")` key and `iv.tag.ct`. `encrypt` / `decrypt` / `isEncrypted` use the
  `{ $enc }` envelope stored in JSON columns. The `info` string of a module never changes: data
  sealed with it must stay readable (each module tests a stored ciphertext).
- Text written by people or agents that goes into a prompt: `quotedData(tag, text)`, `neutralizeMessageBody`, `promptLine` and
  `promptName` from `sdk.ts` (`core/prompt-data.ts`); it is quoted data and cannot close its block.
- Patterns a user wrote never run on the event loop: `regexSandbox.matcher({ lane, … })` from `sdk.ts`
  runs them in one worker with a hard time limit per match and in total; lanes (one per org) take turns.
- Per-key serialisation: `createKeyedLock()` from `sdk.ts` runs work for the same key one after
  another (a failure does not block the next one) and forgets a key once its queue is empty.



```ts
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

let t: TestApp;
beforeAll(async () => { t = await createTestApp({ modules: ['tasks'] }); });   // fresh migrated DB
afterAll(() => t.close());

it('creates a task', async () => {
  const { token, user } = await t.login('ala@example.com');                  // dev login (first = owner)
  const res = await t.app.inject({ method: 'POST', url: '/api/tasks/…', headers: t.bearer(token), payload: {…} });
  expect(res.statusCode).toBe(201);
});
```

- Each test file gets its own database cloned from a per-run template that has **all** modules'
  migrations; parallel `npm test` runs (several agents at once) don't interfere.
- Load other modules you depend on (`modules: ['chat', 'tasks']`) or provide a fake:
  `t.services.provide('chat', fakeChat)` right after `createTestApp` (only if that module is not loaded).
- Server settings go through the config: `createTestApp({ modules: ['team'], env: { HIVE_TEAM_BACKGROUND: '0' } })`.
  Setting `process.env['HIVE_…']` in a test does not reach the server (the config is built from
  `env` only) and is a lint error (`hive/no-process-env`; variables read by a plugin, such as
  `HIVE_CODEX_BIN`, are allowlisted in `tools/eslint-config/index.mjs`). A new module setting goes into
  that module's `settings.ts` schema (read as `ctx.settings`, D94); a core setting into the schema in
  `apps/server/src/core/config.ts`.
- For WebSocket tests see `apps/server/test/bus.test.ts` (`t.app.listen({ port: 0 })` + `ws`).
- Run only server tests: `npx vitest run --project server`; one file: `npx vitest run apps/server/src/modules/tasks`.
- No network in tests: inject fakes (Google client, provider plugin, fetch).

## Web modules

`apps/web/src/modules/<name>/module.tsx`:

```tsx
import { createRoute } from '@tanstack/react-router';
import { KanbanSquare } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { TasksPage } from './TasksPage';

export default defineWebModule({
  id: 'tasks',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/tasks', component: TasksPage }),
    createRoute({ getParentRoute: () => parent, path: '/tasks/$taskId', component: TaskPage }),
  ],
  navItems: [{ to: '/tasks', label: 'Tasks', icon: KanbanSquare, order: 20 }],
  sidebarSections: [],      // { id, nav: '/tasks', order, component, filters? }: entity lists in the sidebar (Chat, Tasks; D59)
  settingsSections: [],     // { id, panel, label, hint, scope, keywords?, order, minRole?, component, useValue?, subview? }: a section of one of the shell's panels in /settings (D105, D212)
  Provider: undefined,      // context provider around the authenticated app
  Background: undefined,    // mounted once (global listeners, badge sync …)
});
```

- Modules are discovered by `import.meta.glob('./modules/*/module.tsx', { eager: true })`.
  For heavy pages (React Flow, kanban) lazy-load components: `component: lazyRouteComponent(() => import('./WorkflowEditor'))`.
- Route params: `const { taskId } = useParams({ strict: false }) as { taskId: string }`.
  Links: `<Link to="/tasks/$taskId" params={{ taskId }}>`.
- Desktop shell (PLQ-493, D44, D59): one sidebar lists every nav item by name (badges from
  `useBadge`) and only the sections; `placement: 'footer'` items (Marketplace, Support, Settings) and
  the user menu sit at the bottom. ⌘\ collapses it to icons with tooltips (remembered per user/device).
  A section's sub-pages, views and categories are tabs at the top of its screen: `<NavTabs>` from
  `@/ui`, one link per tab to its own route (path or `?tab=`), counters on the tab (`count`). Only Chat
  (channels, DMs) and Tasks (boards) nest entity lists (`sidebarSections`) below their row. A top bar
  holds the sidebar toggle, org / project switcher, search, and `<TopBarSlot name="center|actions|panel">`
  for screens. `NavItem.match` adds path prefixes to a section.
- Nav order: Dashboard 1, Chat 10, Tasks 15, Review 17 (D228, on a phone under More), Agents 20 (PLQ-963), Workflows 30, Automations 40, Knowledge 50, Files 55, Marketplace 60
  (Settings is core). Chat sidebar order: Unread 5, Channels 10, Messages 20.
- **Import only from `@/shell`, `@/ui`, `@hive/contracts` and your own module.** `@/shell` exports:
  `useSession()` (`user`, `org`, `orgs`, `projects`, `project` (current or null), `setProject`,
  `hasRole`, `settings`, `updateSettings`), `api` (`get/post/put/patch/delete`, sends cookie or
  bearer + `x-hive-org`, throws `ApiError` with a readable message), `ws`, hooks `useWsEvent(type, fn)`,
  `useWsTopic(topic)`, `useWsStatus()`, `usePresence(userId)`, `useOnlineUsers()`,
  `useTyping(channelId, threadId?)`, `queryClient`, `coreKeys`, `platform`,
  sidebar building blocks `SidebarHeading`, `SidebarItem`, `SidebarAddButton`, and `PickProjectState`.
- **Project context (D36, PLQ-460):** the top bar's project (`useSession().project`, stored as
  `UserSettings.currentProjectId`) is the only project context. Screens that show one project's data
  (Dashboard, Inbox, "Ask an agent", Tasks, Knowledge › Rules) read it and have no project select of
  their own; a screen that needs one project shows `PickProjectState` while the top bar says
  "All projects". Forms that assign an entity to a project (new channel, task from a message,
  "Assign task", workflow and run, automation, knowledge scope, rules, device paths) keep their own
  field; it starts from the top bar's project, except the org-or-project scope pickers of stop rules
  and gate rules, which start at the organization. The board is chosen only on Tasks. The old `UserSettings.dashboard.projectId` is gone:
  core migration 025 removes it and `PATCH /api/me/settings` drops it from every write.
  Nothing reachable from `@/shell` may import `src/app/modules.ts` (would create an import cycle).
- Data: TanStack Query with keys prefixed by the module (`['tasks', projectId]`); invalidate on WS events:

  ```ts
  useWsEvent('task.updated', ({ task }) => queryClient.invalidateQueries({ queryKey: ['tasks', task.projectId] }));
  ```
- Typing indicator: `ws.sendTyping(channelId, threadId)`; read with `useTyping(channelId)`.

### UI kit (`@/ui`)

`Button` (variants primary/secondary/outline/ghost/danger, sizes sm/md/lg/icon/icon-sm, `loading`, `icon`),
`Input`, `Textarea`, `Select`, `Field` (label/help/error render-prop), `Switch`, `Dialog`, `ConfirmDialog`,
`Menu` (dropdown with keyboard nav), `Avatar` (initials/image/emoji, `kind: 'agent'` = rounded square,
`status` dot), `Badge`, `CountBadge`, `StatusDot` (agent `working|blocked|done|idle`, presence
`online|away|offline`, labels in `STATUS_LABEL`), `Tabs`, `Markdown` (GFM, external links via
`platform.openExternal`), `EmptyState`, `toast.success|error|info|warning()` (+ `Toaster` mounted by
the shell), `Spinner`, `FullPageSpinner`, `Card`, `PageHeader`, `Kbd`, `cn()`.

Design tokens (Tailwind utilities from `styles.css`, auto dark mode): `bg-bg`, `bg-surface`,
`bg-surface-2/3`, `text-fg`, `text-muted`, `text-subtle`, `border-border`, `bg-accent`,
`text-accent-fg`, `bg-accent-soft`, `text-danger`/`bg-danger-soft`, `text-success`, `text-info`,
`bg-sidebar*`, `bg-status-working|blocked|done|idle`, `shadow-pop`, `animate-pop-in`.
Don't hardcode hex colours; use `dark:` only when a token is not enough.

### Platform adapter (`platform` from `@/shell`)

| call | browser | Tauri desktop / mobile |
|---|---|---|
| `platform.kind` / `isNative` | `'web'` | `'desktop'` / `'mobile'` |
| `openExternal(url)` | new tab | system browser |
| `notify({ title, body, link })` | Notification API | native notification |
| `setBadge(n)` | `(n) Hive5` title | dock/taskbar badge + tray tooltip |
| `isForeground()` | visible & focused | same |
| `serverUrl()` / `absoluteUrl(path)` / `wsUrl()` | same origin | configured server |
| `token()` | null (cookie) | bearer from OS keychain |
| `checkForUpdate()` | null | Tauri updater |
| `updateMethod` | `inApp` (unused) | `inApp`, or `pacman` for the Arch package (D198) |

### Web tests

`apps/web/src/**/*.test.{ts,tsx}` run in happy-dom (`@testing-library/react` available).
Mock the network with `vi.stubGlobal('fetch', …)`. Example: `src/lib/ws.test.ts`.

## Catalog formats (marketplace ↔ engines)

- `catalog/workflows/*/workflow.json` is written in the React-Flow style (`type`, `data`); the
  marketplace validates it (`formats.ts` → `workflowFileSchema`) and converts it with
  `toWorkflowGraph()` / `getWorkflowGraph()` to the contracts `WorkflowGraph` (`kind`, `label`,
  `config`) the engine runs; `workflows/graph.ts#normalizeGraph` accepts both spellings.
  `apps/server/test/catalog-formats.test.ts` asserts that both converters agree node by node and
  that every catalog workflow validates in the engine.
- `catalog/automations/*/automation.json` (slug references, `{{settings.*}}`, `replyTo`,
  `noChangesMarker`, `dedupeKey`) is validated by the marketplace and converted by
  `automations/catalog-file.ts#fromCatalogFile`; the same test checks no action is dropped.
- The server loads a code plugin only when its manifest pins a matching `sha256` and the folder has nothing the hash does not cover
  (`node_modules`, hidden files, links), and checks the files again right before the import (PLQ-893).
- Code plugins (`plugins/<slug>/<ver>`) pin `manifest.sha256` (`hashPluginDir`); the test fails if
  a released version's files change; bump the version instead.

## Workflow engine notes

- Agent outputs feed conditions through a trailing ```` ```json ```` block → `nodes.<id>.output.*`.
- A failed (or stuck) **agent/action step can be completed by hand**:
  `POST /api/workflows/runs/:runId/steps/:nodeId/complete { output, comment? }`: opens a new
  attempt, stores the text as `output.result` (+ JSON block fields), saves the node's artifact and
  continues the run (UI: "Complete manually" in the run view). Without `output` the same endpoint
  completes `human_task` steps.
- Steps with `workspace: 'none'` run in the agent's scratch dir even when the run has a task;
  otherwise a task run uses the git worktree `<HIVE_DATA_DIR>/workspaces/<taskId>`.

## Continuous integration

`.github/workflows/ci.yml`: typecheck + web build + `npm test` against a pgvector Postgres service
(with `HIVE5_CORE_BIN` → the hive5-core binary conformance test), `cargo test` + clippy of
`crates/hive5-core`, the root run-as tests (`sudo`), and Hive5 Core on `windows-latest`. Locally:
`scripts/core-root-test.sh` (root tests in a container) and `scripts/core-windows-check.sh`
(Windows type-check in a container).

## End-to-end smoke test

`scripts/e2e-smoke.ts` (`npm run smoke`, needs `ALLOW_DEV_LOGIN=1` and a fresh database) drives a
running server over HTTP + WebSocket: dev logins, public/private channels + DM with realtime
delivery, thread → task (transcript kept), kanban move, marketplace install with dependencies,
Feature delivery up to and through the first approval gate (without a Claude account an agent step
waits as `blocked` with `payerBlocked: no_account`, D9; `no_runner` without a device), knowledge search + `/mcp`, an
automation run, and the v2 parts: chat attachments, semantic knowledge search (or the full-text
fallback), A2A against a fake v0.3 peer served by the script (+ a published Hive5 agent card), and a
device runner (`hive5-core pair` + `hive5-core runner`, fake or (`SMOKE_CLAUDE=$(which claude)`)
real Claude Code: one turn + one ask-first approval), the dashboard and a team handoff request,
plus v3 (PLAN §15.1): reminder → firing, archiving a temporary channel (time shift
through `SMOKE_DATABASE_URL` of the test instance's database), a followed thread + "Also send to channel",
an agent call policy refusal, `!stop`, the gate rules card with an agent's opinion, a channel from a template with
a document, a document conflict (409) and the Inbox. On the test instance set
`HIVE_CHAT_REMINDER_TICK_MS=1000 HIVE_CHAT_TTL_SWEEP_MS=1000`. Agent governance (PLQ-439): consent
rules (D25), stop rules (D33), autonomy levels (D32), plan-first (D35) and decision requests with a
decision token (D30) over the API; with the fake device CLI also on real tool calls (a rule created
from an approval, autonomy Auto, a stop rule that waits even with Full, a read-only plan-first run) and
"Decide and report" (D57, PLQ-561): the fake CLI calls `request_decision` / `ask_choices` through the
run-scoped MCP (`hive:<tool>:<json>` lines), the recommended options are recorded and reported (one
Inbox item per flow under "Agent decisions"), "OK, keep it", "Change to" (a revision turn paid by the
clicker, a second click 409), a flow budget park with "Continue", a workflow decision point that
takes the recommended edge (the fake CLI answers a `reply:` line) and its "Change to" revision run, and
a personal API token refused (403). Devices call the run MCP at `<HIVE_BASE_URL>/mcp/run`: leave
`HIVE_BASE_URL` unset on the test server (it then follows `PORT`) or point it at that server; another
instance answers the run token with 401 (PLQ-646).
D60 (PLQ-578): agent steps before a device exists wait with `payerBlocked: no_runner`, and with the real
`hive5-core` paired as Ala's device: the device reports its provider login (`device.providers`), a chat
@mention runs on it, a GitHub-signed webhook starts a workflow whose agent step runs on the author's
device with the network restriction forced (b1, an unsigned delivery is refused), a code result is
reviewed, accepted, committed and pushed on the device (a mapped repository with a bare `origin`, i1),
a person without a device is blocked at once, and with the runner stopped a run waits 30 minutes
and, with the deadline moved through `SMOKE_DATABASE_URL`, is blocked with
`no_runner`. The judge job on the device is the workflow draft check. With the real Claude CLI the chat
and review checks are skipped (fewer real turns). Start the server with `HIVE_LIMIT_PAUSE_SWEEP_MS=1000`
so the expired wait is picked up quickly.
Parts that cannot run are printed as skipped (`N ok, M skipped, K failed`), never as passed.
`--screenshots <dir>` adds Playwright screenshots (system Chrome, light/dark, desktop/phone) and
fails on page errors or horizontal overflow. The A2A part registers a peer on 127.0.0.1, which the
outbound SSRF guard blocks unless the server runs with `HIVE_A2A_ALLOWED_PRIVATE_HOSTS=127.0.0.1`
(only for such a throwaway test server); without it the remote agent checks are skipped with that
hint.
Environment: `HIVE_URL` (default `http://127.0.0.1:3560`), `SMOKE_ADMIN` (the first dev user, an
owner of the org; default `ala@smoke.test`), `SMOKE_PEER_HOST` (a public address of this machine for
the A2A peer instead of the allowlist), `SMOKE_HIVE5_CORE_BIN` (default
`crates/hive5-core/target/{release,debug}/hive5-core`; the device part is skipped without it),
`SMOKE_SEMANTIC_WAIT_MS` (default 120 s). Exit code 0 means every check passed.

## Desktop / mobile

`apps/desktop` is a thin Tauri 2 shell around the web build (details and Linux packages in
`apps/desktop/README.md`). `npm run desktop:dev` / `npm run desktop:build`. Anything native that a
module needs must be added to the platform adapter (+ Rust command/capability) by the foundation
owner; modules never call Tauri directly. Mobile (iOS/Android) will reuse the same UI, so keep
pages responsive (`md:` breakpoints, no hover-only actions, touch-size targets).

## Deployment

`sg docker -c 'docker compose -p hive up -d --build'` → `hive-postgres` (volume `hive-pg`,
127.0.0.1:5442) and `hive-server` (image from `apps/server/Dockerfile`: Node 26 and git; serves the built web UI; processes in `docker/README.md`; 127.0.0.1:3560; volume `hive-data` at `/data` = `HIVE_DATA_DIR`;
migrations run on boot). Exposed through `tailscale serve --bg --https=10000 http://127.0.0.1:3560`.
Config via `.env` (see `.env.example`); the container forces `NODE_ENV=production`,
`HIVE_BASE_URL=${HIVE_PUBLIC_URL}` (required in `.env`; empty = hive-server refuses to start) and
`ALLOW_DEV_LOGIN=0`. Desktop releases: `.github/workflows/release.yml`
(tags `v*`: unsigned build, then signing in the `release` environment, D167 and D168; draft release
for macOS arm64/x64, Windows, Linux; macOS/Linux bundles
contain the `hive5-core` sidecar, Windows is client-only until hive5-core has a named-pipe transport).
`POSTGRES_PASSWORD` in `.env` (`docker/rotate-postgres-password.sh`); without it compose falls back
to the legacy default.
Never touch containers, volumes or ports on the host that are not Hive5's.
