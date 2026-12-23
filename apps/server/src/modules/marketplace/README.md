# Server module: `marketplace`

**Owner:** the `marketplace` module agent. Work only inside `apps/server/src/modules/marketplace/` (and
`apps/web/src/modules/marketplace/` for the UI). Shared files (core, contracts, plugin-sdk, shell) are
read-only for module agents. See `docs/ARCHITECTURE.md`.

## Scope
Marketplace (PLAN §6): the catalog from `catalog/` + organization items, install/uninstall/update per org (`installations` table), immutable semver versions + SHA-256, dependencies, changelog, publishing your own items; activation of code plugins through `ctx.plugins.activate(slug, version)`. App webhooks (`/webhooks/<app>` on `ctx.rootApp`) → the `appAutomations` port (`emitTrigger`, D100).

## Contract
- Entry: `index.ts` exporting `register(ctx: ModuleContext)` (types from `../../sdk.ts`).
  The module is skipped until `index.ts` exists.
- Routes: `ctx.app` is mounted at **`/api/marketplace`**.
- Migrations: `migrations/NNN_marketplace_<description>.sql`, numbers **300-399**.
- Services: provides `marketplace` (MarketplaceService): interfaces in `packages/contracts/src/services/marketplace.ts`.
- Events: `marketplace.*` from `HiveEventMap` (`packages/contracts/src/events.ts`); add new ones with
  `declare module '@hive/contracts'` inside this module.
- Web: /marketplace; nav Marketplace (60); app settings on the item page (tab "Settings"); Settings → "Integrations" is the automations module's panel.
- Tests: `*.test.ts` next to the code, using `createTestApp({ modules: ['marketplace'] })` from
  `apps/server/test/helpers.ts`.

## Implementation

| file | what |
|---|---|
| `catalog.ts` | loader of `catalog/<kind>s/<slug>/<ver>` + `plugins/<slug>/<ver>` (code wins over listings), sha256, content validation, `CatalogIndex`, `dependenciesOf` |
| `formats.ts` | zod formats: `workflow.json` (React Flow style, see `catalog/workflows/README.md`), `automation.json` (`catalog/automations/README.md`), SKILL.md frontmatter; `toWorkflowGraph()` |
| `resolver.ts` | pure dependency resolution (`planInstall`), dependents, orphans (autoremove), changelog since version |
| `service.ts` | `MarketplaceService` (+ extensions declared in `types.ts`), installations, settings with AES-GCM secrets, app handles |
| `service/` | factories composed by `service.ts`: `deps.ts` (catalog store, org item files), `views.ts` (row to view mapping), `install.ts` (install, update, uninstall), `browse.ts` (catalog and installed lookups), `settings.ts` (enable, settings), `apps.ts` (code app handles) |
| `org-items.ts` | user-created items (drafts → immutable published versions, materialized to `dataDir/orgs/<org>/…`) |
| `routes.ts` | REST API below; `webhooks.ts`: `POST /webhooks/<app>/<orgId>` (alias of the canonical `/api/plugins/<app>/webhook?org=<orgId>`) |
| `channel-template.ts` | the `channel-template` kind (PLAN §15.1 p.10): manifest schema, `CatalogManifest`, variable validation |
| `template-channels.ts` | "New channel from template": template list, preview, channel creation (document, agents, pins, TTL), pins |
| `migrations/300_marketplace_init.sql` | `installations`, `marketplace_org_items` |
| `migrations/301_marketplace_channel_templates.sql` | the `channel-template` kind in the CHECK of both tables |
| `migrations/302_marketplace_channel_pins.sql` | `channel_template_instances` (which template a channel came from), `channel_pins` |
| `migrations/305_marketplace_guideline_approval.sql` | turns off guidelines whose current version no admin approved |

## REST (`/api/marketplace`)

Permissions (D74, rules in `@hive/contracts` `marketplace-permissions.ts`):

- read, install (also a template installed on the fly): **member**;
  providers and guidelines (directly or as a dependency, also through a template): **admin**. An installed guideline is
  a mandatory rule in every agent run of the organization, like an org-scope guideline written by hand;
- update (also by installing another version or as a dependency of another item): **the installer or an admin** (D153);
- turn on / off, uninstall: **the installer (`installed_by`) or an admin**, guidelines: **admin** (a guideline left without
  dependents stays installed when a member uninstalls the item that needed it); `force` past dependents: **admin**;
