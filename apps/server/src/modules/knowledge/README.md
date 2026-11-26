# Server module: `knowledge`

**Owner:** the `knowledge` module agent. Work only inside `apps/server/src/modules/knowledge/` (and
`apps/web/src/modules/knowledge/` for the UI). Shared files (core, contracts, plugin-sdk, shell) are
read-only for module agents — see `docs/ARCHITECTURE.md`.

## Scope
Wiedza — „second brain” (PLAN §10): zakresy org/projekt/użytkownik/agent, typy dokumentów, tagi, linki, historia wersji, full-text Postgres (konfiguracja `hive`, pgvector przygotowany), pamięć remember/recall, `guidelinesFor`, serwer MCP `hive` pod `/mcp` (streamable HTTP, Bearer = osobisty token API, `ctx.auth.verifyToken`).

## Contract
- Entry: `index.ts` exporting `register(ctx: ModuleContext)` (types from `../../sdk.ts`).
  The module is skipped until `index.ts` exists.
- Routes: `ctx.app` is mounted at **`/api/knowledge`**.
- Migrations: `migrations/NNN_knowledge_<opis>.sql`, numbers **700-799**.
- Services: provides `knowledge` (KnowledgeService); mounts `/mcp` on `ctx.rootApp` — interfaces in `packages/contracts/src/services.ts`.
- Events: `knowledge.*` from `HiveEventMap` (`packages/contracts/src/events.ts`); add new ones with
  `declare module '@hive/contracts'` inside this module.
- Web: /knowledge; nav Wiedza (50).
- Tests: `*.test.ts` next to the code, using `createTestApp({ modules: ['knowledge'] })` from
  `apps/server/test/helpers.ts`.
