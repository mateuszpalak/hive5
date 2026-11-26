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
