# Server module: `agents`

**Owner:** the `agents` module agent. Work only inside `apps/server/src/modules/agents/` (and
`apps/web/src/modules/agents/` for the UI). Shared files (core, contracts, plugin-sdk, shell) are
read-only for module agents. See `docs/ARCHITECTURE.md`.

## Scope
Agents (PLAN §4) and users' AI accounts (PLAN §5): agent definitions, working/blocked/done/idle statuses, runs dispatched to a device of the payer, hive tools through the run-scoped `/mcp/run`, guidelines injected into the instructions, result reviews.

## Contract
- Entry: `index.ts` exporting `register(ctx: ModuleContext)` (types from `../../sdk.ts`).
  The module is skipped until `index.ts` exists.
- Routes: `ctx.app` is mounted at **`/api/agents`**.
- Migrations: `migrations/NNN_agents_<opis>.sql`, numbers **200-299**.
- Services: provides `agents` (AgentsService) and `providers` (ProvidersService, on top of `ctx.plugins.getProvider()`): interfaces in `packages/contracts/src/services/agents.ts`.
- Events: `agent.*` from `HiveEventMap` (`packages/contracts/src/events.ts`); add new ones with
  `declare module '@hive/contracts'` inside this module.
- Web: /agents, sidebar: Agents (30) with status dots; settings panel "AI accounts".
- Tests: `*.test.ts` next to the code, using `createTestApp({ modules: ['agents'] })` from
  `apps/server/test/helpers.ts`.

## Implementation notes (v1)

- **Avatar** (D113, PLQ-709): `bee:<n>` (a chosen bee hue), an image URL of at most 2000 characters or an uploaded
  PNG / JPEG / WebP data URL of at most 16 000 characters (`AVATAR_MAX_LENGTH`); other data URLs (SVG) are refused.
  Stored emoji stay as they are and the UI ignores them.
- **Services**: `agents` (base `AgentsService` + module extras in `AgentsServiceImpl`: `getAgentDetails`, `createAgent`, `updateAgent`,
  `installFromManifest`, `cancelRun`, `getHandle`) and `providers` (+ `info`, `update`, `userContext`, `plugin`).
- **Server-side git on workspaces** (PLQ-747, AGENTS.md §6): reviews never run git in the agent's repository. Snapshots, result commits, diffs, merge commits and pushes run in a server-owned git dir per workspace (`<HIVE_DATA_DIR>/review-git/<hash>`, `workspace-git.ts`, deleted with the workspace) with `GIT_WORK_TREE=<workspace>`, no system or global config, no commit-graph, multi-pack index or bitmaps, the workspace objects as a checked alternate, and paths walked without following symbolic links; `HEAD` and branch refs are read as data; a worktree must link back to itself and belong to a repository of its own project (`trustedCommonDirs`); a merge requires the review branch and history and pushes to the URL stored for the repository, never to the workspace `origin`. Open (owner decision pending): in worktree mode the shared base repository (fetch, `worktree add/remove/prune`) still runs git with its own config, which an agent that can write outside its worktree could change; those calls only get `HARDENED_GIT_ARGS` and, for fetch, fixed upload-pack, ssh, credential and protocol settings. Every git call runs with an allowlisted env (`gitEnv`). Operations on one workspace run at the same time (recording a result while someone comments), so the mirror's `alternates` and `exclude` files are written only when their content changes and replaced in one step (PLQ-923).
- **runAgent context**: `projectId`, `taskId` (→ git worktree `<HIVE_DATA_DIR>/workspaces/<taskId>` on branch
  `hive/task-<n>`), `repoId` (PLQ-453, D36: the run's repository; without a task →
  `workspaces/runs/<runId>` on `hive/run-<id>`). The repository comes from `repo-routing.ts`: run → task → the board's
  single default → the project's only repository; ambiguous → a decision card in the agent's name before the worktree
  exists, the answer is saved on the task, no answer = the agent's directory. D102: a run with only `projectId` (no task,
  no `repoId`) gets the project's only repository (`planRunRepo`, source
  `project`); several repositories → the agent's directory and a note pointing at the composer repository chip, no
  question; a run from a DM or group DM (`channelId` of a direct channel, or an unknown channel) never gets one this way. Base clones: `repos/<repoId>` (the
  pre-D36 `repos/<projectId>` is reused for its own origin); projects without `project_repos` rows still use
  `project.settings.repoPath | repoUrl | githubRepo`. `channelId/threadId` (default target of
  `post_message`), `transcript` (added to the system prompt unless already in the prompt), `conversationKey`
  (resume the provider session of the previous run with the same key, agent and user), `runnerTarget` (`server` | `my-device` | `device:<id>`).
