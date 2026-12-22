# Server module: `workspace-tools`

The external workspace tools herdr, Orca and Rex on the server (D54, D98): local session routes, live views, the
Orca handoff and the device settings push. An optional module (D86): an org admin or owner switches it off in
Settings → Modules; no row in `org_modules` means on. Each tool is also its own experimental feature, off by default
(D12, D46, D54); a tool works only when both are on.

While the module is off in an org, every route below answers 404 `module_off`, `PATCH /api/runners/devices/:id` with
tool switches answers the same, every device of the org gets every tool off (`device.settings`), live views end and
the Orca poller skips the org. The stored switches and handoffs stay as they are.

It knows the runners module only through the `deviceWorkspace` service (devices, the hub's local sessions, live
views, settings and the Orca handoff request; `packages/contracts/src/services/device-workspace.ts`) and gives it
the `workspaceGate` port for `PATCH /devices/:id`. It has no migrations: `runner_devices.integrations` (migrations
803, 811) and `runner_orca_handoffs` (migration 815) were created by runners and keep their names. The `hive5-core`
protocol is unchanged.

## Files

| file | what |
|---|---|
| `index.ts` | manifest (`optional: true`, settings), the `workspaceGate` port, listeners, routes |
| `settings.ts` | `HIVE_RUNNER_LIVE_LEASE_MS` (live view lease), `HIVE_ORCA_HANDOFF_POLL_MS` (Orca poller); the names predate the module |
| `runtime.ts` | module switch and feature checks, effective device settings and their push, `localView` |
| `routes.ts` | `/api/runners/local-sessions*` (paths unchanged) |
| `live.ts` | live views: lease, per-user limit, input limits, owner-only bytes, control audit |
| `orca-handoff.ts` | `/api/runners/orca/*` and the poller |

## Behaviour

- **herdr** (docs/HIVE5-CORE.md §17, migration 803, `test/herdr.test.ts`): per-device opt-in
  `herdr {export, import}` (`PATCH /devices/:id`), pushed as `device.settings` after every hello;
  runners with feature `local_sessions` report herdr's agent panes (`local.sessions`, kept in memory,
  `runner.local_sessions.changed` to the owner) → `GET /local-sessions`; `GET /local-sessions/:id/screen`
  asks the device (`local.read` → `local.read.result`). Owner only.
- **herdr live** (PLQ-470, D38, §17.8, `live.ts`, `routes.ts`, `test/herdr-live.test.ts`): runners with
  `local_sessions_live` relay a live view and the owner's typing: `POST /local-sessions/:id/live`
  (`local.attach` → `local.attach.result`), `…/live/:attachId/input|resize|keepalive`,
  `DELETE …/live/:attachId`. Bytes reach only the owner (`runner.local_live.*` events); a view ends
  without a keep-alive for 60 s, when the device disconnects or the import is switched off. Control
  sessions are audited (`runner.herdr.control_started|control_ended`, counts only).
- **external workspaces** (PLQ-543, D54, §17.9, migration 811): the switches are stored per tool in
  `runner_devices.integrations` (jsonb `{herdr: {export, import}}`, a missing tool = off) and sent
  as `Device.integrations` (and `Device.herdr`), `PATCH /devices/:id {integrations}` (the older
  `{herdr}` still works; `integrations` wins), `device.settings {integrations, herdr}`. Each tool has
  its own experimental feature (`EXTERNAL_WORKSPACE_FEATURES`), and the runner features its list and live view
  need are one table (`EXTERNAL_WORKSPACE_RUNNER_FEATURES`). Since PLQ-544 the in-memory
  snapshot is keyed by device **and tool** (`RunnerHub.localSessions(deviceId, source)`; a
  `local.sessions` replaces only its own tool's snapshot, sessions of another tool in it are
  dropped, a disconnect clears every tool) and the routes take `source` (`?source=herdr|orca|rex`, no
  `source` = herdr for older clients); `runner.local_sessions.changed {deviceId, source}`.
- **Orca** (PLQ-544, PLQ-545, D54, §17.9, `test/orca.test.ts`): behind the preview
  feature `orca` (off by default) and the server capabilities `orca-import`, `orca-export`,
  `orca-live`; `PATCH /devices/:id {integrations: {orca: {export, import}}}` stores both switches
  (PLQ-545; before it the export was stored as off). Runners with `local_sessions_orca` report
  Orca's agents (`local.sessions {source: "orca", version}`); `GET /local-sessions?source=orca`
  lists them (with `version`, `live`, and `outdated: true` for an online device whose hive5-core
  does not know Orca), `GET /local-sessions/:id/screen?source=orca` reads the terminal's screen
  through the device. Owner only. Live view (PLQ-545): runners with `local_sessions_orca_live` get
  `POST /local-sessions/:id/live` for an `orca:` session (always `keepSize`: Orca keeps the
  terminal's size; `flavor: legacy` = polled screen) with the same lease, per-user view limit,
  input limits and owner-only bytes as herdr (`live.ts` keeps the tool per view); the audit is
  `runner.orca.control_started|ended` (counts, never the text); switching a tool's import off ends
  only that tool's views. An older device answers `orcaLiveNotSupported` (the page keeps the
  preview).
- **Orca handoff** (PLQ-546, D54, §17.9, `orca-handoff.ts`, migration 815,
  `test/orca-handoff.test.ts`): "Open in Orca" on a task. `GET /orca/handoffs?taskId=`
  (the task's handoffs, the caller's own devices with `supported`, the dialog's draft: prompt, the
  task's Linear key, its GitHub repository), `GET /orca/devices/:id/options` (Orca's repositories
  and agents on the device), `POST /orca/handoffs {taskId, deviceId, repoId, repoName, agent,
  prompt, linkLinear, outsideBilling: true}` (10/min), `DELETE /orca/handoffs/:id` (dismiss). Only
  a person (an API token gets `orcaHandoffOnlyPerson`), only the device's owner, only with the
  `orca` feature, only a device with `orca_handoff`; capability `orca-handoff`. Only the task's own
  Linear issue is ever linked. Audit `runner.orca.handoff|handoff_failed|handoff_returned|
  handoff_dismissed|handoff_expired` (never the prompt). A timer (`HIVE_ORCA_HANDOFF_POLL_MS`, 30 s)
  asks the device about open handoffs; `done` becomes one untrusted system comment on the task
  through `ctx.services.tasks.addComment` (claimed with a conditional update, reopened if the
  comment fails), the task is never moved; open handoffs expire after 14 days.
- **Rex** (PLQ-547, D54, §17.10, `test/rex.test.ts`): an experiment, both directions.
  Behind the preview feature `rex` (off by default) and the server capability `rex`; `PATCH
  /devices/:id {integrations: {rex}}` stores export and import. Runners with `local_sessions_rex`
  report Rex's agents (`?source=rex`, `outdated: true` without the feature); the preview reads the
  block through the device, and `POST /local-sessions/:id/live` with a `rex:` session opens a live
  view (needs `local_sessions_live` too), checked against the `rex` feature and import, audited as
  `runner.rex.control_started` / `control_ended`. Switching one tool's import off ends only that
  tool's views (`LiveViews.closeDevice(deviceId, reason, source)`).
- **herdr is experimental** (PLQ-494, D46, `test/herdr-experimental.test.ts`): everything
  above needs the preview feature `herdr` (off by default) for the device owner. Off: the device gets
  `device.settings` all off (after a hello, and on `user.settings.changed` / `features.changed`, only
  when the effective value changed), `PATCH` with `herdr` and the herdr routes answer
  `herdrIntegrationOff`, `GET /local-sessions` is empty. The stored switches are kept.
