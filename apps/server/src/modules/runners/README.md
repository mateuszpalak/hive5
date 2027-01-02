# Server module: `runners`

Device registry and the `/ws/runner` endpoint (PLAN §4a, docs/HIVE5-CORE.md §10). Migrations 800–849.

- **Code layout** (PLQ-662): `index.ts` only wires the module. `runtime.ts` builds the hub and the
  shared device helpers, `service.ts` is the `RunnersService`, `workspace-port.ts` the
  `deviceWorkspace` service, and the HTTP routes live in `routes/` by domain (`devices`,
  `claude-sessions`, `provider-login`, `pairing`, `pairing-tokens` with `/install-command`,
  `host-runner`, `socket` for `/ws/runner`). `RunnerHub`
  dispatches runner messages through a handler table keyed by message type.
- **Devices**: `POST/GET/PATCH/DELETE /api/runners/devices`. Tokens `hive_dev_…` (HMAC stored).
  Online status = live `/ws/runner` connection (`runner.device.changed`). `GET /devices` lists the
  caller's own devices (admins: every device of the org).
- **Agents at once from Settings → Devices (PLQ-679, D103):** `PUT /devices/:id/max-runs
  {maxConcurrentRuns: 1…64}` (owner only, admins 403; offline or a runner without feature
  `max_runs_config` 409). `RunnerHub.setMaxRuns` sends `config.max_runs` and waits up to 10 s for
  `config.max_runs.result`; nothing is stored on the server, `runner.json` on the device is the
  source. `Device.maxConcurrentRuns` is the last value the runner reported (hello or answer, kept
  in memory), `maxRunsSettable` whether the online runner has the feature. Audited
  `runner.device.max_runs`.
- **D60 (PLQ-568, PLQ-573): a device runs only its owner's runs (c1).** `resolveDevice`,
  `devicesOf` and `runCandidates` (the inputs of `resolveRunRunner`: online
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
- **A device follows its owner's access** (PLQ-864, `owner-access.ts`, migration 828): `org.member.removed`
  revokes the person's devices in that organization, ends their runs at once and closes the socket (4403); a
  person who is added again pairs again. The socket is refused, and `deviceRunner().start` checks again, when
  the owner is not a member now or is disabled (`users.disabled_at`); online devices are also rechecked every minute.
- **Project environments (PLQ-911, D182, HIVE5-CORE §20)**, migration 830. `GET /environments` (member: the
  commands of every repository of the org and whether the caller allowed them), `PUT / DELETE
  /repos/:repoId/environment` (admin, in the app, audited), `PUT / DELETE
  /repos/:repoId/environment/consent` (one's own; `PUT` carries the fingerprint the person saw, 409 when it
  changed). `deviceRunner().start` adds `job.environment` only for a task run in a repository, outside
  private conversations, when the device owner allowed the current fingerprint and the device has feature
  `environments`; otherwise it records `unavailable` with the reason. `GET /runs/:runId/environment` needs
  `canReadRun`. Other modules use `RunnersService.runEnvironment(runId)`: `state === 'ready'` and
  `url` (the loopback of `deviceId`); a finished run is never ready. Each run also keeps
  the fingerprint it ran and how the commands ended (migration 840: `ready` once it was ready, `failed` when a
  command exited or timed out, whatever order the reports are stored in); `environmentTrial(orgId, repoId)` gives the newest result of the current
  commands (D187).
- **Updates from the app (PLQ-995, D237)**, migration 847. `releases.ts` keeps the newest hive5-core version
  (every 10 minutes, `HIVE_RUNNER_RELEASE_URL`; without it only when desktop updates are configured), `updates.ts`
  builds `Device.update` and starts the automatic ones. `POST /devices/:id/update {cancel?}` (owner only, audited)
  sends `runner.update`, which names no version: the helper on the machine decides (docs/RUNNER-VPS.md). The last
  `device.update` report is kept in memory while the runner restarts.
- **Browser checks (PLQ-912, D189, HIVE5-CORE §21)**, migration 845. `browser` on the environment is part of the
  fingerprint only when it is on, so consents for environments without it stay valid.
  `RunnersService.checkInBrowser(runId, request)` (`browser.ts`) verifies the switch, the owner's current consent,
  the fingerprint the run started with, the state and the device before it asks; `browser-asks.ts` collects the
  screenshots of one request from that device only. Every refusal has a reason.
- **Commands for evidence (PLQ-1003, D239, HIVE5-CORE §23)**, migration 848. `checks` on the environment (up to 5 named
  commands) is part of the fingerprint only when there are any. `RunnersService.runCommandChecks(runId, names, files)`
  (`command-checks.ts`) uses the current environment and the current consent of the device's owner; jobs for agents
  never carry the commands. An answer counts only for a question the server asked and only from the device it asked
  (`device-asks.ts` keeps both kinds of questions).
- **Live preview (PLQ-913, D194, HIVE5-CORE §22)**, `preview/`, kept in memory (a restart closes every preview).
  - `address.ts`: `HIVE_PREVIEW_URL`, refused when it shares a site with `HIVE_BASE_URL` or a CORS origin; every
    opened preview gets a random host name that is never used again.
  - `access.ts`: only the device's owner opens one, for a run they can read, with a current consent. Every 5 seconds
    the consent, the environment, the device and each visitor's session and `canReadRun` are checked again; a check
    that fails for 30 seconds counts as lost access. Usage-only access of admins is not enough (D11).
  - `gateway.ts`: takes the requests of preview hosts before Fastify (`hostGate` of `ModuleContext`). One-time ticket
    in the URL fragment, exchanged for a host-only cookie; own origin only, no service workers, limits on rate, size
    and connections. `headers.ts` holds the allowlist to the application and what is removed from its answers.
  - `tunnels.ts`, `tunnel-agent.ts`: one `/ws/runner/preview` socket per connection, accepted only from the device that
    was asked and only once.
  - Audited as `runner.preview.opened`, `.visited`, `.closed`.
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
  its SHA-256 (`HIVE_HOST_RUNNER_SECRET_HASH`, in `settings.ts`). The runner's claim helper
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
- **Install command** (PLQ-532, `routes/pairing-tokens.ts`, `tailscale/test/tailscale.test.ts`): `POST /install-command {name?,
  ttlMinutes?, useAsMyDevice?, serverUrl? (default: base URL), tailscale?: {tags?, expiryMinutes?}}`
  (admin) mints the same one-time pairing token (audited with `via: install_command`) and, with
  `tailscale`, a Tailscale auth key first through the `tailscale` service (a refused key leaves no
  token behind; without the module `tailscale_not_installed`, with the module off in the org
  `module_off`) → `{command, args, scriptUrl, pairingToken, tailscaleAuthKey}`. `args` is `RunnerInstallArgs`
  (`packages/contracts/src/runner-install.ts`, shared with the desktop app, PLQ-533).
- **Tailscale** lives in the optional module `tailscale` since D98 (`apps/server/src/modules/tailscale`);
  its routes keep the `/api/runners/tailscale` paths and its table keeps the name from migration 807.
- **`/ws/runner` protocol v2** (`hub.ts`): server hello announces protocol 2 + features; a device
  whose hello says less than 2 (or nothing) gets `error protocol_outdated` and close 4426 "update the
  Hive5 app", and no runs (D147). Per-run `seq` with `run.ack` (every 50 messages / 1 s
  / at `run.done`), duplicates ignored; `run.rejected` → failed run with a readable hint;
  `run.approval.request` → the agents module asks the run's requester, `run.approval.decision` goes
  back. Disconnects keep runs for `RUNNER_RESUME_GRACE_MS` (steer / decisions queue meanwhile);
  the reconnect hello's `activeRuns` gets `run.resume {resume|abandon}`; runs the device no longer has
  fail. After a server restart unknown runs are offered to the agents module (the `runOrphans` port, D95).
  A closing hub refuses new device connections (close 1001, the device reconnects later) and new jobs (`shutting_down`, D201).
