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
- Web: /marketplace; nav Marketplace (60); app settings on the item page (tab „Ustawienia”); Settings → „Integracje” is the automations module's panel.
- Tests: `*.test.ts` next to the code, using `createTestApp({ modules: ['marketplace'] })` from
  `apps/server/test/helpers.ts`.

## Implementation

| file | what |
|---|---|
| `catalog.ts` | loader of `catalog/<kind>s/<slug>/<ver>` + `plugins/<slug>/<ver>` (code wins over listings), sha256, content validation, `CatalogIndex`, `dependenciesOf` |
| `formats.ts` | zod formats: `workflow.json` (React Flow style, see `catalog/workflows/README.md`), `automation.json` (`catalog/automations/README.md`), SKILL.md frontmatter; `toWorkflowGraph()` |
| `resolver.ts` | pure dependency resolution (`planInstall`), dependents, orphans (autoremove), changelog since version |
| `service.ts` | `MarketplaceService` (+ extensions declared in `types.ts`), installations, settings with AES-GCM secrets, app handles |
| `org-items.ts` | user-created items (drafts → immutable published versions, materialized to `dataDir/orgs/<org>/…`) |
| `routes.ts` | REST API below; `webhooks.ts` — `POST /webhooks/<app>/<orgId>` (alias of the canonical `/api/plugins/<app>/webhook?org=<orgId>`) |
| `channel-template.ts` | rodzaj `channel-template` (PLAN §15.1 p.10): schemat manifestu, `CatalogManifest`, walidacja zmiennych |
| `template-channels.ts` | „Nowy kanał z szablonu”: lista szablonów, podgląd, tworzenie kanału (dokument, agenci, przypięcia, TTL), przypięcia |
| `migrations/300_marketplace_init.sql` | `installations`, `marketplace_org_items` |
| `migrations/301_marketplace_channel_templates.sql` | rodzaj `channel-template` w CHECK obu tabel |
| `migrations/302_marketplace_channel_pins.sql` | `channel_template_instances` (z jakiego szablonu powstał kanał), `channel_pins` |

## REST (`/api/marketplace`)

Read = member, install/update/uninstall/settings = admin; org items: any member creates, author or admin edits/publishes.

| method & path | body / query | response |
|---|---|---|
| `GET /items` | `?kind&q` | `{ items: CatalogItemView[] }` |
| `GET /items/:kind/:slug` | `?version` | `{ item: CatalogItemDetail }` (content, files, deps, dependents, changelog) |
| `GET /items/:kind/:slug/plan` | `?version` | `{ steps }` — what an install would do |
| `GET /installations` | `?kind` | `{ installations: InstallationView[] }` (secrets stripped, `secretsSet`) |
| `GET /updates` | | `{ updates }` |
| `POST /installations` | `{ kind, slug, version? }` | 201 `{ installation, steps }` — 409 `dependency_missing / dependency_conflict / unavailable` |
| `POST /installations/:kind/:slug/update` | `{ version? }` | `{ installation, steps }` |
| `PATCH /installations/:kind/:slug` | `{ enabled?, settings? }` (secret: string = set, `null`/`""` = clear) | `{ installation }` |
| `GET /installations/:kind/:slug/settings` | | `{ fields, settings, secretsSet, webhookUrl }` |
| `POST /installations/app/:slug/test` | | `{ result: { ok, message } }` |
| `DELETE /installations/:kind/:slug` | `?force=1` | `{ removed }` — 409 with `details.dependents` when used by others |
| `GET /catalog/status`, `POST /catalog/reload` | | catalog errors / rescan disk (admin) |
| `GET /org-items` | `?kind` | `{ items: OrgItemSummary[] }` |
| `POST /org-items` | `{ kind, name, description, content, slug?, version?, category?, tags?, icon?, dependencies?, agent?, guideline? }` | 201 `{ item }` (draft) |
| `GET/PATCH /org-items/:id` | partial fields | `{ item }` (drafts only editable) |
| `POST /org-items/:id/publish` | `{ notes }` | „Publikuj do marketplace organizacji” |
| `POST /org-items/:kind/:slug/versions` | `{ bump: patch\|minor\|major }` | 201 new draft from latest published |
| `DELETE /org-items/:id` · `DELETE /org-items/:kind/:slug` | | draft / whole item (not when installed) |

## Szablony kanałów (`channel-template`, PLAN §15.1 p.10)

Katalog: `catalog/channel-templates/<slug>/<wersja>/` (opis w `catalog/channel-templates/README.md`).
Schemat manifestu z `@hive/plugin-sdk` nie zna jeszcze tego rodzaju — moduł waliduje go lokalnie
(`channel-template.ts`) i wewnętrznie używa `CatalogKind` (= `MarketplaceKindV3`). Metody z kontraktu
(`list`, `getInstalled` bez `kind`) pomijają szablony, bo inne moduły znają tylko `MarketplaceKind`.
Agenci, workflow i automatyzacje z szablonu są jego zależnościami (instalują się razem z nim).

| metoda i ścieżka | body / query | odpowiedź |
|---|---|---|
| `GET /channel-templates` | | `{ templates: ChannelTemplateView[] }` (zainstalowane i dostępne) |
| `GET /channel-templates/:slug` | | `{ template }` |
| `POST /channel-templates/preview` | `createChannelFromTemplateBodySchema` | `{ preview: { channelName, topic, canvas, missing } }` |
| `POST /channels/from-template` | `{ slug, version?, projectId, variables, name? }` | 201 `{ channel, canvas, pins, agents, ttlDays, warnings }` |
| `GET /channels/:channelId/pins` | | `{ pins, template }` |
| `DELETE /channels/:channelId/pins/:pinId` | | `{ pins }` (piszący w kanale) |

Szablon musi być zainstalowany; administrator instaluje go „w locie” przy tworzeniu kanału.
Nazwa kanału powstaje z `namePattern` (slug); zajęta nazwa dostaje przyrostek `-2`, `-3` …
Zdarzenie `marketplace.channel.pins.changed` (odbiorcy kanału).

## Service extensions (`types.ts`)

`getItem`, `planInstall`, `update`, `listUpdates`, `getAppSettings` (decrypted), `getAppContext`
(plugin + `AppContext`, `emit` → `integration.event` + `automations.emitTrigger`), `getAppTools`,
`runAppAction("github.comment", input)`, `getWorkflowGraph`. Events: `marketplace.installed|updated|uninstalled`
(org audience), `marketplace.settings.updated`, `marketplace.item.published`, `integration.event` (internal).

Other modules react to installs (agents → create agent from manifest, workflows → import graph,
automations → create disabled automation) via `marketplace.installed/updated` +
`services.marketplace.getInstalledItem()`.

Webhooks: configure external systems with content type `application/json` and URL
`<HIVE_BASE_URL>/webhooks/<app>/<orgId>` (alias; the app settings show the canonical `/api/plugins/<app>/webhook?org=<orgId>`). Secrets are encrypted with a key
derived from `SESSION_SECRET` — rotating it requires re-entering integration secrets.