- **Run project** (PLQ-609, migration 284): `agent_runs.project_id` is set when a run starts (`run-project.ts`
  `resolveRunProject`): the run's own `projectId`, else the task's, the workflow run's or the chat channel's project
  (only a project of the run's organization; null = no project). The context and read access stay as they are; the
  Hive5 tools stay inside the project (PLQ-614, below). `GET /api/agents/runs` and `GET /api/agents/:id/runs` take
  `?projectId=<id>` or `?projectId=none`; the web lists default to the top bar project (`useProjectScope` in the shell).
- **Provider and model per run** (PLQ-539): `runAgent({ provider?, model? })` runs one run on another provider / model
  than the agent's settings (`run-model.ts`). An override is checked against the provider's manifest (unknown or
  coming-soon provider, or a model the provider does not list: HTTP 400, no run row); a provider override without a
  model takes that provider's first (recommended) model. `agent_runs.provider/model` record what the run used, and
  everything after the start (runtime choice, account and limit checks, the 95 % pause, plan-first support, usage,
  restarts and resumes) follows the run, not the agent. A provider session is resumed only on the provider that created
  it (`findConversationSession` / `findRunSession` filter on `provider`). The run handle carries `provider` / `model`.
- **Reviewer models** (PLQ-540, PLQ-541, D52): `agents.review_models` (migration 243) holds the agent's reviewer rule
  (`ReviewerSpec[]`, up to 3; a single run uses the first, a workflow review step runs all and merges them);
  `context.otherReviewers` makes "different from the author" avoid the models other reviewers of the same review took; `runAgent({ reviewer })` overrides it (`null` = none) and an explicit
  `provider` / `model` overrides both. `#chooseReviewer` resolves "different from the author" with `chooseReviewer`
  (contracts): authors = `context.authorModels` + the runs behind the task's result versions
  (`codeAuthorsOfTask`); candidates = available providers, skipped when the payer has no account
  or a window is at or above 95 %. A concrete reviewer is used as is (the payer check blocks it, D9). The choice is
  stored in `context.reviewer`, put on the handle and said in the transcript (`thinking` event).
- **Review UI data** (PLQ-542, D28, D52): result versions carry `author` (provider / model of the run that wrote
  them) and `reviewers` (runs with `context.reviewer` in the review's task, started after the version and before the
  next one, only those the viewer may read; partial index `agent_runs_review_task_idx`, migration 251). The batched
  work summaries (`GET /runs/summaries`) add `review` (`reviewLineOfRun`: models, verdict, findings count) for the
  chat card. Findings are parsed from the reviewer's answer with `reviewViewOfRun` (contracts, untrusted text).
- **Device limit readings** (D129, `device-events.ts`): `runner.device.limits` is stored with
  `recordLimits(owner, provider, limits, {deviceId})` under the device's account key, each window with its own
  `fetchedAt`; untrusted, only feeds the meters and the existing limit checks.
- **Accounts** (PLQ-576, D60, `providers.ts`): the server keeps no provider login. `providers.status` answers "has an account" from the person's own
  devices (`RunnersService.providerLogins`, the device's `device.providers` report, HIVE5-CORE.md §10.9): a device
  reporting `loggedIn: true` counts, so does one that never reported (older app; the device checks its login when
  the run starts); `source: 'devices'`, `devices`, `serverLogin {stored, allowed}`. Sign-in on the server
  (`/login`, `/login/complete`) answers 409 `server_login_disabled`; `limits` returns only the stored readings
  pushed by device runs (`rate_limit` events), never a CLI read; each reading carries `origin` (`device` with its
  name, from the run's `runner`, or `server` for old readings). Logins stored for the removed server
  runtime (`<HIVE_DATA_DIR>/users/<userId>/<provider>`) are never read for a run and never deleted
  automatically: `DELETE /providers/:provider/server-login`
  (the person's own; `/logout` does the same) and, for org admins, `GET|DELETE /providers/server-logins`
  (counts per provider; removes every org member's, audited `provider.server_logins_removed`). The payer check of
  a decision change (`decision-changes.ts`) reads the same status.
- **Status**: raw `agents.status` + `turn`; per-user `agent_seen.seen_turn` turns `done` into `idle` (`POST /:id/seen`).
- **Run status sets**: `ACTIVE_RUN_STATUSES` / `TERMINAL_RUN_STATUSES` come from `packages/contracts/src/runs.ts`; `DISPATCHED_RUN_STATUSES`
  (`status.ts`) leaves out `waiting_for_runner` (such a run has no session and survives a restart). SQL that can use a partial index on
  `status` takes them through `runStatusLiterals`: a generic plan cannot match a bound parameter to the index predicate.
- **Choice cards**: `ask_choices` posts a question with lettered options (A–F) into the run's conversation (read-only tool, no
  approval); the person's answer comes back as their chat reply and starts the next turn (see `chat/README.md`).
- **Decision requests** (PLQ-432): `request_decision` posts a choice card with `metadata.choices.decision` into the run's
  conversation (no conversation: the DM with the acting user) and **blocks the tool call** until a person answers, the time
  runs out (default 30 min, max 24 h → `{status: 'timed_out'}`) or the run stops (the card is withdrawn). Returns
  `{status, choice, key, text, answered_by, answered_at}`; the answer posts no reply, so no new turn starts. Over `/mcp/run`
  calls of `request_decision` / `request_approval` and of every tool with side effects are answered as SSE with a `: keepalive` comment every 20 s (Node's fetch
  drops a silent response after 300 s). Rows and HTTP live in the chat module (`chat/decisions.ts`).
- **Approvals**: `ask_first` tool calls and the `request_approval` tool create `agent_approvals` rows; run/agent become
  `blocked`; `POST /api/agents/approvals/:id {decision, comment, lesson?}` (acting user or admin). Approvals do not
  expire: they stay pending until decided or until the run ends (then `cancelled`), so the cards show how long the
  request has waited, not a countdown. See "Approvals in the conversation" below.
- **Live stream**: WS topic `agent.run:<runId>` (`agent.run.event`); transcript `GET /api/agents/runs/:runId` (all events except text deltas).
- **Marketplace**: `marketplace.installed|updated|uninstalled` with `kind: agent` create/update/archive agents
  (`source: marketplace`). An update never widens an agent (D153, `catalog-agent.ts`): a higher permission mode, new skills
  and new apps wait in `agents.pending_access` (migration 212) until the agent's owner decides with
  `POST /api/agents/:id/pending-access` (`pending-access.ts`, refused for API tokens). PLQ-629: an install never adds a second copy of a catalog agent the team already
  has (an active agent whose `source_slug` or `slug` is the item's slug): the existing agent stays as it is.
  `POST /api/agents` takes `template` (catalog slug, kept as `sourceSlug`) from the "New agent" dialog and
  answers 409 (`details.agentId`) when the team already has an agent from it, unless `copy: true`. PLQ-683: an agent made from a template also records the catalog item as installed in the Marketplace
  (`template-agent.ts`, with the creator as the actor, so D74's role rules hold and a member never pulls in an AI
  provider); its dependencies are installed with it and the customized agent stays `source: custom`. D106: the Guide (`isGuideAgent`, catalog `hive5-guide`) cannot be deleted or turned off (409 `guideAgentStays`). D107: `get_setup_status` (tool, read only) and `GET /api/agents/setup-status` (`setup-status.ts`) give the caller's own setup and the missing steps. D110: `propose_action` (tool, read only, `action-proposals.ts`) posts a card for one step (install a Marketplace item, create a task, create a public channel); only the person the run acted for runs it with `POST /api/agents/action-proposals/:id/accept` (or `/dismiss`), as themselves, once, within 7 days. App tools via `apps.tools` (includes the project ↔ repo / Sentry mapping), falling back to `marketplace.getAppTools`.
- Routes: `/api/agents` (CRUD, `/options`, `/:id/runs`, `/runs/active` (D80: the viewer's active runs as payer, with `cwd`, `branch`, `repoName`; the Agents sidebar), `/work` (D183), `/runs/:runId[/cancel]`, `/approvals`, `/providers/:provider/{status,login,login/complete,logout,limits,update}`).

## Runtimes (PLAN §4a/§4b, docs/HIVE5-CORE.md §11)

**Agents run only on the payer's own devices (D60, D146).** No agent session and no model call for a
person runs in or next to the server; the old server runtime (`core` / `sdk`) is removed. Overview in
`docs/ARCHITECTURE.md` "Where agents run".

- The runner is chosen by `resolveRunRunner` (contracts) in `run/routing.ts` `placeRun`, when a run
  starts and again in `resume` (a waiting run's device connected): the run's choice
  (`runner-choice.ts`), else the payer's preferred device, else any of their online devices; only the
  payer's own devices (c1). No usable device at all: the run is created and fails at once with a
  `no_runner` reason (`runnerBlockedError`, `payerBlockReason`), so the caller gets "Hand off..."; an
  offline device: `waiting_for_runner` until `runner_wait_until` (chat 30 min, workflows / automations
  24 h, migration 279), then the same `no_runner` failure (`expireRunnerWaits`, on the limit-pause
  sweeper). A run started by a workflow, an automation or for a task waits in the same state with
  `runner_wait_reason = 'busy'` when its device has no free slot (`maxConcurrentRuns`), first in,
  first out per device, and starts when a run there ends (`run/queue.ts`, migration 294, D99).
  A device can connect, or a slot can free, between the check and the stored waiting state: after a run
  starts to wait, `startIfDeviceOnline` (or `drainQueues` for a slot) checks again. Every start of a waiting
  run goes through one queue per device and one per run (`KeyedSerial`), so it starts once; the check is
  never awaited by `dispatch`, which may already hold both (`test/device-wait-race.test.ts`).
  `expireRunnerWaits` ends a wait through the same queue per run and reads the deadline again there, so an
  expiry and a start never both act on a run. A start that fails after the run became `running` (the device
  disconnected) fails the run, as on a first start; one that fails earlier leaves it waiting
  (`test/resume-race.test.ts`, PLQ-927).
- **A server stop during the hand-over to the device** (PLQ-937, D201). `RunManager.close` first waits for the dispatches
  that are on their way. A job that was not sent goes back to `waiting_for_runner` with a new deadline, its run token
  stops at once, and the run starts once when the device is back; a job that was sent stays `running` and is adopted. Runs
  that wait for a device stay as they are. A run a person cancelled ends as `cancelled` before the server stops, also when
  its device could not confirm, and the device drops it at its next hello. Test: `runners/test/runners-restart.test.ts`.
- **`server` as a choice** (a stored team `defaultRunner`, an old run that is continued, revised or
  commented) is blocked with `runnerBlockedError('server_disabled')`, never moved to another runner or
  payer (D9). An agent's own stored `runnerTarget: 'server'` is not a choice of the payer and is
  ignored. Test: `test/server-runtime-off.test.ts`.
- **Old server runs** (`runner = 'server'`, `runtime` `core` / `sdk`) stay readable. An accepted result
  can still be committed from its worktree (`review-git.ts`, the trusted parent from
  `agent_workspace_starts`; `test/server-results.test.ts`), and `worktree-cleanup.ts` still removes
  such worktrees. The tables and columns of the runtime (`agent_core_cursor`, `core_last_seq`) stay.

The execution path is `run/backends/device.ts` (types in `run/backends/backend.ts`). Beside it:
`run/routing.ts` (runner choice, repository routing, the reviewer choice and the "waiting for a device"
paths: resume, expiry), `run/finalize.ts` (the run's event IO, usage and activity rows, agent status and
`finalize`), `run/invocation.ts` (chat trigger, invocation policy, owner commands),
`run/prompt-input.ts` and `run/live.ts` (`LiveRun`).

**Status writes of a run** go one after another through `io.setStatus`, and `LiveRun.acceptsStatus` decides whether a write
still counts: none once the run started to end, only `blocked` while it is parked. `finalize` waits for a write already on its
way before it stores the final status, a second `finalize` joins the first, and an approval stored after the end is cancelled
at once. Test: `test/late-status-write.test.ts`.

**Skills of a run (D148).** When a run is sent to its device, `skills.ts` `packSkills` reads the agent's
`skills` (the installed Marketplace item, else the newest catalog version; one turned off in the
Marketplace is not replaced by the catalog copy) into `RunnerJob.skills`. They are not stored in
`agent_runs.runner_job`. Links, dotfiles and `manifest.json` are left out. A skill that is missing,
turned off or over `RUN_SKILL_LIMITS`, and a device without the runner feature `run_skills`, are said in the
run ("Skills not available in this run: ..."); the run starts anyway. The server's system prompt names no
skills: the device lists the ones it really wrote (docs/HIVE5-CORE.md §10.3 "Skills").

**Working directory of a device run** (D149, migration 297): `agent_runs.session_cwd` is the plain path
the device reported in `run.snapshot` for the current session. Permission rules, the autonomy level and
stop rules read it; `agent_runs.cwd` (`device:<id>:<path>`) stays the identity of the review workspace.
Each dispatch clears it, only the run's own device sets it, and an approval waits until a snapshot that
came before it is stored. `usableWorkingDirectory` (`packages/contracts/src/working-directory.ts`)
decides which path counts. Without one a person is asked: a run without a git repository, a parallel
run in a temporary worktree and an imported conversation (the device reports none), a Windows path, a
folder reached through a symlink.

**Device runs** (`runtime = device`): the job carries `project`, `workspace`, `mcp` (public
`/mcp/run` URL + run token), `idempotencyKey`, and (runner feature `allowed_tools`, PLQ-667) the
read-only tools of the run as `allowedTools`, so a read-only agent on a device can use them; a device without the feature gets the job without it. For a
`read_only` agent every other tool also refuses in its handler (`refuseWritesWhenReadOnly`), so its run token cannot write. The prompt and `allowedTools` come from
the same `RunTools.build` as `/mcp/run` (Hive, remote A2A, canvas and app tools). The set is not cached
for the endpoint: a job can wait up to 24 hours for its device while apps and modules change, so
`/mcp/run` builds its own at the first call, after it checked the run status. Ask-first approvals on the device are relayed through
the runners hub (`ApprovalRelaySink.approval`) to the run's requester. On boot `keepDeviceRuns()`
keeps device runs for `RUNNER_RESUME_GRACE_MS`; the device's hello lists them and
`adoptDeviceRun()` re-binds them (pending approvals are asked again), the rest fail.

**Codex agents** (`provider = 'codex'`, PLQ-427, D29): the same device path. Devices run Codex with the user's own
`~/.codex`. Codex events use Claude's tool names (`Bash`, `Edit`, `Write`, `mcp__…`), so approval
cards, risk chips, the work block and `agent_turn_usage` (provider `codex`) work unchanged; rate
limits arrive as `rate_limit` with provider `codex` (unknown windows `usedPercent: null` →
"unknown"). The chain brake's percent rule reads the window of the provider of the agent that runs
the turn (PLQ-440, D40).

`run.runtime` and `run.sandbox` (PLQ-556, migration `247_agents_run_sandbox.sql`) say what the run's
session got: `none`, `bwrap` or `seatbelt` (PLQ-554); device runs record what the device reports in
`run.accepted.sandbox` (the device sink's `isolation`), `NULL` for older devices and runs.

## Model calls for a person: `quickJudge` on the payer's device (PLQ-571, D60 f2)

`agents.quickJudge` (`quick-judge.ts`; router scoring D18, workflow draft PLQ-528, review judge D52)
does not call a model in the server process: it checks the payer's last known limit and
sends a judge job (`RunnersService.judge`, HIVE5-CORE §10.7) to an online device the payer owns,
which runs one tool-less Claude Code turn on its own login (the Claude plugin's cheapest model, else
the alias `haiku`; a draft gets the CLI default). No online own device → `no_device`, only older
devices → `device_outdated`; CLI errors map to `limit` / `no_account` (`payerBlockReason`),
`timeout` and `busy` / `unavailable`. Tests: `test/quick-judge-device.test.ts`,
`test/quick-judge.test.ts`.

## v3 (PLAN §15.1 p.3, p.4, p.8, p.13)

Migrations `205_agents_safeguards.sql` (agents: `owner_id`, `invocation_policy`, `disabled_at/by`,
`guards`, `session_reset_at`; agent_runs: `provenance`) and `206_agents_turn_usage.sql`.

**Owner** = `agents.owner_id` (defaults to the author; admins stand in when there is none). Only the
owner or an admin edits, hands over or deletes the agent and changes its safeguards (`invocationPolicy`,
`guards`, `disabled`). After a handover the author is an ordinary member (PLQ-867).
Usage is visible to the owner and admins; `GET /:agentId/usage` → `perRun` withholds the prompt
(`private: true`, cost only) of runs the viewer may not open (another member's DM or manual run).

**Who reads a run (D66, PLQ-607).** One rule in `access.ts` (`runAccessLevelWith`), used by every
route, the `agent.run:<id>` topic, chat summaries and `AgentsService.canReadRun` (the automation
trigger "agent run finished", other modules). Rule table: `docs/ARCHITECTURE.md` "Who reads a run".

| viewer | level | what they get |
|---|---|---|
| acting user, handoff executor, members of the DM / group DM it ran in, people it is shared with (`agent_run_shares`) | `content` | everything |
| org admins, the agent's owner | `usage` | the run without content (`privateView: 'usage'`): status, error, usage, cost |
| readers of the (non-DM) channel it answered in; org members for task, workflow and automation runs | `status` | `privateView: 'status'`: that it ran and its status |
| anyone else | `none` | 404 |

- Content = prompt, title, result, events, activity, tool calls, approvals on the run page, diffs,
  result reviews and line comments, decisions, plans, tool refusals, the live topic. Those routes
  answer 404 below `content`. `GET /runs/:id` and the run lists return a redacted run (`redactRun`:
  empty prompt, no result, `context` reduced to where the run belongs, no `cwd`; the error only for
  `usage`); `GET /runs/summaries` returns `private: true` summaries without steps ("Worked 12 s"
  under a channel reply). Limit pauses need only some access; cancelling a run stays with the
  acting user, the executor and admins (no content needed); `/runs/:id/usage` is unchanged.
- `agent.run.finished` (with the result) and the status line a run sets go to `runParticipants`
  only (`agent.status.changed` carries no content and still goes to the org). A status line set by
  a run is shown in the agent list, agent page and chat directory only to who may read that run.
- `GET /api/agents/work` (D183, `work.ts`): active runs and unseen failures of the last 24 hours as
  waiting / working / stuck. `levelsWithoutPrivilege` reads every viewer as a plain member: a run
  that only the `usage` level would open (someone's DM, for an admin or the agent's owner) is absent.
  At `status` level the title, the pause or payer reason and the resume time are withheld.
- `dashboard.ts`: the result / error snippet of a finished run only for its participants.
- Tool approvals (PLQ-616): `agent.approval.requested` / `.decided` with the tool input go to
  `runParticipants` only; org admins (who may decide, D5 / D17 unchanged) and the members of the
  conversation the run answered in get the same event through `redactApproval` (tool, risk
  chips, the tool name as the title; no `input`, no `detail`, D160); nobody else in the org hears about it. `GET /approvals?all=1`,
  `GET /approvals/channel/:id` and the answer of `POST /approvals/:id` show the input only to who
  may read the run's content. Rule options and "always allow" need content access too, because a rule
  pattern repeats the command. A lesson from a refusal in a DM run, or by someone without content
  access, names the tool and not the title.
- Explicit shares go through the `shared` check of `createRunAccess` (`access.ts`). PLQ-615 (migration 285, `run-shares.ts`):
  `agent_run_shares` holds one row per target, a person (`shared_with_user_id`) or a channel
  (`channel_id`). A person share grants that person the content; a channel share grants whoever
  reads that channel at the time of the check (leaving the channel ends it). A run from a DM /
  group DM is never shared: the routes refuse it and `runAccessLevelWith` ignores a share there
  (D11). Lists load the shares of a page in one query. Routes: `GET /runs/:id/shares` (anyone with
  the content; `canShare`, `blocked: 'direct'`, the run's own channel for "Share with #channel"),
  `POST /runs/:id/shares {userId} | {channelId}` (a person of the org, or a channel of the org the
  sharer reads; idempotent per target) and `DELETE /runs/:id/shares/:shareId`, both only for the
  acting user or the executor, audited as `agent.run.shared` / `agent.run.unshared`. Web:
  `run-share.tsx`, "Share" in the run page header.
- PLQ-609: `agent_runs.project_id` (migration 284, backfilled) and `listRuns` filtered by project.
- PLQ-614: in a project run (`agent_runs.project_id`, read once per run by `tool-project.ts`
  `runProjectLoader`) `get_task`, `create_task` and `update_task` act only on tasks of that project
  (`create_task` defaults to it), and `post_message` writes only in the run's own conversation, in
  channels of that project and in channels without a project. A refusal is a tool error naming the
  project. A run without a project keeps the old behaviour; knowledge, memories and the code index
  stay org-wide (D66 f1).
- PLQ-610: `remember` / `recall` store and rank by project and source run; a `remember about=agent`
  from a DM waits for the requester's confirmation (amends D10).
- PLQ-868 (D152): `remember about=agent` writes to the team memory only in a run with the owner's
  authority; from any other run it is an owner-only suggestion (`lessons.ts` `saveRunMemory`).

**"Who can call me" (p.3c)**: `invocationPolicy {mode, allowlist}` checked in `RunManager.start`
(`policy.ts` `decideInvocation`) for every run, so chat (@mention, DM, agent → agent chains: the
human of the chain is the caller), workflow steps, automations, tasks, handoffs, A2A and manual runs
are all covered. The owner always may. Chat: `owner` / `allowlist` / `channel_members` (caller may
post in the conversation) / `nobody`. Other triggers of a non-owner: allowed only for
`channel_members` (the open v2 default) or when allowlisted. A refusal throws `403
agent_invocation_denied` with a readable reason, the chat posts it as the agent's reply, and is audited
(`agent.invocation.refused`).

**Owner commands (p.3d)**: a chat message that is only `!stop` / `!reset` / `!off` / `!on` (mentions
aside) from the owner or an admin is executed instead of a run and acknowledged in the chat (recorded
as a finished run with `context.ownerCommand`; left out of the run history, the inbox agent
activity and the dashboard activity; audited `agent.command.*`): `!stop` cancels the agent's
active runs (this conversation first), `!reset` sets `session_reset_at` (conversations are not resumed
across it), `!off` sets `disabled_at` (every run is refused with `403 agent_disabled` until `!on` or
`PATCH {disabled: false}`). Others get `403 owner_command_denied`.

**Provenance (p.3b)**: every run stores `provenance {kind, actorId?, sourceId?, onBehalfOfOwner}`
(`agent_runs.provenance` and `context.provenance`). Callers may pass `context.provenance` (kind / actor
/ source); `onBehalfOfOwner` is always recomputed and requires the acting user to be the agent's
owner (a caller can only downgrade it). Without one: chat → `user` / `agent`, workflow → `workflow`,
automation → `event` (untrusted until the automations module says it was the owner's own schedule),
others → `user`. **Owner-only capabilities** (`capabilitiesFor`, enforced in `tools.ts` and the prompt):

| capability | without it (webhook, event, someone else's run) |
|---|---|
| agent memory shared with the team (PLQ-414: everyone who calls the agent themselves; owner-only memories from before PLQ-414 and the `agent` knowledge scope need owner authority, `agentPrivateMemory`) | not injected into the prompt; `recall`/`remember about=agent`, `search/read/write_knowledge` scope `agent` refuse |
| personal memory + private (`user`) knowledge of the acting account | kept only when the person started the run themselves; webhook / event / agent-chain runs on the owner's account get neither |
| `post_message` anywhere the acting user may post | only the run's own conversation and public channels (never private channels / DMs the triggerer cannot see) |
| resuming earlier conversations (`conversationKey`) | a fresh session |
| tools without asking (an agent set to "full") | "ask_first": every tool call needs the acting user's approval |

The actor of a caller-given `user` provenance is never rewritten: an admin's manual run of another
member's automation (executed on the owner's account) stays the admin's, a third person's run.

The run page shows the missing ones (`GET /runs/:id` → `restrictions`).

**Guard hooks (p.4)**: `guards.ts` builds a `RunGuardSpec` per run from `agents.guards`
(defaults: TODO continuation max 3 per prompt, reply guard, re-injection after compaction): the reply
guard applies to chat runs only (`context.chatMessageId`); the re-injected context is the prompt, the
task and its "Acceptance criteria" (task description section or `context.acceptanceCriteria`). SDK runs:
`ProviderSessionOptions.guards` → SDK hooks (`plugins/claude/0.1.0/guards.ts`; guard interventions come
back as `{type: 'guard'}` run events). hive5-core and device runs: `agent.guards` / `RunnerJob.guards` →
the daemon's `--settings` file with `hive5-core hook` command hooks (crates/hive5-core `hook.rs`).

**Facts for the factory results (PLQ-918, D186)**: `usage.workflowRunFacts` (usage, revisions a person asked for and approval
waits per workflow run) and `usage.workflowRunsOnBranch` (`workflow-run-facts.ts`, indexes in migration 292); numbers and times only, no content.

**Facts for the task page (PLQ-914, D192)**: `usage.stepsWaitingForPerson` (which steps of a run wait on an agent's question or approval, ids only) and
`usage.taskAgentFacts` (`task-facts.ts`: what waits and the cost, for one viewer; a title only with content access, a cost only with usage access).

**Usage (p.8)**: every `usage` event is one `agent_turn_usage` row (`usage.ts`: tokens per turn, the
CLI's cumulative `total_cost_usd` turned into per-turn deltas; payer = executor, see
`resolveRunPayer` / PLQ-414 in docs/ARCHITECTURE.md; reports carry `perUser`, per payer). Routes:
`GET /:agentId/usage?days=` (owner/admin: totals, per day, per run), `GET /runs/:runId/usage` (acting
user, executor, agent owner, admins), `GET /usage?days=&scope=mine|org`; `agent.usage30d` on
`GET /:agentId` (owner/admin, else null); event `agent.usage.recorded` (payer, acting user, owner);
service `ctx.services.agents.usage` (`report`, `totals`, `runUsage`, `dashboard`); dashboard counters
`usage {today, last7Days, scope}`.

**Readable activity (p.13)**: `activity.ts` maps run events to `AgentActivityRow`s ("Edited
src/pay.ts +12 −3", "Ran tests npm test · 2 failures", reads / searches marked `collapsedKind`,
failures never folded). Live: `agent.activity.row` on topic `agent.run:<runId>` (created `running`,
updated in place by id); `GET /runs/:runId/activity` replays the stored events (database rows come
back camelCased; the mapper reads both spellings).

## Agents learn from people (`learning.ts`, migration 209)

- **Private 👍 / 👎 on agent replies**: `PUT /api/agents/feedback` `{ messageId, rating, reasons, comment }`,
  `DELETE /api/agents/feedback/:messageId`, `GET /api/agents/feedback/mine?channelId=` (the rater's own marks).
  Stored in `agent_feedback` (one row per message and person, linked to the run from the message's `runId`).
  The channel never shows a 👎 count: the chat renders 👎 only to the rater (a 👎 emoji on an agent reply opens
  "What should be improved?" instead of a public reaction). Totals, reasons and comments: `GET /api/agents/:agentId/feedback`
  (owner and admins).
- **Lessons: one mechanism** (`lessons.ts` `saveLesson`) for every source: a 👎 with reasons or a comment (tag
  `ocena`), a rejected approval (`odmowa`), a rejected instruction proposal (`propozycja-instrukcji`). Written to the
  agent's memory through the knowledge service
  (PR #20 visibility): from the agent's **owner** → `team` (tag `lekcja`, every run uses it at once); from
  **anyone else** → an owner-only memory tagged `lekcja` + `sugestia` that **no run uses** (left out by
  `recall({ withoutSuggestions })` in the prompt assembly and the `recall` tool) until the owner accepts it ("Approve" = share with the team) or drops it. We do not store
  it in the giver's private memory: the lesson is about the agent and its owner keeps control of what it learns.
  Withdrawing or changing a 👎 removes its lesson unless the owner already accepted it.
- **Reply style per person**: `UserSettings.agentReplyStyle` (`simple` | `technical`, absent = the agent's own
  style). The prompt assembly adds one line for the person behind the run (acting user / provenance actor;
  never for webhooks or events).
- **Instruction proposals**: hive tool `propose_instructions_change { instructions, rationale }` (read-only: it
  changes nothing) creates a row in `agent_instruction_proposals`; a newer proposal supersedes an open one.
  The owner (and admins) see it on the agent page and as an `instructions_proposal` decision in Dashboard /
  Inbox; `POST /api/agents/proposals/:id/decide` `{ decision, instructions?, reason? }` applies the (edited)
  text through `updateAgent` with an audit entry (`agent.instructions.proposal.accepted|rejected`); a rejection
  reason becomes a lesson (shared when the owner rejects, a suggestion for the owner when an admin does).

## Looking at the application: `browser_check` (PLQ-912, D189)

`tools/browser.ts`, offered only to a run whose project environment has browser checks on
(`RunnersService.offersBrowser`). Not read-only, so "ask first" asks. Page text and pictures go to the agent as
quoted data; pictures travel as `ToolResult.images`, which `run-mcp.ts` turns into MCP image content. With
`criterionId` the result goes to the evidence of the agent's own workflow run. Wrong steps, a busy device and an
application that is still starting are not recorded, because the agent can try again. With `record` the device also
films the steps (D230). The agent only learns the length: the video is for people, and it is kept only next to a criterion.

## Approvals in the conversation (idea F2)

The approval card is one shared web component (`web/modules/agents/ApprovalCard.tsx`) used in the chat, on the run
and agent pages and in the agents overview; Dashboard and Inbox show the same risk chips and hold-to-confirm.

- **In the chat**: `GET /api/agents/approvals/channel/:channelId` lists the approvals (pending and decided, newest
  100) of runs whose `context.channelId` is the channel, with `chat: {threadId, triggerMessageId, conversationId}`.
  The web slot `chat.message.after` renders them under the agent's reply to that trigger. Every reader of the
  channel sees the card and its outcome; `input` and `detail` are withheld from people who may not read the run's
  content, admins included (PLQ-616, D66). Decided cards collapse to a one-line outcome.
- **Workflow gates** posted into a chat (`metadata.kind = 'workflow_approval'`) get only a summary card with
  "Open and decide": gates are decided on their run page (rules, checklist, other approvers).
- **Risk traits** (`@hive/contracts` `approvalRisk`, computed by the server for chat cards and dashboard refs):

  | tool category | how it is read | traits it can raise |
  | --- | --- | --- |
  | `Bash` | the command text | production (`deploy`, `prod`, `kubectl apply`, `terraform apply`, push to main/release), irreversible (`rm -r/-f`, force push, `reset --hard`, `DROP/TRUNCATE/DELETE FROM`, `terraform destroy`), leaves the company (`curl`, `wget`, `ssh`, `scp`, `git push`, `npm publish`, `gh pr/issue`), cost (`terraform apply`, cloud `create`, `kubectl scale`, `stripe`, publish) |
  | `Write` / `Edit` / `MultiEdit` / `NotebookEdit` | the file path | production (`.env`, `prod*`, `deploy*`, `infra/`, `terraform/`, `k8s/`, `helm/`, `.github/workflows/`, `*.tf`), irreversible (`Write` over `.env` / secrets / credentials) |
  | `WebFetch` / `WebSearch` | - | leaves the company |
  | MCP / app tools (`mcp__<server>__<tool>`) | the tool name | by verbs: deploy/release → production; delete/remove/drop/merge/revoke → irreversible; send/email/publish/share/comment → leaves the company; pay/invoice/purchase/subscribe → cost; contact/customer/crm → personal data. Any non-read tool of an integration other than `hive` → leaves the company |
  | `request_approval` | title + detail (Polish and English keywords) | all five |
  | any tool | all argument values | personal data (e-mail, PESEL, Polish phone number, IBAN) |

  Level: **high** with "production" or "irreversible", or with two traits or more; **medium** with one; **low**
  without. High risk is approved by press-and-hold (1.2 s, progress ring; Space/Enter can be held; under
  `prefers-reduced-motion` a second click confirms instead). The traits are a hint for the person deciding, never a
  permission check.
- **Rejection reason** (optional) goes back to the agent in the current turn (`request_approval` result, device
  runners: the deny message). Unless the person unticks "Remember as a lesson", the reason is
  stored as a lesson (`lessons.ts`, tags `lekcja`, `odmowa`) with the same rule as every other lesson (see
  "Agents learn from people"):
  - rejected by the agent's **owner** (`ownerId ?? authorId`) → the agent's memory, shared with the team (`team`):
    the owner shapes how the shared agent behaves for everyone;
  - rejected by anyone else (the acting user, an admin) → a **suggestion for the owner** in the agent's memory
    (`owner` visibility, tag `sugestia`): no run uses it until the owner accepts ("Approve") or drops it, so one
    person's preference does not change the shared agent for others. The owner is notified.


## Limit protection: pause at 95 % (F7) and the chain brake (F12)

Migration `215_agents_limit_pause_chain_brake.sql`; contracts in `packages/contracts/src/limit-guard.ts`.

- **Limits per provider account** (PLQ-619, D85, migration `291_agents_limits_per_account.sql`):
  `provider_limit_snapshots` holds one reading per `(user_id, provider, account_key)`; the key is the
  account the run's device reports (`email:<address>`), else `device:<id>`, `server` for the server's
  own login (D60 h2), `unknown` otherwise, `''` for a reading from before PLQ-619 (replaced by the
  person's first keyed one). `recordLimits` merges only within the run's account; `latestLimits(...,
  { runId | deviceId })` returns the freshest of that account's and unknown-account readings, never
  another account's: the exhausted-limit check and the 95 % pause pass the run. Without a scope (team
  limits, dashboard, reviewer choice, chain brake, flow budget): the person's freshest reading.

- **Pause at 95 % of the payer's limit** (`runner.ts` `#atStepBoundary` / `#park`, `limit-pause.ts`): limits pushed
  by the run (`rate_limit`) and the stored snapshot (re-read every 20 s at step boundaries) are watched; when the
  payer's 5-hour or weekly window reaches `LIMIT_PAUSE_PERCENT` (95), the session is interrupted after the
  current tool result / turn and the run **parks**: no session, status `blocked`, provider session id kept, an
  `agent_run_pauses` row, `agent.limit_pause.changed`, a decision notification (sound) to the acting user and the
  payer, an `limit_pause` decision on Dashboard. `POST /api/agents/limit-pauses/:id/decide {action}` (`continue` and
  `after_reset`: only the payer, D170; the rest: acting user, payer, admin): `continue` ("Continue now": resumes the same run and provider session with
  `limitResumePrompt(provider)`, no second pause in this run), `after_reset` (`resume_at` = reset + 1 min; a 30 s sweeper
  continues it, `HIVE_LIMIT_PAUSE_SWEEP_MS`), `handed_off` (after "Hand off…" of the run; ends it), `cancel`.
  Paused runs survive restarts (kept out of `recoverRestartedRuns`, core re-attach and device orphan handling);
  `cancel` of a paused run settles its pause. `HIVE_LIMIT_PAUSE=0` disables pausing.
  Card routes: `GET /limit-pauses/channel/:channelId`, `GET /runs/:runId/limit-pause`.
- **Background work**: a run longer than `BACKGROUND_RUN_MS` (60 s) notifies its person when it ends, also from a
  chat ("finished working in the background"); the chat work block shows "working in the background".
- **Chain brake** (`chain-brake.ts`): the chat asks `agents.checkChain` before runs triggered by an agent's reply.
  A chain = the human message it started from (`context.chainId`) + the payer; agent-triggered runs are reserved
  atomically (`agent_chains.used_runs`). Over `maxRuns` (default 6) or `maxFiveHourPercent` (default 15 % of the
  payer's 5-hour window of the provider of the agent that would run, measured from that provider's first reading
  in the chain: `agent_chains.start_windows` / `extra_percents` per provider, migration 238, PLQ-440; no reading =
  unknown share, never 0 %) the runs wait on an `agent_chain_brakes` card (`provider` = whose window it reports)
  (`agent.chain_brake.changed`, `chain_brake` decision on Dashboard). `POST /chain-brakes/:id/decide {continue|stop}`
  (continue: only the payer, D170; stop: payer or admin): continue grants `maxRuns` more runs (and the same share of each provider's window again) and emits
  `agent.chain.continued`: the chat starts the waiting runs; stop ends the chain. Settings: `GET/PUT
  /api/agents/chain-settings` (org default + per-channel overrides; PUT for admins): Settings → "Autonomy
  and approvals" → "Autonomy and brake" (PLQ-601; the channel's options show its brake read-only with a link there).
## Status lines and open questions (F11, U5)

- **`set_status`** (hive tool, read-only): `{text, emoji?, expiresInMinutes?}` sets the agent's one-line
  status (`agents.line_*`, migration `214_agents_status_line.sql`) → `Agent.statusLine`, chat directory,
  WS `agent.status_line.changed` (PLQ-607: to the run's participants; the agent list, agent page and
  chat directory show a line set by a run only to who may read that run). Without an expiry the line belongs to the run that set it and
  `#finalize` clears it; with one it stays until then. Expired lines read as none (`statusLineOf`).
  People's statuses expire too: `users.status_expires_at` (core `004_core_status_expiry.sql`), masked on read.
- **Open questions** (`open-questions.ts`): choice cards and "?" messages agents addressed to a person
  (`chat.agentQuestionsFor`) plus `request_approval` prompts: open ones from 7 days, answered ones
  from 2. Added to the system prompt ("What agents have already asked about: …") of runs a person stands behind, and
  on demand via **`list_open_questions(person?)`**. Privacy: only conversations the acting user can
  read and the person is in; approvals only from readable conversations (or the viewer's own,
  conversation-less runs); in a conversation others read along (any channel, a DM with a colleague)
  questions from DMs / private channels are left out unless asked in that same conversation.

## Calls on `/mcp/run` need an approval (PLQ-897, D195)

The CLI asks before it calls a Hive5 tool, but the run token also works for a direct request, so the server decides
(`run/tool-gate.ts`, around every tool of `RunTools.build` without `readOnly`):

1. an approved, unused `agent_approvals` row of this run (decided at most 10 minutes ago) with the same tool and input is
   used up (`used_at`, one atomic update) and the call runs. In the normal path this is the row of the CLI's own question;
2. otherwise the call goes through the same `approvalRequester` as a question of the CLI and waits. Full access leaves no row;
3. a refusal comes back as the tool's error, with the same text the CLI gets.

| the run works as | who asks | a call on `/mcp/run` without a question before it |
|---|---|---|
| ask first, level Ask (Claude, Codex) | the CLI, for every tool that is not read-only | a person is asked |
| ask first, level Auto or Full, or a rule | the CLI; the server answers by itself | decided by the same rule or level, recorded |
| full access, Claude | the CLI; the server allows all but stop rules | allowed; a stop rule asks |
| full access, Codex | nobody for Hive5 tools | allowed; a stop rule asks |
| planning, read-only agent | nobody: refused | refused without a question |

Tools with side effects: `create_task`, `update_task`, `post_message`, `write_knowledge`, `workflow_gate_decide`,
`browser_check`, `delegate_to_remote_agent`, the canvas tools that write and app tools not marked read-only. A new tool
that writes must not say `readOnly`. The plan and read-only guards wrap the gate, so they refuse first. "Approve and
finish" ignores a changed `description` only for the CLI's own tools, not for `mcp__…` tools.

## Approval rules: "Always allow…" (PLQ-428, D25)

- **Where it is checked:** `RunManager.#approvalRequester` asks `PermissionRules.autoAllow`
  (`permission-rules.ts`) before every `kind: 'tool'` approval: SDK runs (the Claude plugin's
  `canUseTool` → `requestApproval`), hive5-core sessions (`approval.requested`) and device runs
  (runners hub relay) all pass through it, so the plugin itself is unchanged. Matching is the pure
  `decideToolPermission` in `packages/contracts/src/permission-rules.ts` (tokenizer
  `parseShellWords`, built-in stops `BUILTIN_PERMISSION_STOPS`).
- **Audit:** an allowed call is an `agent_approvals` row with `status = 'approved'`, `rule_id`
  set and no `decided_by`, plus the run event `approval_auto` → activity verb `allowed`
  ("Allowed by rule: npm test …", placed before the tool row). Chat cards skip those rows.
  The rule's `use_count` / `last_used_at` are bumped; `agent.permission_rule.created|revoked`
  go to the audit log.
- **Routes:** `GET /approvals/:id/rule-options` (deciders only), `POST /approvals/:id
  {decision: 'approve', rule: {key, scope: 'agent' | 'project', forEveryone?}}` (the choice is
  validated before the approval is decided), `GET /permission-rules?agentId=&projectId=`
  (admins: all; others: rules for their runs or created by them), `DELETE /permission-rules/:id`.
- **Table:** `agent_permission_rules` (migration 219): `project_id` (NULL = runs without a
  project, agent rules only), `agent_id` (NULL = every agent of the project),
  `applies_to_user_id` (NULL = everyone, admin-only), `kind`, `pattern`, `created_by`,
  `source_approval_id`, `revoked_at/by`, `use_count`, `last_used_at`; one active rule per shape.
- **Per repository (PLQ-458, D36):** file rules (`edit_path` / `write_path`) also carry `repo_id`
  (migration 237), the repository of the run's workspace when the rule was made
  (`agent_runs.repo_id`, written by the runner with `cwd`; device runs: the routed repository).
  `activeRules` loads file rules only of the run's repository and `matchesPermissionRule` checks
  `rule.repoId` against `PermissionEnv.repoId` again, so `src/**` allowed in `web` never applies
  in `payments`. NULL = runs without a repository. Deleting the repository deletes its rules.
  Command, MCP and domain rules stay per project. The migration assigns existing file rules once:
  the source run's `context.repoId`, else its task's repository, else the project's primary
  repository (rules made in `workspaces/agents/…` keep NULL).
- **Changes of several files (D149):** a rule or level covers a patch only when it only adds files and
  every file is inside the working directory (for a rule: matches it). Other patches ask, and a rule is
  offered for one file at a time.
- **Extension point:** PLQ-430 (autonomy levels) and PLQ-434 (stop rules) plug into
  `decideToolPermission(call, rules, env, { stops })`; a stop always wins over rules and levels.
- **Known gaps:** a prefix rule allows any arguments of that command (e.g. `git log --output=…`);
  pending approvals of the same run are not resolved retroactively when a rule is created; project
  settings (`EditProjectDialog` in the shell) have no rules list yet: Settings › Autonomy and approvals › Approval rules
  groups them by project.

## Decisions need a person in the app (PLQ-866, D151)

A personal API token gets 403 (`requirePersonInApp`) on every route here that records a human decision
(approvals, limit pauses, chain brakes, proposals, worktree cleanups…) or widens autonomy (levels,
`autonomyLevel` on a run, chain limits, deleting a stop rule, egress, wider agent permissions or network,
"Plan first" off). Narrowing stays open to tokens.

## Autonomy levels: Ask / Auto / Full (PLQ-430, D32)

- **What a level does:** at a tool approval of a run in "Ask first" mode, after the stops and
  the "Always allow" rules (`decideToolPermission(call, rules, env, { stops, autonomy })`):
  **Ask** asks (default), **Auto** allows low-risk calls inside the workspace (`autoLevelAllows`:
  risk `low`; Bash without deleting / moving / history rewrites, hidden code like `bash -c`,
  `$(…)`, `eval`, `xargs`, paths outside the workspace, URLs, loose scripts, `$` expansion and options that
  start another program: D158, `shell-code-execution.ts`; it is not an isolation boundary), **Full** allows every call that
  passed the stops. The stops (`BUILTIN_PERMISSION_STOPS` + the stop rules of PLQ-434) are never
  passed; `request_approval` always asks. Pure code: `packages/contracts/src/autonomy.ts`.
- **Cascade:** org → project → agent → channel → automation → run; the narrowest scope with a
  value wins. A person's own value beats the admin's value for everyone at the same scope. No
  org-wide Full (DB check + clamp in `resolveAutonomy`). A run's level is the `run` row, else the
  level picked at start (`context.autonomyLevel`, set only by `POST /:agentId/runs`). The level is
  resolved at every approval, so a change on the run page applies to the next call.
- **Scope limits (D25):** only runs the person started themselves (`autoApproveTools`). Webhook,
  event, untrusted agent chain and other people's automation runs are Ask unless an admin set a
  level for that automation (`scope = 'automation'`).
- **Who sets what:** anyone their own value (it covers only their runs); admins the value for
  everyone, the org default and automations; a run's level its acting person or an admin. Every
  change is audited (`agent.autonomy.set|cleared`). No agent tool or route changes a level.
- **Audit:** an allowed call is an `agent_approvals` row (`status = 'approved'`, no `decided_by`,
  no `rule_id`, `autonomy_level`, `autonomy_source` "from the Hive5 project") and an `approval_auto`
  event with `via: 'autonomy'` → activity "Decided automatically: autonomy level Auto".
- **Routes:** `GET /autonomy?projectId|agentId|channelId|automationId|runId` (effective level,
  label, editable scope), `PUT /autonomy {scope, scopeId, level | null, forEveryone?}`,
  `GET /autonomy/decisions?today=1&before=&tz=` ("What Hive5 decided for you", rules and
  levels, the viewer's own runs only). The dashboard counter `counters.autoDecided` counts today
  in the person's time zone (profile → browser `tz` on the log page → the server's zone).
- **Table:** `agent_autonomy_levels` (migration 231): `scope`, `scope_id` (no FK: channels,
  automations and runs live in other modules), `user_id` (NULL = everyone), `level`, `set_by`.
- **UI:** picker on the agent page (Agent profile), in Settings › Projects (slot
  `project.settings`), the channel header (slot `channel.header`), the run page header, the org
  default in Settings › Autonomy and approvals; the level of one run in "Assign task"; the log at
  `/agents/decided`; the counter on Dashboard and in the status bar. Full is press-and-hold and a
  `warning` chip.
- **Known gaps:** no UI yet for an automation's level (API only); workflow runs have no level of
  their own (they follow the cascade when started by their person, else Ask); the agent permission
  mode "Full permissions" is separate (PLQ-434 enforces stop rules for it) and its calls are not in
  the log.
## Stop rules: always-ask commands (PLQ-434, D33)

- **Registry:** `STOP_RULES` in `packages/contracts/src/stop-rules.ts` (id, label,
  description, examples, matcher): force push (incl. `+ref`, `--force-with-lease`, `--mirror`),
  remote branch deletion, a push to the default branch (`main`, `master` or the repository's
  configured one; D58), merging a pull request (`gh pr merge`, `glab mr merge`, the merge
  endpoints through `gh api` / `curl`; D58), `git reset --hard`, `git clean -f`, `git branch -D` on protected
  branches, history rewrite, `rm -rf` / `rm -r` beyond the workspace, destructive SQL and DB
  resets, production migrations, `kubectl delete` / `helm uninstall`, `terraform apply|destroy`
  (and tofu / terragrunt / pulumi / cdk), package publishing, `chmod -R 777`, `curl … | sh`,
  disk wipes, and commands too complex to read. Built-ins can't be switched off.
- **Reading commands:** `analyzeShellCommand` (`shell-analysis.ts`) returns every command the
  shell would run: chains, pipelines, subshells, substitutions, here-docs, `bash -c` / `eval` /
  `ssh host …` / `watch` / `find -exec` / `xargs`, wrappers (`sudo`, `env`, `nohup`, `timeout`,
  `bundle exec`, `npx`, …), variables and exports set earlier in the call, brace expansion,
  ANSI-C quotes, `git -c alias.x=…` and `git config alias.x …`. Any matching command stops the
  whole call. Unknown program names (`$X -rf /`) are checked against the dangerous programs.
  Wrappers and their option grammars are tables in `shell-wrappers.ts` / `shell-options.ts`. A
  wrapper that custom rules may name stays in the analysis next to its command. Too many wrappers
  or too much nested text makes the command unreadable, so a person is asked (D33).
- **Custom rules:** `agent_stop_rules` (migration 227), org-wide or per project, admins only
  (`GET|POST /api/agents/stop-rules`, `DELETE /api/agents/stop-rules/:id`, audited as
  `agent.stop_rule.created|revoked`). Pattern = program + words in order (`*` = any text,
  `NAME=value` = a variable), e.g. `docker system prune`, `npm run deploy:*`.
- **Enforcement:** `RunManager.#approvalRequester` asks `StopRules.check` first for every tool
  call. A hit goes to a person with `agent_approvals.stop_rule` set; `PermissionRules` passes the
  custom rules to `decideToolPermission` / `proposePermissionRules`, so no "Always allow" rule
  matches it and none is offered. **"Full access":** executors get `ask_first`
  (`executorPermissionMode`) and the server allows every call at once (no approval row, as
  before) unless it hits a stop rule. A failing check asks a person. Codex keeps `full` (network
  on) but asks in it (approval `untrusted`, external MCP servers `prompt`: plugin
  `codex` and Hive5 Core's codex session), so it reaches the same check.
- **Known gaps:** protocol v1 devices still get `full` (they decide locally); scripts run from a
  file (`bash deploy.sh`, `make`, `npm run x` whose script is destructive) and git aliases from the
  user's own git config are not seen; obfuscation the analyser can't resolve (`eval "$X"` with an
  unknown `X`) is not stopped. A push without a destination (`git push`) stops only when the
  checked-out branch is known to be a default branch: `StopRules.check` reads `HEAD` of a
  workspace on the server (`checkedOutBranch`), and a `git checkout` / `git switch` earlier in
  the call counts too; on a device's workspace or after a `cd` it is unknown and does not stop.
  A merge through a script, `--input file` or an HTTP client other than curl / HTTPie is not seen.

## Result review: versioned diff, "Accept this version" / "Revise" (PLQ-429, D28)

Migration `223_agents_result_reviews.sql`; contracts in `packages/contracts/src/result-review.ts`;
git plumbing in `review-git.ts`, service in `reviews.ts`, routes in `review-routes.ts`.

- **Versions**: when the run's repository workspace is ready the review gets a start snapshot of the whole
  worktree (temporary index, `git add -A`, skip-worktree paths kept at HEAD) committed on
  `refs/hive/runs/<runId>` and stored in `agent_runs.start_commit`), and `completeRun` runs in
  `finalize`. When the turn changed the tree, the snapshot after it becomes the next version on
  `refs/hive/results/<review>/v<n>` (the agent's branch, index and files are never touched). The
  first version opens the worktree's review with the start snapshot as its base, so files that were
  already dirty are not attributed to the agent. A run continued after a limit pause keeps its
  first start snapshot. The git work happens on the device: see below (PLQ-572).
- **Review section** (PLQ-977, D228): `GET /reviews/queue` (results the caller may accept and fully read, changed in the
  last 14 days, without workflow results), `GET /reviews/:id/brief?version=` (key changes found by the fixed rules of
  `review-rules.ts`, the other files as routine groups, and what is new since the version that was sent back) and
  `PUT /reviews/:id/marks` (what this person checked, by the content of the change; app session only, migration 225). The rules
  match words in changed lines and paths, so they can miss a change or raise a false alarm: they never accept or block
  anything. Known gap: a diff over 300 files is cut, and the brief says so (`truncated`).
- **Talking about a result** (PLQ-978, D229, migration 226): `POST /reviews/:id/questions` asks the author about lines,
  `POST /reviews/:id/opinions` asks another agent, `GET /reviews/:id/talk?version=` reads both, `POST /reviews/:id/rule`
  saves or drops the proposed rule. All need an app session and work on the latest version only. The caller pays (D9).
  - Both start a run with `context.readOnly`: the agent works as `read_only`, tool approvals are refused at once, and
    `completeRun` records no version for it, so a question never gives the right to accept.
  - A question resumes the author's session on the same device. Another person's question runs on that person's device
    without the session and the files, so the prompt carries the request and the changes of the file.
  - `review-opinion.ts` reads the findings of a second opinion from the result of its run each time the brief is read.
    They add a key change, a reason or a note, never remove one, and change its id, so an earlier check mark lapses.
    A finding without a changed file is shown with the opinion.
  - `reading-order.ts` orders files by path rules and by the imports it can see in the changed lines. It does not read
    unchanged code, so an import outside the diff is not followed.
  - `review-rule-proposal.ts` counts the reasons of the key changes whose files had a comment when a person sent the
    result back. A second time for the same person, agent and reason within 90 days offers a rule, saved as a lesson (D16).
- **How the flow changes** (PLQ-979, D230, migration 228): `tools/flow.ts` gives a run in a project the tool `describe_flow`;
  `POST /reviews/:id/flow` asks the author for it in a read-only run (the caller pays, D9). `GET /reviews/:id/talk` returns the
  newest description of the version and the newest request. It is stored as the agent wrote it and compared with the diff on
  every read (`review-flow.ts`): a link to a file outside the change is dropped, a line outside it becomes the first changed
  line, and a step that is not `same` and has no link left is marked `withoutChangedCode`. This proves that the code
  changed, not that the description is true. A new version starts without a description.
    A send back with only free text has no reason and does not count.
- **Decisions** (`POST /reviews/:id/accept|revise|merge {version}`) name the version; anything but
  the latest one is a 409. Every decision needs an app session (`client !== 'api'`: personal API
  tokens are refused) and read access to every run of the review. Accepting and `merge` write to
  the payer's repository and branch, so (PLQ-618, D28 within D66 a2) only the acting user or the
  handoff executor of a run that worked in the worktree may do them (`isReviewStarter`; a "Revise"
  turn, `context.review`, does not count); anyone else who reads the review (DM / group DM members,
  people or channels it is shared with) gets 403 `resultAcceptStarterOnly` and `canAccept: false`,
  and keeps line comments and "Revise" (D67 f1: their "Add an instruction"). "Revise" (`revise {version, feedback,
  requestId?}`) withdraws an acceptance, starts the agent's next turn through `RunManager.start` as
  the caller (the caller pays) with the version's context (`taskId`, `projectId`, conversation,
  runner) plus `context.review` and `context.resumeRunId`: `#resumeSession` resumes that run's
  provider session when it ran on the same account. A revision without changes hands the review
  back (`pending`). A merge claims its review as `merging` (migration 299) inside the per-workspace lock before any git work, so a revise, an accept or a second merge is refused (409 "A merge of this result is in progress") until it is recorded or rolled back to `accepted`; reads show `merging` as `accepted`. The lock is in-process, so this assumes ONE server process per database: at startup every `merging` row goes back to `accepted`, and a claim older than 10 minutes can be taken over. The commit id is stored before the push, so a merge after an interrupted one reuses that commit when it is still `HEAD` with the accepted tree, instead of building a sibling. `merge` needs the accepted latest version, no active run in the worktree and
  an unchanged tree, the review branch checked out and a history that still starts at the review: it commits the accepted tree as ONE commit on the last trusted point of the workspace (server: the previous merged result of this branch, else the commit the server recorded when it created the workspace, `agent_workspace_starts`, migration 298: for a URL repository the default-branch tip listed with `git ls-remote` and fetched from the URL stored for the repository (PLQ-748, never from refs in the base repository; when the fetch fails no start is recorded and the merge answers 409; the tip is fetched from that URL into a server-owned bare repository `<HIVE_DATA_DIR>/trusted-git/<id>` (the base repository's directory name: the repository id, or the project id for the legacy layout; created with the object format the URL lists, recreated when it differs or is not a repository, removed with the project's files; git runs on it only with `GIT_DIR` and `GIT_CEILING_DIRECTORIES` set, so it never finds a repository around the data directory) (never a worktree or an alternate of the base repository, every object checked by `index-pack`) and then copied to `refs/hive/trusted/tip` in the base repository (with the remote hardening and only the `file` protocol allowed) so per-user task copies get it, while the recorded start stays the commit id; for a kept task branch the fork point is computed in the base repository and recorded only when it exists in the server-owned repository and is an ancestor of the tip there, so planted objects, packs, alternates or commit-graphs in the base repository cannot choose it; server git runs with `GIT_NO_REPLACE_OBJECTS=1`, `GIT_GRAFT_FILE=/dev/null`, `core.commitGraph=false` and `core.multiPackIndex=false`, so grafts, replace refs and commit-graph files do not change history), for a path repository the tip of its default branch read from that repository, which is trusted as the server's own and never pushed; device: the previous merged results of the branch, then the first review's start of the branch, never the current review's own start, so a branch whose earlier reviews were closed without a merge answers 409; a device must announce feature `review_parent`, otherwise the merge asks to update Hive5 Core before anything is committed), and only when that point has exactly the tree the review started from, otherwise 409 "never reviewed"; the device must answer with the parent it used, so no unreviewed agent commit, earlier runs included, leaves the server or the device, and points the review branch at it; links committed in the repository at Claude paths are never deleted (tracked settings links become neutralised files marked skip-worktree, a tracked `.claude` or `.claude/skills` link is left alone and skills are not installed) and snapshots keep them as in `HEAD`; workspace file writes go through `core/safe-fs.ts`, anchored to an open directory (`/proc/self/fd`) on Linux so a link swapped in by a running agent cannot redirect them; a device commits the accepted tree on the task branch, resets the index, and pushes
  the branch (`review-push.ts`, `pushAccepted`; `pullRequestUrl` = GitHub's "new pull request" page). A server
  worktree pushes the review branch from the server-owned review git dir to the URL stored for its repository
  (never the workspace `origin`; path repositories are not pushed); a device is asked to push the accepted `sha` to the GitHub
  repository of the run's repository record (or the project's / the GitHub integration's), never to
  a remote read from the device's repository (PLQ-747); without a GitHub repository the merge says
  to push the branch by hand.
- **Reads**: `GET /runs/:runId/review`, `GET /reviews/by-runs?ids=` (chat cards, ≤ 50 runs),
  `GET /reviews/:id`, `GET /reviews/:id/diff?version=&against=` (computed on demand with
  `--no-ext-diff --no-textconv`, ≤ 300 files, 256 KB per file, 2 MB in total).
- **Events**: `agent.review.changed {reviewId, orgId, runIds, status, latestVersion}`: org, or only
  the people of the runs for a DM review (D11).
- **Web**: run page tab "Changes" (`#przeglad`, D200), the card under the agent's chat reply
  (slot `chat.agent-reply`), `review/ResultDiffView.tsx` (unified / side by side; accepts
  `selection` + `onSelectLines` for PLQ-431 line comments).
- **Device runs (PLQ-572, D60 option i1)**: the device takes the start snapshot (`run.snapshot`,
  feature `result_snapshots`, docs/HIVE5-CORE.md §10.8); `ResultReviews.beginDeviceRun` stores the
  run's worktree as `device:<deviceId>:<path on the device>` (`deviceWorkspace` in contracts) with
  the snapshot as `start_commit`. From then on everything above works unchanged: `ReviewGit`
  (`reviewGitFor(ctx)`) sends each operation of such a worktree to the device through the runners
  service (`review.git`, answers checked with `deviceReviewResultSchemas`) and pages the diff's
  patches (640 KiB per answer, same 300 files / 256 KB / 2 MB limits). Decision checkpoints (D57,
  `refs/hive/decisions/<id>`), line comments and the live "Changes" tab use the same path.
  `merge` commits and pushes on the device with the person's own git credentials (the org's GitHub
  token stays on the server). Offline device: the review stays, the diff answers 503
  (`unavailable`). Known gaps: device runs in one mapped repository share its open review (no
  worktree per task on a device); a parallel run in a temporary worktree and an imported Claude Code
  conversation's folder get no review.

- `latestResultVersion({ orgId, workflowRunIds })` (`result-version.ts`, D185): the newest version in any workspace
  those workflow runs wrote to, so a later chat run on the same worktree also makes older proof outdated.

### The commits of a run (`run-commits.ts`, migration 293, PLQ-908, D184)

`agent_runs.start_head` and `end_head` are the git HEAD of the working copy before and after the run. `agents.workAtCommit(orgId, sha)`
names the run that ended on a commit it made (or whose accepted result Hive5 pushed as that commit), `agents.runCommits(runId)` gives both.
Runs from before the migration have neither.

## Line comments → "Send to agent", live worktree changes (PLQ-431, D34)

Migration `232_agents_diff_comments.sql`; contracts in `packages/contracts/src/diff-comments.ts`;
service `diff-comments.ts` (`DiffComments`), routes in `review-routes.ts`.

- **Comments** are anchored to `path + side (old/new) + start..end` on a result version
  (`review_id + version`) or on the live changes of a run's worktree (`version NULL`). The quote is
  cut from the server's own diff of that state (never taken from the client); lines that are not in
  the change are a 400. `snapshot` (version commit / worktree tree) and `base` are stored so the
  server can tell later whether the lines changed: `outdated` = a deletion inside the range or an
  insertion between its lines in the diff from the snapshot to the latest version (or the worktree
  now); for the old side any change of the file. Drafts are visible only to their author; sent
  comments to everyone who may read the review (every run, D28) or the run (D11). Personal API
  tokens cannot write or send comments.
- **Sending** (the composer's tokens): `POST /reviews/:id/revise {version, feedback, commentIds}`:
  "Revise" with the comments in the prompt (`diffCommentsMessage`: `file:lines`, the quoted code,
  the comment); `POST /runs/:runId/comments/send {commentIds, text}`: while the run works a steer
  (only its acting user, only devices that take steers), after it the next turn:
  "Revise" of the worktree's open review when it has a version, else a resumed turn of the run
  (`followUpContext`), always on the sender's limit (D9). `POST /diff-comments/sent {commentIds,
  chatMessageId}` records comments the chat composer sent (the message must be the sender's).
- **Live worktree**: `GET /runs/:runId/worktree`: runs whose workspace is a git repository: a
  snapshot (temporary index, nothing on the agent's branch) diffed against the open review's base,
  else the turn's start snapshot, else HEAD. `GET /runs/:runId` carries `worktree: boolean`.
- **Web**: diff line selection (click, Shift+click, drag, Enter / Shift+↑↓), inline comment box,
  comment chips in the one message field of the run page (`run/RunMessage.tsx`: "Revise" for an open
  review, a correction or the next turn otherwise); the tab "Changes" (`#zmiany`) refreshes every 5 s
  while the agent works and is linked from the chat work block; a chat turn's comments go to the chat composer as tokens
  (`composerTokens` in `@/shell`).

## Continue a finished run (PLQ-612, D67)

`continue-run.ts`: `POST /runs/:runId/continue {text, requestId?, fresh?}` → `201 {run, mode,
continuesRunId}` (capability `run-continue`). A continuation is a **new run** linked to its source
(`context.continuation = {runId, session: 'same' | 'new'}`), never more turns of the same run.

- **Who**: whoever may read the source run (`canReadRunWith`; a DM run only its members, D11),
  only in an app session (a personal API token, a script, MCP or an agent: 403
  `runContinueAppOnly`). A run that still works answers 409 (`runContinueStillWorking`): it takes a
  steer instead. The caller is always the acting user and payer of the continuation (D9).
- **How** (`continueRunMode`, contracts): an open result review with a version in the run's
  worktree → `revise` ("Revise", D28: the next version needs a new acceptance); the source's payer
  with the provider session still there → `same_session` (`followUpContext`: same device, folder
  and session; the instruction goes in as it is); otherwise `new_session`: the prompt carries the
  original instruction, how it ended, the result and the files it changed (`continuationPrompt`).
  The payer keeps the source's device unless they ask for `fresh`; anyone else never gets the
  source's device, session or conversation session (D60 c1): the run goes to their own devices.
- **Offline device** (g1): a same-device continuation waits like a chat run (D60 a1, 30 min), then
  is blocked with "Hand off…" and the hint to start it fresh on another device (`fresh: true`).
- A continued workflow step runs outside the workflow (`workflowRunId` is not carried).
- Audit: `agent.run.continued` (target: the source run, data: the new run and the mode).
- `GET /runs/:runId/continue` (PLQ-613) → `ContinueRunPreview {runId, mode, payer, outsideWorkflow,
  direct}`: how "Add an instruction" would go for the caller now (`mode: null` while the run still
  works), with the same access rules; nothing is started. The run page uses it for "same session" /
  "new session with context" and "Start fresh" (payer only).

## "End by itself / Wait for me" and the resume window (PLQ-617, D67 b1 c1 e1)

Migration `287_agents_resume_window.sql` (`agent_runs.resume_window_ms`, `resume_released_at`;
NULL for every older row, so they keep the old rule). Capability `run-resume-window`.

- **Window.** Every device run gets
  `job.resumeWindowMs` = the payer's `runEnd.window` (`runEndOf`, Settings → Agent work → "When a run
  ends": 1 h / 24 h / 7 days, default 24 h) and records it in `resume_window_ms` (`dispatch` in `run/backends/device.ts`). The window ends at `finished_at + window`
  (`resumeWindowEndsAt`) or when `resume_released_at` is set. For the payer, `same_session` needs
  the window open (else `new_session`); a run without a recorded window keeps the old rule (the
  provider session is there).
- **"Wait for me"** (`waitForMe` on `POST /:agentId/runs` and on the task's `assign-agent`; the UI
  prefills it from `runEnd.mode`) becomes `context.waitForMe` only for a person's start by hand
  (never from the context, never for a workflow step, an automation or an unattended start). When
  such a run ends with its window open: the "waiting for you" notification (link
  `/agents/runs/:id#waiting`, the Notice Island's `agent_waiting`) instead of "finished", and the
  dashboard's agent activity item says "finished, waiting for you" (`ref.waiting`, neutral chip, not
  "needs a decision") until the window ends or is released.
- **"End"**: `POST /runs/:runId/release` → `{runId, deviceNotified}`: only the run's payer, only in
  the app, only while the window is open (else 409 `runEndNoWindow`; someone else 403
  `runEndOnlyPayer`). Sets `resume_released_at` and sends `run.release` to the device
  (`RunnersService.releaseRun`); an offline device lets its window run out by itself. Audit
  `agent.run.released`. It never accepts a result review (f1).
- **Same-session continuation**: the job carries `continuesRunId` (the device works on in the
  worktree the source kept); the source's window is released (the continuation took the session
  over), and a continuation of a "Wait for me" run waits too.
- `ContinueRunPreview` adds `windowEndsAt` (payer only, while open), `waiting`, `canEnd`.
- Not done: parallel runs still get no start snapshot / result review. The worktree now outlives the
  run for the window, but `review.git` only works in mapped repositories and the review would lose
  its worktree when the window ends; it needs its own design (follow-up).

## Plan first: plan-first runs (PLQ-433, D35)

Migration `235_agents_plan_first.sql`; contracts in `packages/contracts/src/plan-first.ts`; store in
`plans.ts`, tools in `plan-tools.ts`, routes in `plan-routes.ts`.

- **When:** `RunManager.start` → `#planFirstFor`: `context.planFirst === true` (manual run body
  `planFirst`), the conversation default (`agent_plan_first_channels`) or `agents.plan_first`. A
  provider without `provider.planMode` in its active manifest refuses the run
  (`400 plan_first_unsupported`); saving an agent with `planFirst` for it is refused too.
- **Read-only on every runtime** while `agent_runs.plan_phase = 'planning'`:
  `#permissionMode` gives the runtime `read_only` (SDK: plus `planMode`/`submitPlan`, the Claude
  plugin runs `permissionMode: 'plan'` and intercepts `ExitPlanMode`); `#approvalRequester`
  follows the order of `decideToolPermission` (`planning` option): an `ExitPlanMode` arriving there
  hands the plan over, a stop rule still asks a person, everything else is refused before rules,
  autonomy levels and full access (`#refuseWhilePlanning`; `PermissionRules.autoAllow` passes
  `planning` too); `#planTools` wraps every non-read-only tool
  (Hive5, apps, canvas, A2A) so its handler refuses, and adds `submit_plan`.
- **Plan → park → decision:** `submitPlan` keeps the plan in memory (the last one of a turn counts); when the turn
  ends, `parkForPlan` stores it as the next version (`agent_run_plans`) in the same transaction that sets the run to
  `blocked`, so a plan that can be read can be decided. A run that ended first stores no plan. Then
  `agent.plan.changed` and an `approval` notification linking `…?plan=<id>`, unless the plan was settled meanwhile;
  a decision that fails because the run ended cancels the plan instead of reopening it. Test:
  `test/approval-plan-order.test.ts`. A server restart between the hand-over and the end of the turn loses the plan. `POST /plans/:id/decide {action, version}`:
  `approve` → `continuePlan(phase 'approved')` resumes the provider session with the agent's own
  permissions; `revise {feedback}` → `continuePlan(phase 'planning')`; `reject {reason?}` → ends
  the run. A run that ends otherwise cancels its pending plan. Parked plan runs survive restarts
  (kept out of `recoverRestartedRuns`, core re-attach and device orphan handling).
- **Who:** the acting user or an admin who can read the run, app session only (`client !== 'api'`).
- **Who sees it:** `GET /plans/channel/:channelId` and `agent.plan.changed` follow the run read rule (D66,
  `runContentAudience`): participants, members of a DM, people the run is shared with; not every channel reader.
- **Routes:** `GET /plans/channel/:channelId`, `GET /runs/:runId/plans`, `GET /plans/:id`,
  `POST /plans/:id/decide`, `GET|PUT /plan-first/channels/:channelId`. Run details carry `planPhase`.
- **Web:** `plan-first.tsx`: `PlanCard` (chat slot `chat.message.after`, run page, Notice Island
  `notice.actions`), `ChannelPlanFirstToggle` (`channel.header`), `PlanFirstSwitch` (agent form,
  disabled with the reason for providers without plan mode), "Plan first" on the manual run.
- **Dashboard / Inbox / mod+J (PLQ-438):** `planDecisions` (plans.ts) adds every pending plan of the
  viewer's own runs as a `plan` dashboard decision (`ref: planId, runId, agentId, version`, link
  to the card's place). Admins can still decide other people's plans from the card, but those
  plans are not added to the admin's dashboard (the same rule as tool approvals). The web
  decides it in place with the same `PlanCard` (slot `dashboard.decision`: unfolded under the
  Dashboard row with "Przejrzyj plan", in the Inbox details panel). mod+J goes through it like any
  other decision. `agent.plan.changed` refreshes the Dashboard, the Inbox and the status bar.
- **Known gaps:** device runs get no Claude plan mode of their own (they plan
  read-only and hand over with `submit_plan`).

## Decide and report (PLQ-561, D57)

Migration `259_agents_decide_and_report.sql`; contracts in `packages/contracts/src/agent-decisions.ts`;
storage and the switch-on check in `decide-and-report.ts`.

- **Switching it on:** `POST /:agentId/runs {longFlow}` (`longFlowSettingsSchema`:
  `{mode: 'ask'}` or `{mode: 'decide_and_report', budget, toolApprovalPolicy = 'wait',
  planFirstAtStart}`; every budget limit is required and bounded). The route builds
  `RunAgentOptions.longFlow = {settings, enabledBy: <the person>, via: 'app' | 'api'}`;
  `RunManager.start` calls `checkLongFlowRequest` before the run exists: `canEnableDecideAndReport`
  allows the run's payer or an org admin in an app session, refuses API tokens
  (`decideAndReportApiToken`), agents and agent-started runs (`provenance.kind = 'agent'`) and
  anyone else (403). A `longFlow` / `decisionMode` in the run context is dropped. The settings land
  in `agent_run_long_flow` (`flow_id` = the run, or the workflow run a caller passes as `flowId`).
  `planFirstAtStart: true` sets `context.planFirst` (a provider without plan mode refuses the run).
- **Records:** `recordDecision(ctx, {runId, decision})` validates `agentDecisionInputSchema` (2-6
  options, exactly one `recommended`, `chosenKey` = the recommended one, reason 1-2000 characters,
  checkpoint ref under `refs/hive/decisions/`), refuses runs in `ask` mode (409
  `not_decide_and_report`) and `impact: 'irreversible'` (400 `irreversible_decision`: such a
  question waits for a person), stores principal (acting user) and payer (`resolveRunPayer`),
  channel / conversation / workflow ids from the run context, and emits `agent.decision.recorded`.
  `supersedes` marks the older record `superseded` and emits `agent.decision.changed`.
- **Routes:** `GET /runs/:runId/decisions` (`RunDecisionsResponse`: mode, settings, decisions), same
  visibility as the run (D11).
- **Tools (PR 2):** the runner passes `decisionMode` and `recordDecision` to `buildHiveTools`
  (`#decisionTools`, every runtime: SDK, Hive5 Core, device through `/mcp/run`). In
  `decide_and_report` `request_decision` and `ask_choices` take `options[].recommended`, `reason`
  and `impact` (`reversible` default); the handler checks 2-6 options, exactly one recommended and
  a non-empty reason (else a tool error telling the agent what to fix, nothing recorded or asked),
  records the decision (source per tool) and returns `{status: 'decided', decided_by: 'agent', key,
  choice, reason, decision_id}` at once; the turn goes on, no card is posted. `impact:
  'irreversible'` takes the `ask` path unchanged (the card, the wait / end of turn). The tool
  descriptions and the system prompt (`prompt.ts`, `decisionMode`) explain the rules; in `ask` mode
  schemas, descriptions and prompt are unchanged. In both modes a `request_decision` that times
  out now returns the recommended option (when one was marked) and a note asking the agent to say
  in its reply what it took and why (no DB record in `ask` mode).
- **Checkpoint (PR 2):** `recordDecision` fills `checkpoint.turn` (the caller's, else the run's
  current turn from `agent_turn_usage`) and, for a run with a server worktree (`agent_runs.start_commit`
  set by `ResultReviews.beginRun`), the open review and its latest version and a snapshot of the
  worktree on `refs/hive/decisions/<decision id>` (`ReviewGit.snapshot` + `commit`: a temporary
  index, a commit only that ref points to; branch, index and files untouched). Device runs and runs
  without a git worktree get no `worktreeRef`. A failing snapshot is logged and never blocks the
  decision; a failed insert deletes the ref. Like result version refs, decision refs are not pruned
  yet (they live in the repository, not in the worktree).
- **"Change to…" (PR 4):** `decision-changes.ts`, migration `271_agents_decision_changes.sql`
  (`change_delivery`, `change_error`). `POST /decisions/:id/change {key, text?, requestId}`
  (`changeAgentDecisionSchema` → `ChangeAgentDecisionResponse {decision, delivery, revisionRunId,
  payer, replayed}`). App session only (API tokens 403 `decisionChangeApiToken`). Who: the person
  reported to; in a conversation who can write there (DM: members only, an admin outside the DM
  gets 404, D11; other channels also admins); without a conversation admins; anyone else who can
  read the run 403. A conditional UPDATE `decided | confirmed → change_requested` makes the first
  click win; a later different click gets 409 `decision_already_changed` with
  `AgentDecisionChangeConflict` (who changed it, or the newer record) in `error.details`; the same
  `requestId` (same person, same decision) returns the stored result (`replayed: true`, a
  concurrent duplicate waits up to 10 s for the first one's delivery). `applied | failed` records
  are changed through a new record with `supersedes` (the old one `superseded`, `chosen_key` = the
  choice in force). The clicker pays (D9): checked up front with `resolveRunPayer` (acting user =
  clicker): no connected account → 409 `payer_no_account`, a used-up window → 409
  `limit_exhausted`, nothing changes, no fallback ("Hand off…" in the UI). Delivery: the deciding
  run still active → `steer` when the clicker is its payer and the runtime takes it, else `queued`
  (delivered on `agent.run.finished`, and by a sweep at startup); after the run → `turn` (the
  clicker's provider session of the conversation or of the run exists) or `new_run` (prompt with
  the original instruction, result, review version and the decision). A server worktree with an
  open review and a version goes through `ResultReviews.revise` (new version, acceptance
  withdrawn, D28). `applying` → `applied` when the revision run succeeds, else `failed` with
  `change_error`; a start that fails at once undoes the claim. The revision of a decide-and-report
  run joins the decision's flow (`agent_run_long_flow`, same budget and tool approval policy,
  `planFirstAtStart: false`, `resumeAfterReset` carried over, enabled by the clicker), so the flow
  budget (PR 7) counts it as a run of the flow. A flow parked on its budget (or ended there)
  refuses the click with 409 `flow_budget_parked` (`decisionChangeFlowParked` / `...Ended`); a
  queued change meeting a parked flow at the end of its run becomes `failed`. Workflow
  node decisions (part 6, migration `274_agents_decision_workflow_revision.sql`): the change
  calls `WorkflowsService.startRevision` (a revision run of the workflow from the decision point,
  started and paid by the clicker), delivery `workflow_revision`, `revision_workflow_run_id`;
  `stopRunning` in the body stops the flow's running run(s) first, otherwise 409
  `workflow_run_running` undoes the claim. `workflow.run.updated` of the revision run (and the
  startup sweep) settles it: `applied` when it succeeds, else `failed`. Without the workflows
  service: 409 `decision_change_unsupported`. "Start from the decision point"
  (worktree reset to `checkpoint.worktreeRef`) is not implemented.
- **Flow budget (PR 7):** `flow-budget.ts`, migration `264_agents_flow_budget.sql`
  (`agent_flow_budgets`: one row per flow with the limits in force, start, per-provider window
  tally, status `active | parked | ended` and the last stop; `agent_run_pauses.reason =
  'flow_budget'` with `flow_id` / `flow_stop`; `agent_run_long_flow.resume_after_reset`).
  - *Counting:* unreviewed decisions = `agent_run_decisions.status = 'decided'` of the flow; runs =
    `agent_run_long_flow` rows of the flow; window = per provider, `tallyWindowShare` over every
    reading since the flow's first one (a later reset time or a drop in use starts a new window;
    each window counts up to its last reading), read with the chain brake's `createWindowReader`
    (`window-share.ts`, D40); duration = since the flow's first run. `flowBudgetHits`: decisions and
    window at `>=` the limit, duration at `>=`, runs when the runs about to start would exceed it.
  - *Chat / task runs:* `RunManager.#flowAtStepBoundary` runs next to the 95 % check after every
    tool result / usage event; a reached limit (or a flow another run parked) interrupts the run and
    `#finalize` parks it on a `flow_budget` pause (`blocked`, the payer and the acting user get an
    `approval` notification linking `limitPause=<id>`). Open pauses survive restarts as before
    (`pausedRunIds`). An ended flow cancels its running runs at their next step.
  - *Workflows:* `AgentsService.checkFlowBudget({orgId, flowId, payerId, budget, providers,
    workflowRunId})` before each agent step (counts the step as a run). Not allowed: the flow is
    parked with `workflow_run_id`, the payer gets a notification (`flowBudget=<flowId>`) and a
    Dashboard decision; the engine waits for `agent.flow_budget.decided` (server only). The engine
    side is wired by PLQ-561 PR 5.
  - *Deciding:* `POST /flow-budgets/:flowId/decide {continue | end}` or, for a parked run, `POST
    /limit-pauses/:id/decide {continue | cancel}` (`after_reset` / `handed_off` are 400). Only the
    payer continues, an admin can end it (D170; not the person behind the run unless they pay), never an API token
    (`flowBudgetAppOnly`). "Continue (+N)" raises every limit reached now by `FLOW_BUDGET_GRANT`
    (10 decisions, 10 runs, 20 points of window share, 6 h) past its use, within
    `FLOW_BUDGET_BOUNDS` (409 `flow_budget_at_maximum` when that is impossible, e.g. 7 days); the
    waiting run continues in its session (`FLOW_BUDGET_RESUME_PROMPT`; the 95 % guard keeps
    watching). "End" cancels every waiting run of the flow. Dashboard / Inbox: `flow_budget`
    decisions for the payer (`flowBudgets.decisionsFor`); `limit_pause` decisions skip these pauses.
  - *Resume after reset chosen up front* (`longFlow.resumeAfterReset`, default off): a 95 % pause
    of such a run is scheduled right away (`resume_at` = reset + 1 min, `decided_by` = the person
    who switched the mode on). The budget stop itself always waits for a person; restarts stay D31.
- **Reporting (PR 3, `decision-report.ts`):** who sees a decision: the person it is reported to
  (the run's acting user) and the members of the run's conversation, only while they may read the
  run (`access.ts`: a DM's decisions never reach an admin outside it, D11). Admins who may read the
  run may act on it from the run page. Inbox contributor `agents.decisions`: one `agent_decision`
  item per flow (`flow:<flowId>`, filters "Agent decisions" and "Agent activity", never "Needs a
  decision"), timed by the newest decision so it comes back unread on a new one.
  `GET /api/agents/flows/:flowId/decisions` (the details panel; decisions on readable runs plus
  `actionable` ids), `GET /api/agents/runs/:runId/decisions` (also `actionable`),
  `POST /api/agents/decisions/:id/confirm` ("OK, keep it": `decided` → `confirmed`, app session
  only, idempotent, 409 `decision_already_changed` after a change, emits `agent.decision.changed`).
  Dashboard counter `agentDecisions` ("Agents decided for you": unreviewed decisions reported to
  the viewer). When a flow ends (a single run's `agent.run.finished`, a workflow run's terminal
  `workflow.run.updated`) or parks (95 % pause, flow budget stop) with unreviewed decisions, each
  person they were reported to gets one notification of kind `agent` whose link ends in
  `#agent-decisions`: a plain (non-sticky) Notice Island notice without the decision sound.
- The workflow node and the per-workflow default (PR 5) and workflow revision runs (part 6) are in
  the workflows module README. Refuse-and-continue for tool approvals (PR 8) is below.

### Refuse after 15 minutes and continue (PLQ-561 part 8, D57 answer c)

Migration `268_agents_tool_refusals.sql`; contracts in `packages/contracts/src/tool-refusals.ts`;
code in `refuse-and-continue.ts` (+ `ApprovalCenter` `refuse` hook, `RunManager` approval path).

- **When:** the run's `agent_run_long_flow.tool_approval_policy = 'refuse_after_15m'` and a **tool**
  approval goes to a person (after stop check, plan-first, rules, autonomy level, "Approve and
  finish" grant). `wait` (default) and runs without the mode are unchanged: no timer.
- **Never:** stop rules (D33, D58) keep waiting, and `request_approval` (the agent asking a person)
  keeps waiting. A refusal only narrows: the approval becomes `rejected` with `decided_by` NULL;
  nothing is ever approved by the timer (D5). A person's answer that lands first wins (the row is
  decided only while `pending`; answering clears the timer).
- **Timer:** `approvalClock` (tests swap it for a fake clock), counted from when the call was
  asked; a hive5-core approval adopted after a restart keeps its original deadline.
- **What the agent hears:** `ApprovalOutcome.agentMessage` ("Nobody was available … find another
  way, or finish and say which step still needs this call"), sent as the deny message to
  the device.
- **Report:** a row in `agent_tool_refusals`, a `thinking` line in the transcript, a notification
  to the person the run asked, and the run page card (`GET /runs/:runId/tool-refusals`, same
  visibility as the run, D11).
- **"Approve and finish":** `POST /tool-refusals/:id/finish {requestId}`. The person the run asked
  or an admin, app session only (API tokens 403), when the run has ended (409 while active). The
  next turn must resume the refused run's provider session **on the clicker's account** (D9:
  the clicker runs and pays): otherwise (session gone, reset, or on another person's account) 410
  `approveAndFinishSessionGone` and nothing is started or claimed. The first click wins (409 for
  any other click; the same `requestId` returns the same turn). The follow-up run gets
  `RunAgentOptions.approveOnce`, bound only when its acting user claimed the refusal; there the same
  tool with the same input (the free-text `description` aside) is allowed once, recorded as an
  approval decided by the clicker (inserted and approved in one transaction, so nobody reads it as pending). Any other call asks as usual; stop rules still stop. When
  starting the turn fails (e.g. the clicker's limit), the claim is released.
  The follow-up turn runs without the long-flow settings: it is one explicit human approval, so it
  works in `ask` mode and outside the flow budget (D57).

## Worktree cleanup after a merged PR (PLQ-437)

`worktree-cleanup.ts`, migration `241_agents_worktree_cleanup.sql`, capability `worktree-cleanup`.

- **Trigger:** `integration.event` from the GitHub app, `pull_request.closed` with
  `pull_request.merged = true` (a webhook verified with the org's secret). The payload is data:
  it only selects candidates.
- **Matching:** server agent worktrees of the same org (`agent_runs.cwd` of runs with
  `context.taskId` or a `repo_id`, accepted only under `workspaces/<taskId>`,
  `workspaces/runs/<runId>` or their `workspaces/users/<u>/...` variants,
  `WorkspaceManager.isAgentWorktree`) whose checked-out branch is the PR's head branch and whose
  repository is the PR's repository. D36: the repository is the run's `repo_id` (else its task's
  `repoId`) and its `githubRepo` / source URL; without one, the project's legacy settings
  (`githubRepo`, `repoUrl`), the GitHub mapping, else the worktree's `origin`.
- **Setting** "remove worktree after merge" (`agent_worktree_settings.on_merge`, admins):
  `auto` removes the worktree right away when nothing would be lost, `ask` (default) asks,
  `never` does nothing. Blockers that always turn `auto` into a question: changed or untracked
  files (`dirty`), a HEAD that is not the PR's head commit or its ancestor (`unmerged_commits`),
  a queued or active run in the worktree (`active_run`; also refuses a manual removal).
- **Who decides:** the people who ran agents in the worktree (they get an `agent` notification
  linking `/settings?tab=agents-worktrees`) and admins. `POST /worktree-cleanups/:id/remove|keep`.
- **The branch stays:** `git worktree remove --force` keeps it in the base repository; a
  standalone clone (isolated runs) first fetches its branch into the base repository
  (`WorkspaceManager.baseRepoPath`: the repository's path, `repos/<repoId>` or the reused
  pre-D36 `repos/<projectId>`; fast-forward only, otherwise nothing is removed). An open result
  review of the worktree then answers its diff with `410 gone`, as before for a missing workspace.
- **Devices:** not tracked. Device runs work in the person's own checkout (PLQ-455: the local
  path mapped per repository); the detached worktrees hive5-core creates for parallel runs are
  removed when the run ends.
- **Known gaps:** PR events that arrive only through polling (no webhook) do not trigger the
  cleanup (the poller does not emit `integration.event`); no realtime refresh of the settings list.

## Egress allowlist: Settings → Agent network (PLQ-555, PLQ-560, D53, D55)

- **Storage** (migration 246): `agent_egress_settings` (one row per org: `enforced`,
  `include_defaults`, `allow`; no row = the default: enforced, defaults included, no own entries,
  `restrictedBy: 'default'`, PLQ-560) and
  `agent_egress_projects` (one row per project override: `enforce`, `add_entries`,
  `remove_entries`). Contracts: `packages/contracts/src/egress.ts`.
- **Routes** (`egress.ts`): `GET /egress` (members: the UI says what agents cannot reach),
  `PUT /egress`, `PUT|DELETE /egress/projects/:projectId` (org admins; audited as
  `agent.egress.*`). Entries are validated strictly (`parseEgressEntry`): domain names with at
  least two labels or `*.` wildcards over them; IPs, ports, schemes, paths, `*`, `*.com`, single
  labels, `_` and non-ASCII (punycode required) are refused. At most 200 entries per list.
- **How "narrow" and "extend" combine** (`effectiveEgress`, shared with the UI):
  `restricted = org.enforced OR project.enforce`, and `restrictedBy` says why: `org` (an admin
  saved it on), `project` (the project's own switch), `default` (the org has no row; D55);
  `effective = ((defaults if includeDefaults) ∪ org.allow) \ project.remove ∪ project.add`.
  `remove` drops whole entries as written (default entries included), never a subdomain from a
  wildcard; an entry cannot be both added and removed. A project can switch the restriction on
  for itself, never off when the org has it on. When a project removes a default entry the run
  gets `includeDefaults: false` and the full list; otherwise `includeDefaults: true` and only the
  entries beyond the defaults (so the daemon's own default list stays the source of truth).
- **Runs:** the effective policy is read right before the run starts (the project is the run's
  `projectId`, else the project of its task / repository).
  - device runs: `RunnerJob.network` with `mcpOrigins: [origin of the server's public MCP URL]`,
    also when it is a LAN or tailnet address (feature `egress_mcp`). `dispatch` (`run/backends/device.ts`) adapts the job to
    the device (HIVE5-CORE §10.1).
  - **Devices that cannot enforce it** (without `egress_proxy` or `egress_mcp`):
    - explicit restriction (`org`, `project`): never unrestricted. No proxy at all → the run fails
      ("update the Hive5 app"); a proxy without `egress_mcp` → the
      PLQ-555 policy without `mcpOrigins` (the device gets the exact host of the MCP URL on its
      allowlist when it is a domain; Hive5 tools stay unreachable inside a sandbox on loopback or
      a private address).
    - default restriction (`default`): the run keeps the direct network and the transcript says
      why ("Network: not restricted. … Update it, or save the setting to require the
      restriction."), so older devices keep working.
  - The transcript gets one `thinking` line ("Network: only the allowlist …") without the domains.
- **Default: on** (D53 default deny, switched on by PLQ-560, D55). An org without a stored row is
  restricted to the default list. Saving the settings makes the restriction explicit; while the
  default is unsaved the panel shows "Default, not binding yet" and "Make it binding", which saves
  the values unchanged. Without a sandbox (Windows,
  `sandbox: none`, the production server container) the proxy is a policy for tools that honour
  the proxy variables only (HIVE5-CORE §9.7).

## Network access per agent (PLQ-562, D56)

- **Setting** (migration 255): `agents.network_access` (`none` | `allowlist` | `allowlist_plus` |
  `full`, default `allowlist`) and `agents.network_extra_domains` (only with `allowlist_plus`, at
  most 50, validated like the org list). `Agent.network` on the wire; absent = `allowlist`.
  Contracts: `packages/contracts/src/agent-network.ts`.
- **Org permissions** (same migration): `agent_egress_settings.agent_extra_domains` and
  `agent_full_access`, both off by default and for every existing org; part of `PUT /egress`
  (absent = off). Org admins change them in Settings → Agent network.
- **Combination** (`effectiveAgentEgress`, one pure function for the server and the UI):
  - `allowlist`: `effectiveEgress(org, project)` unchanged (PLQ-555 / PLQ-560 behaviour).
  - `allowlist_plus`: that list plus the agent's domains, when the list restricts the run at all.
  - `full`: not restricted, also where the org or a project restricts.
  - `none`: always restricted, `restrictedBy: 'agent'` (an explicit restriction: it fails closed
    exactly like an admin-saved one): only the API domains of the agent's provider
    (`EGRESS_DEFAULT_GROUPS` with the provider's id), and only those the org / project list keeps
    when it restricts. The run's Hive5 tools come through the pinned MCP origin (`mcpOrigins`).
  - A widening the org does not permit (any more) is applied as `allowlist` (`downgraded`).
- **Saving** (`service.ts`): narrowing is always allowed; a new or changed `full`, or
  `allowlist_plus` with domains, is refused with 403 `agent_network_not_permitted` unless the org
  permits it. An unchanged setting is not checked again, so an agent whose permission was
  withdrawn stays editable (its runs get the stricter result). Changes are audited as
  `agent.safeguards.updated` with `fields: ['network']`.
- **Runs**: device jobs (`RunnerJob.network`) and
  every caller (chat, workflows, automations, reviews) go through `#egressFor`, so all of them honour
  it. Each run records what it got in `agent_runs.network` (`AgentRunNetwork`: requested and applied
  mode, restricted, entry count, downgrade reason) and adds a transcript line when the agent's setting
  shaped it. The run page shows it in "Details"; the agent page shows the org-level result
  (`AgentNetworkSummary`).
