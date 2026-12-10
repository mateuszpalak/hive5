# Server module: `runners`

Device registry and the `/ws/runner` endpoint (PLAN §4a, docs/HIVE5-CORE.md §10). Migrations 800–849.

- **Code layout** (PLQ-662): `index.ts` only wires the module. `runtime.ts` builds the hub, the live
  views and the shared device helpers, `service.ts` is the `RunnersService`, and the HTTP routes live
  in `routes/` by domain (`devices`, `live`, `claude-sessions`, `provider-login`, `pairing`,
  `pairing-tokens` with `/install-command`, `host-runner`, `socket` for `/ws/runner`). `RunnerHub`
  dispatches runner messages through a handler table keyed by message type.
- **Devices**: `POST/GET/PATCH/DELETE /api/runners/devices`. Tokens `hive_dev_…` (HMAC stored).
  Online status = live `/ws/runner` connection (`runner.device.changed`). `GET /devices` lists the
  caller's own devices (admins: every device of the org).
- **D60 (PLQ-568, PLQ-573): a device runs only its owner's runs (c1).** `resolveDevice`,
  `onlineDeviceOf`, `devicesOf` and `runCandidates` (the inputs of `resolveRunRunner`: online
  state, sandbox switch and reported sandbox, `egress_proxy`, preferred device) see only the
  person's own devices (`repo.ownIn`). `POST /devices/:id/shares` is refused (`deviceSharingEnded`);
  old `runner_device_shares` rows grant nothing and can still be removed (`DELETE …/shares/:userId`).
  **Preferred device (d1):** `GET / PUT /api/runners/preferred-device` `{ deviceId | null }`
  (`runner_preferred_devices`, migration 819; only one's own device, audited
  `runner.device.preferred`). Runs without a device choice go there when it is online, else to any
  other online own device. Unattended workflow and
  automation starts go to the author's chosen device and need a working sandbox (`sandboxStatus`)
  and the network restriction (PLQ-574). The judge job (PLQ-571) and result snapshots (PLQ-572)
  add `/ws/runner` messages (HIVE5-CORE §11). A self-hosted server's own host is paired like any
  VPS, as one person's device (`docs/RUNNER-VPS.md` "Runner on the server's own host").
- **Pairing** (device-code flow, `pairing.ts`, migration 801): `POST /pairings` (no auth, 10/min) →
  user code + poll token; the logged-in user confirms in Settings → Devices
  (`/settings?tab=devices&pair=CODE`, `GET /pairings/:code`, `POST /pairings/approve|deny`); the runner
  polls `POST /pairings/:id/poll` and gets the device token exactly once (AES-GCM sealed until then).
  The desktop app uses the same flow with a confirmation dialog ("Pair this device") and stores the
  token in the OS keychain.
- **One-time pairing tokens** (PLQ-506, D48, migration 805, `pairing.ts` `PairingTokensRepo`,
  `test/runners-pairing-tokens.test.ts`): an org admin mints `POST /pairing-tokens {name?,
  ttlMinutes? (≤ 60, default 15), useAsMyDevice?}` → `hive_rpt_…` shown once (HMAC stored, scope
  `runner`, audited); a headless machine (`hive5-core pair --token-file -`, `runner.sh`) redeems it
  once at `POST /pairing-tokens/redeem` (Bearer token, no session, 10/min) for a device owned by the
  admin who minted it. Unknown / used / expired / revoked / creator no longer admin: the same 401.
  `GET /pairing-tokens` lists the last 7 days without secrets, `DELETE /pairing-tokens/:id` revokes.
