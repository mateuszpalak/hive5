# Server module: `workflows`

**Owner:** the `workflows` module agent. Work only inside `apps/server/src/modules/workflows/` (and
`apps/web/src/modules/workflows/` for the UI). Shared files (core, contracts, plugin-sdk, shell) are
read-only for module agents — see `docs/ARCHITECTURE.md`.

## Scope
Workflow z bramkami akceptacji (PLAN §8): definicje-grafy z wersjonowaniem, trwały silnik (stan kroków w DB, wznawialny po restarcie — start w `ctx.onReady`), węzły agent/approval/condition/action/human_task, live diagram (@xyflow/react) przez topic WS `workflow.run:<id>`, powiadomienia do zatwierdzających.

## Contract
- Entry: `index.ts` exporting `register(ctx: ModuleContext)` (types from `../../sdk.ts`).
  The module is skipped until `index.ts` exists.
- Routes: `ctx.app` is mounted at **`/api/workflows`**.
- Migrations: `migrations/NNN_workflows_<opis>.sql`, numbers **500-599**.
- Services: provides `workflows` (WorkflowsService); topic authorizer `workflow.run` — interfaces in `packages/contracts/src/services.ts`.
- Events: `workflow.*` from `HiveEventMap` (`packages/contracts/src/events.ts`); add new ones with
  `declare module '@hive/contracts'` inside this module.
- Web: /workflows; nav Workflow (30).
- Tests: `*.test.ts` next to the code, using `createTestApp({ modules: ['workflows'] })` from
  `apps/server/test/helpers.ts`.
