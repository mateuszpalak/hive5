# Server module: `tasks`

**Owner:** the `tasks` module agent. Work only inside `apps/server/src/modules/tasks/` (and
`apps/web/src/modules/tasks/` for the UI). Shared files (core, contracts, plugin-sdk, shell) are
read-only for module agents — see `docs/ARCHITECTURE.md`.

## Scope
Zadania i kanban (PLAN §7): tablica per projekt z konfigurowalnymi kolumnami, drag&drop (@dnd-kit), przypisanie do osoby/agenta, etykiety, priorytet, linki; zadanie z rozmowy z transkryptem; synchronizacja Linear (przez app plugin `linear`).

## Contract
- Entry: `index.ts` exporting `register(ctx: ModuleContext)` (types from `../../sdk.ts`).
  The module is skipped until `index.ts` exists.
- Routes: `ctx.app` is mounted at **`/api/tasks`**.
- Migrations: `migrations/NNN_tasks_<opis>.sql`, numbers **400-499**.
- Services: provides `tasks` (TasksService) — interfaces in `packages/contracts/src/services.ts`.
- Events: `task.*` from `HiveEventMap` (`packages/contracts/src/events.ts`); add new ones with
  `declare module '@hive/contracts'` inside this module.
- Web: /tasks; nav Zadania (20).
- Tests: `*.test.ts` next to the code, using `createTestApp({ modules: ['tasks'] })` from
  `apps/server/test/helpers.ts`.