- built-in items (`PERMANENT_ITEMS`: the Guide agent `hive5-guide` and its skill, D106): nobody turns them off or uninstalls them (409); `guide.ts` installs the Guide in every organization at start and when a person joins, as the org owner, and updates built-in items to the newest catalog version (D107);
- settings of apps and providers (org credentials), `GET .../settings` for them and the connection test: **admin**;
  settings of other kinds (an automation's pickers): the installer or an admin, and a non-admin picks only channels they can read;
- catalog status / reload: **admin**;
- org items: any member creates, the author or an admin edits / publishes / deletes.

Installs, updates and uninstalls are audited the same way whoever does them (`marketplace.install|update|uninstall`).

| method & path | body / query | response |
|---|---|---|
| `GET /items` | `?kind&q` | `{ items: CatalogItemView[] }` |
| `GET /items/:kind/:slug` | `?version` | `{ item: CatalogItemDetail }` (content, files, deps, dependents, changelog) |
| `GET /items/:kind/:slug/plan` | `?version` | `{ steps }`: what an install would do |
| `GET /installations` | `?kind` | `{ installations: InstallationView[] }` (secrets stripped, `secretsSet`) |
| `GET /updates` | | `{ updates }` |
| `POST /installations` | `{ kind, slug, version? }` | 201 `{ installation, steps }`; 409 `dependency_missing / dependency_conflict / unavailable` |
| `POST /installations/:kind/:slug/update` | `{ version? }` | `{ installation, steps }` |
| `PATCH /installations/:kind/:slug` | `{ enabled?, settings? }` (secret: string = set, `null`/`""` = clear) | `{ installation }` |
| `GET /installations/:kind/:slug/settings` | | `{ fields, settings, secretsSet, webhookUrl }` |
| `POST /installations/app/:slug/test` | | `{ result: { ok, message } }` |
| `DELETE /installations/:kind/:slug` | `?force=1` | `{ removed }`; 409 with `details.dependents` when used by others |
| `GET /catalog/status`, `POST /catalog/reload` | | catalog errors / rescan disk (admin) |
| `GET /org-items` | `?kind` | `{ items: OrgItemSummary[] }` |
| `POST /org-items` | `{ kind, name, description, content, slug?, version?, category?, tags?, icon?, dependencies?, agent?, guideline? }` | 201 `{ item }` (draft) |
| `GET/PATCH /org-items/:id` | partial fields | `{ item }` (drafts only editable) |
| `POST /org-items/:id/publish` | `{ notes }` | "Publish to the organization marketplace" |
| `POST /org-items/:kind/:slug/versions` | `{ bump: patch\|minor\|major }` | 201 new draft from latest published |
| `DELETE /org-items/:id` · `DELETE /org-items/:kind/:slug` | | draft / whole item (not when installed) |

## Channel templates (`channel-template`, PLAN §15.1 p.10)

Catalog: `catalog/channel-templates/<slug>/<version>/` (described in `catalog/channel-templates/README.md`).
The manifest schema from `@hive/plugin-sdk` does not know this kind yet: the module validates it locally
(`channel-template.ts`) and internally uses `CatalogKind` (= `MarketplaceKindV3`). The contract methods
(`list`, `getInstalled` without `kind`) skip templates, because other modules only know `MarketplaceKind`.
The agents, workflows and automations of a template are its dependencies (they are installed together with it).

| method and path | body / query | response |
|---|---|---|
| `GET /channel-templates` | | `{ templates: ChannelTemplateView[] }` (installed and available) |
| `GET /channel-templates/:slug` | | `{ template }` |
| `POST /channel-templates/preview` | `createChannelFromTemplateBodySchema` | `{ preview: { channelName, topic, canvas, missing } }` |
| `POST /channels/from-template` | `{ slug, version?, projectId, variables, name? }` | 201 `{ channel, canvas, pins, agents, ttlDays, warnings }` |
| `GET /channels/:channelId/pins` | | `{ pins, template }` |
| `DELETE /channels/:channelId/pins/:pinId` | | `{ pins }` (writers in the channel) |

The template must be installed; any member installs it "on the fly" when creating the channel (D74).
The channel name comes from `namePattern` (slug); a taken name gets the suffix `-2`, `-3` …
Event `marketplace.channel.pins.changed` (channel recipients).

## Service extensions (`types.ts`)

`getItem`, `planInstall`, `update`, `listUpdates`, `getAppSettings` (decrypted), `getAppContext`
(plugin + `AppContext`, `emit` → `integration.event` + the `appAutomations` port, D100), `getAppTools`,
`runAppAction("github.comment", input)`, `getWorkflowGraph`. Events: `marketplace.installed|updated|uninstalled`
(org audience), `marketplace.settings.updated`, `marketplace.item.published`, `integration.event` (internal).

Other modules react to installs (agents → create agent from manifest, workflows → import graph,
automations → create disabled automation) via `marketplace.installed/updated` +
`services.marketplace.getInstalledItem()`.

Webhooks: configure external systems with content type `application/json` and URL
`<HIVE_BASE_URL>/webhooks/<app>/<orgId>` (alias; the app settings show the canonical `/api/plugins/<app>/webhook?org=<orgId>`). Secrets are encrypted with a key
derived from `SESSION_SECRET`; rotating it requires re-entering integration secrets.