- **Host runner from the installer** (PLQ-590, D64 2b, extends D48; migration 825, `routes/host-runner.ts`,
  `test/runners-host-claim.test.ts`): `server.sh` installs `runner.sh` on its host unpaired with a
  host secret (`hive_host_…`) that stays on the host (the runner's state, 0600); `.env` holds only
  its SHA-256 (`HIVE_HOST_RUNNER_SECRET_HASH`, a `MODULE_ENV_KEYS` entry). The runner's claim helper
  polls `POST /host/poll` (Bearer secret, no session, 30/min) every 10 s: unknown secret 401,
  removed or already paired 410 (it stops), else `unclaimed` (liveness kept in memory). `GET /host`
  (admins of the server's first org) says `none | unclaimed | connecting | claimed | removed`,
  `online` and `canClaim`. Only the **first admin** (an owner or admin of the oldest org, earliest
  account first: the account created with the setup token) may `POST /host/claim` (runner online,
  once: the row's primary key is the secret hash) or `POST /host/remove`. The claim mints an
  ordinary one-time pairing token for the claimant (`useAsMyDevice`, 15 min, `via: host_claim`),
  sealed in `runner_host_claims` until the next poll hands it out once; the runner redeems it with
  `hive5-core pair --token-file -`, so the device is the claimant's like any D48 pairing. A claim
  whose token lapses unused goes back to `unclaimed`. Audited: `runner.host.claimed`,
  `runner.host.removed` (plus the token's own `runner.pairing_token.created` / `runner.device.paired`).
  An unclaimed host runner has no device and gets no runs; the server gets no new way to run
  anything on its host (D60).
- **Install command** (PLQ-532, `test/runners-tailscale.test.ts`): `POST /install-command {name?,
  ttlMinutes?, useAsMyDevice?, serverUrl? (default: base URL), tailscale?: {tags?, expiryMinutes?}}`
  (admin) mints the same one-time pairing token (audited with `via: install_command`) and, with
  `tailscale`, a Tailscale auth key first (a refused key leaves no token behind) → `{command, args,
  scriptUrl, pairingToken, tailscaleAuthKey}`. `args` is `RunnerInstallArgs`
  (`packages/contracts/src/runner-install.ts`, shared with the desktop app, PLQ-533).
- **Tailscale** (PLQ-532, D51, migration 807, `tailscale.ts` client, `tailscale-routes.ts`,
  `test/runners-tailscale.test.ts`, `test/tailscale-client.test.ts`): opt-in per org, admins only.
  `GET|PUT|DELETE /tailscale` (status without secrets / connect with an OAuth client or API key,
  verified by a token exchange and a device list / disconnect), `GET /tailscale/devices`,
  `POST /tailscale/auth-keys` (one-time, pre-authorized, tagged, at most 1 h, returned once, never
  stored). The secret is sealed with `tokenBox` (core `createSecretBox`, `sha256-bare` format, purpose `hive-runner-tailscale`); OAuth access
  tokens are cached in memory per org until a minute before they expire. Only
  `https://api.tailscale.com` is called (`fetch` resolved at call time; tests stub it).
  PLQ-637 (D86): the integration is the built-in Marketplace item `app:tailscale`
  (`catalog/apps/tailscale`, `app.builtin`, no plugin code; admins only install, turn off or
  uninstall it). Without an enabled installation `GET` answers `{connected: false, installed: false}`
  and PUT, devices, auth keys and the install command's auth key refuse with
  `tailscale_not_installed`; DELETE still deletes. `marketplace.uninstalled` deletes the stored
  connection (audited as `runner.tailscale.disconnected`, system actor). On start, an org with a
  stored connection and no installation gets one (actor: `connected_by`, else an owner); idempotent
  (`test/runners-tailscale-marketplace.test.ts`).
- **`/ws/runner` protocol v2** (`hub.ts`): server hello announces protocol 2 + features; runners
  without `protocol` in their hello speak v1. Per-run `seq` with `run.ack` (every 50 messages / 1 s
  / at `run.done`), duplicates ignored; `run.rejected` → failed run with a readable hint;
  `run.approval.request` → the agents module asks the run's requester, `run.approval.decision` goes
  back. Disconnects keep v2 runs for `RUNNER_RESUME_GRACE_MS` (steer / decisions queue meanwhile);
  the reconnect hello's `activeRuns` gets `run.resume {resume|abandon}`; runs the device no longer has
  fail. After a server restart unknown runs are offered to the agents module (`setOrphanHandler`).
- Service `runners` (`RunnersServiceImpl`): `resolveDevice`, `deviceRunner`, `onlineDeviceOf` + v2
  extras `setOrphanHandler`, `protocolOf`, `supportsFeature` (PLQ-455).
- **Repository paths** (PLQ-455, D36, `test/runners-repo-paths.test.ts`): the server announces
  feature `repo_paths`; jobs carry the routed repository (`RunnerJob.repo`) and the device maps it
  through `runner.json` `repos` (the project key stays the primary repository's fallback). The
  agents module refuses to send a non-primary repository's job to a device without `repo_paths`.
- **Egress allowlist** (PLQ-555, PLQ-560, D53, D55, `agents/test/egress.test.ts`): features
  `egress_proxy` and `egress_mcp`; a job of a restricted org or project carries
  `RunnerJob.network` (with `mcpOrigins`, the origin of `mcp.url`, for `egress_mcp`), which the
  device passes as the session's `isolation.network`. The agents module never sends an explicitly
  restricted job to a device without `egress_proxy`; the default restriction is dropped (with a
  transcript line) on a device without `egress_mcp` (HIVE5-CORE §10.1).
- Tests: `test/runners-v2.test.ts` (pairing, v2 protocol), `test/runners-restart.test.ts` (adoption
  after a restart); v1 flow in `agents/test/runners.test.ts`.
- **herdr** (docs/HIVE5-CORE.md §17, migration 803, `test/runners-herdr.test.ts`): per-device opt-in
  `herdr {export, import}` (`PATCH /devices/:id`), pushed as `device.settings` after every hello;
  runners with feature `local_sessions` report herdr's agent panes (`local.sessions`, kept in memory,
  `runner.local_sessions.changed` to the owner) → `GET /local-sessions`; `GET /local-sessions/:id/screen`
  asks the device (`local.read` → `local.read.result`). Owner only.
- **herdr live** (PLQ-470, D38, §17.8, `live.ts`, `test/runners-herdr-live.test.ts`): runners with
  `local_sessions_live` relay a live view and the owner's typing: `POST /local-sessions/:id/live`
  (`local.attach` → `local.attach.result`), `…/live/:attachId/input|resize|keepalive`,
  `DELETE …/live/:attachId`. Bytes reach only the owner (`runner.local_live.*` events); a view ends
  without a keep-alive for 60 s, when the device disconnects or the import is switched off. Control
  sessions are audited (`runner.herdr.control_started|control_ended`, counts only).
- **external workspaces** (PLQ-543, D54, §17.9, migration 811): the switches are stored per tool in
  `runner_devices.integrations` (jsonb `{herdr: {export, import}}`, a missing tool = off) and sent
  as `Device.integrations` (and `Device.herdr`), `PATCH /devices/:id {integrations}` (the older
  `{herdr}` still works; `integrations` wins), `device.settings {integrations, herdr}`. Each tool has
  its own experimental feature (`EXTERNAL_WORKSPACE_FEATURES`). Since PLQ-544 the in-memory
  snapshot is keyed by device **and tool** (`RunnerHub.localSessions(deviceId, source)`; a
  `local.sessions` replaces only its own tool's snapshot, sessions of another tool in it are
  dropped, a disconnect clears every tool) and the routes take `source` (`?source=herdr|orca|rex`, no
  `source` = herdr for older clients); `runner.local_sessions.changed {deviceId, source}`.
- **judge jobs** (PLQ-571, D60 f2, HIVE5-CORE.md §10.7, `agents/test/quick-judge-device.test.ts`):
  feature `judge`; `RunnersService.judge` sends `judge.start` (one tool-less model turn) to an online
  device the payer **owns** (never a shared one; "my device" ones first, the next one on `busy` or a
  disconnect) and waits for `judge.result` (job timeout + 5 s; a disconnect or an aborted caller ends
  the wait). No online own device → `no_device`; only older ones → `outdated`. Used by
  `agents.quickJudge` (router, workflow draft, review judge).
- **provider logins** (PLQ-576, D60, HIVE5-CORE.md §10.9, migration 821,
  `test/runners-provider-logins.test.ts`): feature `provider_status`; the device sends
  `device.providers {providers: [{id, loggedIn, email?, plan?, error?}]}` after the hello and every
  15 minutes; the hub stores it in `runner_devices.provider_logins` (jsonb per provider, merged,
  with `checkedAt`). `RunnersService.providerLogins(userId, provider)` lists the person's own
  devices (every org, not revoked) with what each reported (`loggedIn: null` = never reported);
  `ProvidersService.status` answers "has an account" from it outside the transitional server mode.
- **provider login from Hive5** (PLQ-589, D64 f1 4a, D60, HIVE5-CORE.md §10.10,
  `test/runners-provider-login.test.ts`): feature `provider_login`; `POST /devices/:id/provider-login`
  (owner only, online, feature) → the hub sends `provider.login.start` and waits up to 45 s for
  `provider.login.url` (checked with `isDeviceProviderLoginUrl`: https on claude.ai / claude.com /
  anthropic.com); `POST …/:loginId/complete {code}` (normalized with `normalizeDeviceLoginCode`)
  sends `provider.login.complete` and waits up to 105 s for `provider.login.done`; `DELETE
  …/:loginId` cancels. One login per device in memory (`RunnerHub.#logins`, a new start cancels the
  old one; a disconnect, a replaced connection or 10 min + 15 s end it). Neither the URL nor the code
  is logged, stored or audited. `Device.providerLogin`: true / false (older hive5-core) / null (offline).
- **sandbox** (PLQ-554, D53, HIVE5-CORE.md §10.6, migration 813, `test/runners-sandbox.test.ts`):
  the owner's settings per device in `runner_devices.sandbox` (jsonb `{enabled, paths: [{path,
  access: read|write}]}`, `NULL` = on, no extra paths), `PATCH /devices/:id {sandbox}` (owner only,
  paths checked with `sandboxPathProblem`, audited `runner.device.sandbox`), sent as
  `Device.sandbox` and with every job (`RunnerJob.sandbox {enabled, readPaths, writePaths}`, added
  by `deviceRunner().start`). The runner's hello reports `sandbox {kind, reason}` (in memory,
  `Device.sandboxStatus`, null offline); `run.accepted {sandbox}` goes to the run's sink
  (`isolation`), which stores it in `agent_runs.sandbox`. Capability `device-sandbox`.
- **Orca** (PLQ-544, PLQ-545, D54, §17.9, `test/runners-orca.test.ts`): behind the preview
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
  `test/runners-orca-handoff.test.ts`): "Open in Orca" on a task. `GET /orca/handoffs?taskId=`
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
- **Rex** (PLQ-547, D54, §17.10, `test/runners-rex.test.ts`): an experiment, both directions.
  Behind the preview feature `rex` (off by default) and the server capability `rex`; `PATCH
  /devices/:id {integrations: {rex}}` stores export and import. Runners with `local_sessions_rex`
  report Rex's agents (`?source=rex`, `outdated: true` without the feature); the preview reads the
  block through the device, and `POST /local-sessions/:id/live` with a `rex:` session opens a live
  view (needs `local_sessions_live` too), checked against the `rex` feature and import, audited as
  `runner.rex.control_started` / `control_ended`. Switching one tool's import off ends only that
  tool's views (`LiveViews.closeDevice(deviceId, reason, source)`).
- **herdr is experimental** (PLQ-494, D46, `test/runners-herdr-experimental.test.ts`): everything
  above needs the preview feature `herdr` (off by default) for the device owner. Off: the device gets
  `device.settings` all off (after a hello, and on `user.settings.changed` / `features.changed`, only
  when the effective value changed), `PATCH` with `herdr` and the herdr routes answer
  `herdrIntegrationOff`, `GET /local-sessions` is empty. The stored switches are kept.