- Service `runners` (`RunnersService`): `resolveDevice`, `deviceRunner` + v2
  extra `supportsFeature` (PLQ-455).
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
  after a restart); offline device and move to the server in `agents/test/runners.test.ts`.
- **External workspace tools** (herdr, Orca, Rex; D54, D98): the routes, live views, the Orca
  handoff and the device settings push live in the optional module `workspace-tools`
  (`apps/server/src/modules/workspace-tools`). Runners keeps the transport: the hub handles the
  `local.*`, `device.settings` and `orca.handoff` messages, `runner_devices.integrations` stores the
  per-tool switches (`PATCH /devices/:id {integrations | herdr}`, checked through the
  `workspaceGate` port; without the module the switches are refused), and the `deviceWorkspace`
  service (`workspace-port.ts`) gives the module the devices and the hub. After a hello and after a
  switch changes, runners signals the module (`watch`), which sends the effective settings;
  without the module a device gets every tool off after its hello.
- **judge jobs** (PLQ-571, D60 f2, HIVE5-CORE.md §10.7, `agents/test/quick-judge-device.test.ts`):
  feature `judge`; `RunnersService.judge` sends `judge.start` (one tool-less model turn) to an online
  device the payer **owns** and marked "my device" (never a shared one or one paired without that mark, PLQ-875; the next one on `busy` or a
  disconnect) and waits for `judge.result` (job timeout + 5 s; a disconnect or an aborted caller ends
  the wait). No online own device → `no_device`; only older ones → `outdated`. Used by
  `agents.quickJudge` (router, workflow draft, review judge).
- **plan limits** (D129, HIVE5-CORE.md §10.9): feature `provider_limits`; the device sends
  `device.limits {provider, limits}` after the hello and every 5 minutes; the hub hands it to the runtime,
  which emits `runner.device.limits` for the device owner (revoked devices ignored); `agents` stores it.
- **machine load** (PLQ-789, D135, HIVE5-CORE.md §10.9, `test/runners-load.test.ts`): feature
  `host_metrics`; the device sends `device.metrics {metrics}` every 15 s; the runtime keeps the latest
  sample per online device in memory (dropped on disconnect, no table). `GET /devices/load` (member)
  lists the online devices from `listVisible` (own, all for an admin) with the sample or `metrics: null`.
- **provider logins** (PLQ-576, D60, HIVE5-CORE.md §10.9, migration 821,
  `test/runners-provider-logins.test.ts`): feature `provider_status`; the device sends
  `device.providers {providers: [{id, loggedIn, email?, plan?, error?}]}` after the hello and every
  15 minutes; the hub stores it in `runner_devices.provider_logins` (jsonb per provider, merged,
  with `checkedAt`). `RunnersService.providerLogins(userId, provider)` lists the person's own
  devices (every org, not revoked) with what each reported (`loggedIn: null` = never reported);
  `ProvidersService.status` answers "has an account" from it.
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
