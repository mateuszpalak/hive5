# Server module: `apps`

The runtime of installed app plugins (`plugins/<slug>/`, manifest kind `app`): their settings and
secrets, tools, actions, action checks, the per-app project mapping and the public webhook route
(D100, PLQ-673). A **required** module (`optional: false`, no switch in Settings → Features): agents,
workflows and the integration modules need app tools and settings even when automations are off
in an org.

## Contract
- Entry: `index.ts`; no routes under `/api/apps`, no migrations, no tables of its own.
- Service: `apps` (`AppsService`, `packages/contracts/src/services/apps.ts`): `availableApps`,
  `appSettings`, `registerAppMapping`, `withProject`, `summary`, `list`, `save`, `remove`, `test`,
  `listActions`, `runAction`, `checkAction`; `tools` and `load` (typed by `@hive/plugin-sdk`) by
  declaration merging in `types.ts`. No optional methods (D95).
- Layer 0 in `hive/service-layers` (D95, D100): it calls no layered module directly. Upward calls
  go through the `appAutomations` port (provided by `automations`): an app's `AppContext.emit` and
  the webhook's `emitTrigger` and `isOn`.
- Data: the table `automation_integrations` (migrations 600, 608, 616 of automations) keeps its name
  (f1, D100). Settings come from the marketplace installation when the marketplace is loaded, else
  from the row; secrets in the row are sealed with `JsonSecretBox` (key from `sessionSecret`, info
  `hive/automations/integrations`, unchanged so old rows open).
- Settings UI and API: Settings → Integrations and `/api/automations/integrations*` stay in the
  automations module, which adds the delivery part (webhook activity, pollers) to `summary`/`list`.

## Files

| file | what |
|---|---|
| `index.ts` | manifest, provides `apps`, registers the webhook route, drops a deleted project from `settings.projects` |
| `service.ts` | `createAppsService`: wires store, mapping, summaries, editor, runtime and actions |
| `store.ts` | available apps, plugin loading, the row, effective settings (marketplace, else the sealed row) |
| `runtime.ts` | `load` (settings through the mapping, `AppContext`), `test`, `receiveWebhook`; tools, actions and action checks |
| `mapping.ts` | per-app project mapping registered by `integrations-github` / `integrations-sentry` (D97) |
| `editor.ts` | `save` / `remove` of settings and secrets (through the marketplace when loaded) |
| `summary.ts` | `summary` / `list` without the delivery part |
| `crypto.ts` | `JsonSecretBox` |
| `webhooks.ts` | `POST /api/plugins/:slug/webhook?org=` |

## Webhook

`POST /api/plugins/:slug/webhook?org=<orgId>`: rate limit 300 a minute, body limit 5 MiB, raw body kept for the
plugin's signature check (JSON and form deliveries). Unknown app or one without webhooks: 404
`not_found`; no org whose settings verify the signature: 401 `invalid_signature`; automations off in
the org or not loaded: 404 `module_off` (after the signature check, nothing processed). Otherwise
each event goes to `appAutomations.emitTrigger` and the bus event `integration.event`, and the answer
is 202 `{ accepted, events, runIds }`; a signed body that was already processed gives `accepted: 0,
duplicate: true`, one the plugin cannot read gives 400. `?org=` may be left out only on a server with one
organization. The payload is handed to the app's project mapping first
(`withProject`; a plugin-given `repoId` is dropped).
