# Server module: `automations`

**Owner:** the `automations` module agent. Work only inside `apps/server/src/modules/automations/` (and
`apps/web/src/modules/automations/` for the UI). Shared files (core, contracts, plugin-sdk, shell) are
read-only for module agents — see `docs/ARCHITECTURE.md`.

## Scope
Automatyzacje/rutyny (PLAN §9): wyzwalacze cron (croner) / webhook / event wewnętrzny (subskrypcja `ctx.bus.onAny`), akcje: agent, workflow, zadanie, wiadomość; historia przebiegów, „brak zmian” bez spamu; pętla Sentry → zadanie → workflow bugfix.

## Contract
- Entry: `index.ts` exporting `register(ctx: ModuleContext)` (types from `../../sdk.ts`).
  The module is skipped until `index.ts` exists.
- Routes: `ctx.app` is mounted at **`/api/automations`**.
- Migrations: `migrations/NNN_automations_<opis>.sql`, numbers **600-699**.
- Services: provides `automations` (AutomationsService) — interfaces in `packages/contracts/src/services.ts`.
- Events: `automation.*` from `HiveEventMap` (`packages/contracts/src/events.ts`); add new ones with
  `declare module '@hive/contracts'` inside this module.
- Web: /automations; nav Automatyzacje (40).
- Tests: `*.test.ts` next to the code, using `createTestApp({ modules: ['automations'] })` from
  `apps/server/test/helpers.ts`.

## Implementation notes
- Files: `engine.ts` (matching, dedupe, action pipeline, "brak zmian"), `schedule.ts` (croner, presets, slot claim),
  `filter.ts` / `template.ts` (`{{path | default}}`), `integrations.ts` (app runtime; settings via the marketplace
  when loaded, else sealed in `automation_integrations`), `webhooks.ts` (`POST /api/plugins/:slug/webhook?org=`),
  `catalog-bridge.ts` (installed `catalog/automations/*` → automations), `routes.ts`, `service.ts`.
- Extra service methods (declaration merging in `types.ts`): `createAutomation`, `getAutomation`, `listAutomations`,
  `runNow`, `appTools(orgId, slugs?)`, `runAppAction(orgId, 'github.comment', input)`, `listAppActions`.
- Events: `automation.updated`, `automation.run.started`, `automation.run.finished`, `automation.deleted` (audience org);
  failures send a `notification` to the owner.
- "No changes": agent answer `[[brak-zmian]]` (or action `noChangesMarker`), duplicate dedupe key, empty message →
  run status `no_changes`, nothing posted; consecutive scheduled no-change runs collapse (`repeatCount`).
