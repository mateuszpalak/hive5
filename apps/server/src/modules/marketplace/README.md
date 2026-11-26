# Server module: `marketplace`

**Owner:** the `marketplace` module agent. Work only inside `apps/server/src/modules/marketplace/` (and
`apps/web/src/modules/marketplace/` for the UI). Shared files (core, contracts, plugin-sdk, shell) are
read-only for module agents — see `docs/ARCHITECTURE.md`.

## Scope
Marketplace (PLAN §6): katalog z `catalog/` + elementy organizacji, instalacja/odinstalowanie/aktualizacja per org (tabela `installations`), wersje semver niemutowalne + SHA-256, zależności, changelog, publikowanie własnych elementów; aktywacja pluginów kodowych przez `ctx.plugins.activate(slug, version)`. Webhooki aplikacji (`/webhooks/<app>` na `ctx.rootApp`) → `services.automations.emitTrigger`.

## Contract
- Entry: `index.ts` exporting `register(ctx: ModuleContext)` (types from `../../sdk.ts`).
  The module is skipped until `index.ts` exists.
- Routes: `ctx.app` is mounted at **`/api/marketplace`**.
- Migrations: `migrations/NNN_marketplace_<opis>.sql`, numbers **300-399**.
- Services: provides `marketplace` (MarketplaceService) — interfaces in `packages/contracts/src/services.ts`.
- Events: `marketplace.*` from `HiveEventMap` (`packages/contracts/src/events.ts`); add new ones with
  `declare module '@hive/contracts'` inside this module.
- Web: /marketplace; nav Marketplace (60); settings panel „Integracje” (apps settings).
- Tests: `*.test.ts` next to the code, using `createTestApp({ modules: ['marketplace'] })` from
  `apps/server/test/helpers.ts`.
