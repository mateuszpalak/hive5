# Server module: `tailscale`

The Tailscale integration for "Add server (VPS)" (PLQ-532, D51, D86, D98). An optional module (D86): an org admin or
owner switches it off in Settings → Features; no row in `org_modules` means on. While it is off in an org, every route
below answers 404 `module_off` and the `tailscale` service refuses an auth key with the same code; the stored
connection stays as it is.

Opt-in per org, admins only. The integration is the built-in Marketplace item `app:tailscale` (`catalog/apps/tailscale`,
`app.builtin`, no plugin code; PLQ-637). Only admins install, turn off or uninstall it. Without an enabled installation
`GET` answers `{connected: false, installed: false}` and PUT, devices, auth keys and the install command's auth key
refuse with `tailscale_not_installed`; DELETE still deletes.

It has no migrations of its own: the table `runner_tailscale_integrations` was created by runners migration 807 and
keeps its name (D98).

## Files

| file | what |
|---|---|
| `index.ts` | manifest (`optional: true`), provides the `tailscale` service, routes, Marketplace sync |
| `integration.ts` | module switch, Marketplace installation check, sealed credentials, status, the `tailscale` service (`createAuthKey`, `discardAuthKey`) |
| `routes.ts` | `GET|PUT|DELETE /api/runners/tailscale`, `GET /api/runners/tailscale/devices`, `POST /api/runners/tailscale/auth-keys` (admin); the paths predate the module and stay so the desktop and web keep working |
| `marketplace.ts` | `marketplace.uninstalled` deletes the stored connection (audited as `runner.tailscale.disconnected`, system actor); on start an org with a stored connection and no installation gets one (actor: `connected_by`, else an owner), idempotent |
| `client.ts` | the Tailscale API client: only `https://api.tailscale.com` (`fetch` resolved at call time; tests stub it), OAuth tokens cached per org until a minute before they expire, bounded and validated responses |
| `repo.ts` | `runner_tailscale_integrations` |

## Routes

`GET` is the status without secrets; `PUT` connects with an OAuth client or an API key, verified by a token exchange
and a device list; `DELETE` disconnects. `POST /auth-keys` makes a one-time, pre-authorized, tagged key valid for at
most 1 h, returned once and never stored. The secret is sealed with the core secret box (`sha256-bare` format,
purpose `hive-runner-tailscale`). Audit: `runner.tailscale.connected|disconnected|auth_key_created`.

The runners install command (`POST /api/runners/install-command` with `tailscale`) asks the `tailscale` service for an
auth key first; a refused key leaves no pairing token behind. Without the module it refuses with
`tailscale_not_installed`.

## Tests

`test/tailscale.test.ts` (routes, install command, module switch), `test/marketplace.test.ts` (PLQ-637),
`test/client.test.ts` (client).
