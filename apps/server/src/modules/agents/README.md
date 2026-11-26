# Server module: `agents`

**Owner:** the `agents` module agent. Work only inside `apps/server/src/modules/agents/` (and
`apps/web/src/modules/agents/` for the UI). Shared files (core, contracts, plugin-sdk, shell) are
read-only for module agents — see `docs/ARCHITECTURE.md`.

## Scope
Agenci (PLAN §4) i konta AI użytkowników (PLAN §5): definicje agentów, statusy working/blocked/done/idle, uruchamianie przez provider plugin (Claude Agent SDK, `CLAUDE_CONFIG_DIR` użytkownika działającego), narzędzia hive jako MCP in-process, skille materializowane do `.claude/skills`, guidelines wstrzykiwane do instrukcji, workspace (git worktree) dla zadań.

## Contract
- Entry: `index.ts` exporting `register(ctx: ModuleContext)` (types from `../../sdk.ts`).
  The module is skipped until `index.ts` exists.
- Routes: `ctx.app` is mounted at **`/api/agents`**.
- Migrations: `migrations/NNN_agents_<opis>.sql`, numbers **200-299**.
- Services: provides `agents` (AgentsService) and `providers` (ProvidersService, on top of `ctx.plugins.getProvider()`) — interfaces in `packages/contracts/src/services.ts`.
- Events: `agent.*` from `HiveEventMap` (`packages/contracts/src/events.ts`); add new ones with
  `declare module '@hive/contracts'` inside this module.
- Web: /agents, sidebar: Agenci (30) with status dots; settings panel „Konta AI”.
- Tests: `*.test.ts` next to the code, using `createTestApp({ modules: ['agents'] })` from
  `apps/server/test/helpers.ts`.

## Implementation notes (v1)

- **Services**: `agents` (base `AgentsService` + module extras in `AgentsServiceImpl`: `getAgentDetails`, `createAgent`, `updateAgent`,
  `installFromManifest`, `cancelRun`, `getHandle`) and `providers` (+ `info`, `update`, `userContext`, `plugin`).
- **runAgent context**: `projectId`, `taskId` (→ git worktree `<HIVE_DATA_DIR>/workspaces/<taskId>` on branch
  `hive/task-<n>` from `project.settings.repoPath | repoUrl | githubRepo`), `channelId/threadId` (default target of
  `post_message`), `transcript` (added to the system prompt unless already in the prompt), `conversationKey`
  (resume the provider session of the previous run with the same key, agent and user), `runnerTarget` (`server` | `my-device` | `device:<id>`).
- **Accounts**: `CLAUDE_CONFIG_DIR = <HIVE_DATA_DIR>/users/<userId>/claude`; runs fail fast when the acting user has no connected account.
- **Status**: raw `agents.status` + `turn`; per-user `agent_seen.seen_turn` turns `done` into `idle` (`POST /:id/seen`).
- **Approvals**: `ask_first` tool calls and the `request_approval` tool create `agent_approvals` rows; run/agent become
  `blocked`; `POST /api/agents/approvals/:id {decision, comment}` (acting user or admin).
- **Live stream**: WS topic `agent.run:<runId>` (`agent.run.event`); transcript `GET /api/agents/runs/:runId` (all events except text deltas).
- **Marketplace**: `marketplace.installed|updated|uninstalled` with `kind: agent` create/update/archive agents
  (`source: marketplace`); app tools via `automations.appTools` (includes the project ↔ repo / Sentry mapping), falling back to `marketplace.getAppTools`.
- Routes: `/api/agents` (CRUD, `/options`, `/:id/runs`, `/runs/:runId[/cancel]`, `/approvals`, `/providers/:provider/{status,login,login/complete,logout,limits,update}`).

## Runtimes (PLAN §4a/§4b, docs/HIVE-CORE.md §11)

Server runs execute in one of two runtimes (`agent_runs.runtime`):

- **`core`** — a session of the **hive-core** daemon (`core-bridge.ts`, `RunManager.#executeOnCore`).
  `HIVE_AGENT_RUNTIME=core|sdk|auto` (default `auto`: core when `HIVE_CORE_SOCKET` /
  `<HIVE_DATA_DIR>/core/run/hive-core.sock` answers, else SDK). The session runs as a per-user uid
  (`isolation.runAsKey = user:<id>`, `HIVE_CORE_REQUIRE_ISOLATION=1` to require it,
  `HIVE_CORE_SANDBOX=auto|bwrap|none`), with only explicit env additions (`sandbox-policy.ts`:
  `HIVE_GIT_TOKEN`; never DATABASE_URL/SESSION_SECRET/…), in a **per-user workspace**
  (`workspaces/agents/<agent>/users/<user>`, tasks: standalone clone `workspaces/users/<user>/<task>`)
  whose repository Claude Code settings are neutralised first (`WorkspaceManager.neutralizeClaudeSettings`).
  Hive5 tools reach the session through the run-scoped MCP **`POST /mcp/run`** (`run-mcp.ts`,
  `hive_run_…` tokens, HMAC in `agent_run_tokens`, expire 15 min after the run). Read-only tools are
  `allowedTools`; ask-first prompts arrive as `approval.requested` → `ApprovalCenter` (row with
  `external_id` = core request id) → `session.approve`. Steer works (`POST /runs/:id/steer`).
- **`sdk`** — fallback: in-process Agent SDK through the provider plugin (`plugins/claude/1.2.0`:
  no repository settings, clean allowlisted env, skills as a local plugin).

**Restarts**: one event subscription (`hive.source = server`) with a persisted cursor
(`agent_core_cursor`) and per-run dedupe (`agent_runs.core_last_seq`). On boot `reattachCoreRuns()`
re-binds every active `core` run to its session, adopts pending approvals, replays missed events and
fails runs whose session vanished; `RunManager.close()` only detaches core runs (they keep running).
A daemon restart ends a turn `interrupted`; with the recovery prompt the daemon resumes it (`--resume`).

**Device runs** (`runtime = device`): the job carries `project`, `workspace`, `mcp` (public
`/mcp/run` URL + run token), `idempotencyKey`. Ask-first approvals on the device are relayed through
the runners hub (`ApprovalRelaySink.approval`) to the run's requester. On boot `keepDeviceRuns()`
keeps device runs for `RUNNER_RESUME_GRACE_MS`; the device's hello lists them and
`adoptDeviceRun()` re-binds them (pending approvals are asked again), the rest fail.

Routes added: `GET /api/agents/runtime` → `{ server: 'core' | 'sdk' | 'unavailable' }`. The run
detail includes `run.runtime`. Migration `202_agents_core_runtime.sql`. The experimental herdr runtime
was removed (Hive5 Core replaces it).
