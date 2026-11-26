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
  (resume the provider session of the previous run with the same key, agent and user), `runnerTarget` (only `server` in v1).
- **Accounts**: `CLAUDE_CONFIG_DIR = <HIVE_DATA_DIR>/users/<userId>/claude`; runs fail fast when the acting user has no connected account.
- **Status**: raw `agents.status` + `turn`; per-user `agent_seen.seen_turn` turns `done` into `idle` (`POST /:id/seen`).
- **Approvals**: `ask_first` tool calls and the `request_approval` tool create `agent_approvals` rows; run/agent become
  `blocked`; `POST /api/agents/approvals/:id {decision, comment}` (acting user or admin).
- **Live stream**: WS topic `agent.run:<runId>` (`agent.run.event`); transcript `GET /api/agents/runs/:runId` (all events except text deltas).
- **Marketplace**: `marketplace.installed|updated|uninstalled` with `kind: agent` create/update/archive agents
  (`source: marketplace`); app tools via `automations.appTools` (includes the project ↔ repo / Sentry mapping), falling back to `marketplace.getAppTools`.
- Routes: `/api/agents` (CRUD, `/options`, `/:id/runs`, `/runs/:runId[/cancel]`, `/approvals`, `/providers/:provider/{status,login,login/complete,logout,limits,update}`).
