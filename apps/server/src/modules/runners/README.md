# Server module: `runners`

Device registry and the `/ws/runner` endpoint (PLAN §4a, docs/HIVE-CORE.md §10). Migrations 800–849.

- **Devices**: `POST/GET/PATCH/DELETE /api/runners/devices`, shares (`/devices/:id/shares`). Tokens
  `hive_dev_…` (HMAC stored). Online status = live `/ws/runner` connection (`runner.device.changed`).
- **Pairing** (device-code flow, `pairing.ts`, migration 801): `POST /pairings` (no auth, 10/min) →
  user code + poll token; the logged-in user confirms in Ustawienia → Urządzenia
  (`/settings?tab=devices&pair=CODE`, `GET /pairings/:code`, `POST /pairings/approve|deny`); the runner
  polls `POST /pairings/:id/poll` and gets the device token exactly once (AES-GCM sealed until then).
  The desktop app uses the same flow with a confirmation dialog (“Sparuj to urządzenie”) and stores the
  token in the OS keychain.
- **`/ws/runner` protocol v2** (`hub.ts`): server hello announces protocol 2 + features; runners
  without `protocol` in their hello speak v1. Per-run `seq` with `run.ack` (every 50 messages / 1 s
  / at `run.done`), duplicates ignored; `run.rejected` → failed run with a Polish hint;
  `run.approval.request` → the agents module asks the run's requester, `run.approval.decision` goes
  back. Disconnects keep v2 runs for `RUNNER_RESUME_GRACE_MS` (steer / decisions queue meanwhile);
  the reconnect hello's `activeRuns` gets `run.resume {resume|abandon}`; runs the device no longer has
  fail. After a server restart unknown runs are offered to the agents module (`setOrphanHandler`).
- Service `runners` (`RunnersServiceImpl`): `resolveDevice`, `deviceRunner`, `onlineDeviceOf` + v2
  extras `setOrphanHandler`, `protocolOf` (to be added to contracts).
- Tests: `test/runners-v2.test.ts` (pairing, v2 protocol), `test/runners-restart.test.ts` (adoption
  after a restart); v1 flow in `agents/test/runners.test.ts`.
