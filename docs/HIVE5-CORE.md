# Hive5 Core: design (PLAN §4a, §4b)

`hive5-core` is Hive5's own runtime for agents and terminals: a small Rust daemon that owns
long-lived **sessions** (Claude Code CLI processes and PTYs), keeps their transcripts on disk,
computes an attention **status** for each (working / blocked / done / idle / error), and serves
clients over **JSON-RPC 2.0 on a per-user unix socket**. The same binary is

- the **desktop sidecar** (local runner of the Tauri app, user's own Claude login and limits),
- the **headless device runner** (`hive5-core runner` on any machine).

The third role it had, the agent runtime inside the `hive-server` container, is removed (D60, D146):
agents run only on runners their payer owns (§9.9, §11).

Its building blocks: persistent terminals, an NDJSON JSON-RPC socket, an OpenRPC schema,
seq-numbered events, a status model. The only code that follows herdr-core (Apache-2.0) is the
client for its framed wire format in `herdr_live.rs` (attributed in `NOTICE`). hive5-core does not
depend on herdr; the **optional, opt-in herdr integration** (§17) shows Hive5 sessions in the
user's herdr and herdr's agent sessions in Hive5.

This document is normative. The TypeScript mirror of the protocol is
`packages/hive5-core-client/src/protocol.ts`; the machine-readable schema is
`crates/hive5-core/schema/hive5-core.openrpc.json` (written by the core workstream, served by
`rpc.discover` and `hive5-core schema`). All three change together. The frames the daemon sends are
also described by `crates/hive5-core/schema/hive5-core.schema.json` (JSON Schema 2020-12, generated
with `schemars` from the typed frames in `src/protocol.rs`; §3.1); regenerate it, never edit it.

Contents: §1 components · §2 binary, paths, socket · §3 wire protocol · §4 sessions, status,
events · §5 methods · §6 agent sessions · §7 terminal sessions · §8 persistence & recovery ·
§9 isolation · §10 runner mode (`/ws/runner` v2) · §11 server integration · §12 desktop sidecar ·
§13 security summary · §14 testing · §15 workstreams & file ownership · §16 limits / later ·
§17 herdr integration · §18 Claude Code CLI conversations (import).

---

## 1. Components

```
                     ┌──────────────────────── server (docker compose "hive") ───────────────────────┐
 browser / desktop ──┤ hive-server (Node): coordinates, runs no agents (D146)                       │
   (web UI)          │  runners module ── /ws/runner ◀─┐                                              │
                     │  /mcp/run  ◀── remote MCP (run token, from the device)                         │
                     └─────────────────────────────────┼──────────────────────────────────────────────┘
                                                       │ wss (device token, protocol v2)
                     ┌──── user's laptop ──────────────┴──────────────────────────────────────────────┐
                     │ Hive5.app (Tauri) ── spawns ──▶ hive5-core daemon --runner  ── claude ×N          │
                     │   web UI ⇄ Tauri commands ⇄ unix socket   (local repos, local Claude login)     │
                     └─────────────────────────────────────────────────────────────────────────────────┘
```

| piece | where | owner |
|---|---|---|
| daemon, CLI, runner client, MCP permission server | `crates/hive5-core` (Rust) | core workstream |
| OpenRPC schema | `crates/hive5-core/schema/hive5-core.openrpc.json` | core workstream |
| frame JSON Schema + sample frames | `crates/hive5-core/schema/hive5-core.{schema,samples}.json` (generated) | core workstream |
| TS client + `FakeCore` | `packages/hive5-core-client` | groundwork (done) |
| runner protocol v2, pairing, attachments, run tokens (types) | `packages/contracts/src/runner-*.ts`, `devices.ts` | groundwork (done) |
| `/ws/runner` v2 hub, pairing API, `/mcp/run` | `apps/server/src/modules/{agents,runners}` | server-runtime workstream |
| sidecar packaging, Tauri proxy commands, device UI | `apps/desktop`, `apps/web/src/platform`, runners web module | desktop workstream |

---

## 2. Binary, CLI, crate layout, paths, socket

### 2.1 Crate

- `crates/hive5-core` is a **standalone Cargo workspace** (its own `Cargo.toml` with
  `[workspace]`, own `Cargo.lock`, `target/` git-ignored). It is *not* joined with
  `apps/desktop/src-tauri`: the desktop keeps its own lockfile and builds exactly as before; the
  daemon's dependency tree stays small and can be built statically (`x86_64-unknown-linux-musl`
  for the server image). Edition 2021, `rust-version` ≥ 1.80 (same as the desktop).
- Suggested crates (core workstream decides): `tokio` (rt-multi-thread, net, process, signal,
  fs, io-util, sync, time), `serde`/`serde_json`, `clap` (derive), `tracing` +
  `tracing-subscriber`, `portable-pty` (PTY incl. ConPTY), `vt100` (screen model), `uuid`,
  `time`/`chrono`, `tokio-tungstenite` + `rustls` (runner WS), `reqwest` (rustls, attachments /
  pairing), `nix` (unix: setuid, umask, prctl, flock, peer credentials), `base64`, `sha2`.
  No OpenSSL (static builds, Windows/macOS CI).
- Modules (suggested): `rpc` (NDJSON framing, dispatcher, connections), `session` (registry,
  status machine), `agent` (claude process, stream-json mapper, permission policy), `terminal`
  (pty + vt), `journal` (seq, segments, replay), `store` (state dir, atomic json), `isolation`,
  `runner` (ws client, outbox), `mcp_permission` (stdio MCP server), `paths`, `config`.

### 2.2 CLI

```
hive5-core daemon  [--state-dir D] [--socket S] [--config F] [--foreground] [--runner]
                  [--allow-uid UID]... [--workspace-root DIR]...
hive5-core connect [--socket S]                 # stdio ⇄ socket NDJSON bridge (tools, tests)
hive5-core runner  --server URL (--device-token T | --token-file F) [--name N] [--state-dir D]
                  [--project ID=/path]… [--repo ID=/path]… [--no-start] [--insecure]
hive5-core pair    --server URL [--insecure] [--name N] [--token-file F|-] [--project ID=/path]… [--repo ID=/path]…
                                                # headless pairing (§10.2): device code, or a one-time token
hive5-core mcp-permission --socket PATH         # stdio MCP server for --permission-prompt-tool (§6.4)
hive5-core sandbox-exec --seccomp P -- bwrap …  # internal: bwrap with the seccomp filter (§9.8)
hive5-core egress-bridge --socket S --listen A -- PROG …   # internal: in-sandbox proxy bridge (§9.8)
hive5-core status | ls | read <id> | attach <id> [--control] | kill <id> | approve <id> <req> allow|deny
hive5-core herdr status | ls | read <id> | set [--export on|off] [--import on|off]   # §17
hive5-core env set <repoId> <NAME> | list <repoId> | unset <repoId> <NAME>   # values of a project environment, §20
hive5-core schema [--json-schema]               # prints the OpenRPC document (or the frame JSON Schema)
hive5-core --version                            # "hive5-core 0.2.1 (protocol 1)"
```

- `daemon` without `--foreground` daemonizes (unix: double fork + `setsid`, stdio to
  `<state>/logs/daemon.log`; Windows: detached process). It is **single-instance per state dir**
  (`<state>/daemon.lock`, `flock`/`LockFileEx`); a second `daemon` exits 0 printing the running
  instance's socket when its version is ≥ its own, otherwise asks the old one to `server.stop`
  (drain) and takes over (upgrade path for the desktop sidecar).
- `runner` = `daemon --foreground --runner` with the given server/token persisted into the
  runner config first (convenience for headless machines and systemd/launchd units).
- `--runner` enables the runner client inside the daemon using `<state>/runner.json` (§10).
- Exit codes: 0 ok, 1 runtime error, 2 usage, 3 already running (with `connect`/CLI: daemon not
  reachable), 4 unauthorized (runner token rejected).

### 2.3 Paths

| | state dir (default) | socket (default) |
|---|---|---|
| Linux | `$XDG_STATE_HOME/hive5-core` (`~/.local/state/hive5-core`) | `$XDG_RUNTIME_DIR/hive5-core/hive5-core.sock`, else `<state>/run/hive5-core.sock` |
| macOS | `~/Library/Application Support/hive5-core` | `<state>/run/hive5-core.sock` |
| Windows | `%LOCALAPPDATA%\hive5-core` | named pipe `\\.\pipe\hive5-core-<username>` |

Overrides: `HIVE5_CORE_STATE_DIR`, `HIVE5_CORE_SOCKET`, `--state-dir`, `--socket`. When the state
dir is overridden on Linux, the socket defaults to `<state>/run/hive5-core.sock` (so a container
and a client sharing the volume agree). The TS function `defaultSocketPath()` implements the same
rules. macOS socket paths must stay < 104 bytes; the daemon refuses longer paths with a clear
error instead of truncating.

### 2.4 Socket permissions

- The socket's directory is created `0700`, the socket `0600`, owned by the daemon user.
- Every accepted connection is checked with peer credentials (`SO_PEERCRED` on Linux,
  `getpeereid` on macOS): allowed are the daemon's uid, root, and uids from `--allow-uid` /
  `config.allowUids` (server container: the `node` uid 1000 of `hive-server`; then the socket is
  `0660` with group = that uid's gid). Others are closed immediately (logged, no response).
- Windows: the endpoint is a named pipe (`\\.\pipe\hive5-core-<username>` by default; any other
  `--socket` path is mapped to `\\.\pipe\hive5-core-<sha256(path)[..16]>`), created with the SDDL
  `D:P(A;;GA;;;OW)(A;;GA;;;SY)` (protected DACL: owner rights + SYSTEM only),
  `PIPE_REJECT_REMOTE_CLIENTS` and `FILE_FLAG_FIRST_PIPE_INSTANCE` (a second daemon, or another
  user squatting the name, cannot take it over). `crates/hive5-core/src/transport.rs`.
- The daemon only changes the permissions of the socket's directory when it created it, when it
  lies inside the state dir, or when it is a dedicated `hive5-core*` directory (`--socket
  /tmp/x.sock` never chmods `/tmp`).
- There is **no TCP listener**. Remote access is only the runner's outbound WebSocket (§10).
- Per agent session the daemon also creates a **permission socket** in the session's exchange dir
  (§9.3; `<state>/srun/<id>/permission.sock`, Windows: a per-session pipe). It is
  owned by the daemon (run-as: group = the session uid's group, `0660`), accepts exactly one method,
  `permission.request`, and can only *ask*: approving is impossible from inside a session. When the
  path would not fit `sun_path`, a short name in a fallback dir is used. A fallback dir (e.g.
  `/tmp/hive5-core-<uid>`) is only accepted when it is a real directory owned by the daemon's euid
  with mode `0700` (another local user cannot pre-create it and plant a listener).

### 2.5 Linux: systemd user service

`packaging/linux/hive5-core.service` (install steps: `packaging/linux/README.md`) runs
`hive5-core daemon --foreground --runner` as the user (`~/.config/systemd/user`, `systemctl --user
enable --now hive5-core`, `loginctl enable-linger` on headless machines). Stop drains
(`ExecStop`: `server stop --drain --timeout 60`, then waits for the daemon to exit;
`TimeoutStopSec=90`, `KillMode=mixed`); `Restart=on-failure` after 5 s, but not for exit codes 2,
3 and 4 (§2.2: usage, already running, runner token rejected). The runner only connects when
`runner.json` is enabled (`hive5-core pair`).

---

## 3. Wire protocol

- **NDJSON**: one JSON-RPC 2.0 message per line, UTF-8, `\n`-terminated (a trailing `\r` is
  tolerated). Max line **8 MiB** in both directions; a longer line → error
  `-32600 {reason: line_too_long}` (id `null`) and the connection is closed.
- **No batches** (an array → `-32600 {reason: batch_unsupported}`).
- Requests are processed **concurrently per connection** except that responses and notifications
  for one connection are written in a single ordered stream. A response to `events.subscribe` is
  written **before** its replayed events (clients may still buffer unknown subscription ids;
  `Hive5CoreClient` does).
- **Handshake**: the first request must be `server.hello {client:{name,version}, protocol: 1,
  contractRevision?}`. The result carries `contractRevision` and `capabilities` (§3.1).
  Anything else first → `-32003 {reason: hello_required}`. Unsupported protocol →
  `-32003 {reason: protocol_mismatch}` with `data.supported: [1]`.
- **Notifications** (daemon → client, no `id`): `event`, `events.overflow`, `terminal.output`,
  `session.detached`, `repo.clone.progress`, `repo.clone.done` (shapes in `protocol.ts`
  `CoreNotificationMap`; the last two go only to the connection that started the clone, §19). Clients never send
  notifications (they are ignored).
- **Errors**: standard JSON-RPC codes plus the application range; `error.data.reason` is a stable
  machine string, `error.message` is human readable (it can reach the UI). Reasons are a
  closed list (Rust `ErrorReason` in `src/error.rs`, OpenRPC `components.schemas.ErrorReason`, TS
  `CORE_ERROR_REASONS` in `packages/hive5-core-client/src/error-reasons.ts`, kept equal by tests); a
  reason is added, never renamed, and a client treats one it does not know as `unknown`.

| code | name | typical `reason` |
|---|---|---|
| -32700 | parse error | `parse_error` |
| -32600 | invalid request | `invalid_request`, `line_too_long`, `batch_unsupported` |
| -32601 | method not found | `method_not_found` |
| -32602 | invalid params | `invalid_params`, `invalid_env`, `invalid_cwd`, `invalid_kind`, `invalid_config_dir`, `config_dir_forbidden`, `invalid_provider` |
| -32603 | internal | `internal` |
| -32001 | not found | `session_not_found`, `approval_not_found`, `subscription_not_found`, `attachment_not_found` |
| -32002 | invalid state | `session_exited`, `already_decided`, `not_controller`, `not_terminal`, `shutting_down`, `runner_not_configured`, `herdr_unavailable`, `claude_unavailable` |
| -32003 | unauthorized | `hello_required`, `protocol_mismatch` |
| -32004 | limit | `max_sessions`, `queue_full`, `uid_range_exhausted`, `rate_limited` |
| -32005 | spawn failed | `claude_not_found`, `codex_not_found`, `isolation_unavailable`, `isolation_required`, `spawn_error` |
| -32006 | replay gap | `replay_gap` (+ `data.oldestSeq`) |
| -32007 | unsupported | `unsupported_platform` |
| -32008 | timeout | `timeout` |
| -32009 | forbidden path | `cwd_forbidden` |

A connection may have at most 256 requests in flight; one more is answered at once with `-32004 queue_full`
(the connection keeps being read). `terminal.input`, `session.send`, `session.interrupt` and `session.kill`
do not count towards this limit, so input is never refused here and a stuck session can always be
interrupted or killed. A client that does not read its responses and lets more than 32 MiB of them queue
up is disconnected.

- **Backpressure**: each connection has an outbound buffer cap (16 MiB). When a subscription
  would exceed it the daemon drops that subscription and sends
  `events.overflow {subscriptionId, lastSeq}`; the client resubscribes with `fromSeq = lastSeq`
  (the client library does this automatically). `terminal.output` for slow attachments is
  coalesced; if still too slow the attachment is detached (`session.detached {reason}`) and the
  client re-attaches (getting a fresh screen snapshot).


### 3.1 Contract revision, capabilities and frame validation (PLQ-424)

- `protocol` (1) is the framing / handshake generation: a mismatch means no conversation at all.
- `contractRevision` (`CONTRACT_REVISION` in `src/protocol.rs`, now 1) is the method / frame
  contract. It is bumped only for an **incompatible** change (a field removed or changing meaning, a
  method gone); additive changes keep it and add a capability. Daemons built before PLQ-424 send
  neither field and count as revision 0 with unknown capabilities.
- `capabilities` are stable ids of what the daemon build understands (`json-schema`,
  `session-update`, `agent-guards`, `setting-sources`, `plugin-dirs`, `herdr`, `herdr-live`,
  `claude-sessions`, `egress-proxy`, `cgroup-limits`, `sandbox-network`, `seatbelt`, `egress-mcp`,
  `review-git`, `judge`, `provider-login`, `resume-window`, `private-retention`,
  `runner-allowed-tools`, `repo-clone`, `runner-max-runs`, `environments`, `browser`, `preview`,
  `command-checks`); never renamed.
  `features` stays what is usable on this machine (bwrap, seatbelt, seccomp, cgroup, run_as …).
- The TS client (`@hive/hive5-core-client`) sends its revision in the hello and checks the answer
  with `coreCompatibility` (`packages/contracts/src/core-contract.ts`): a daemon older than
  `CORE_MIN_CONTRACT_REVISION` (now 0: every daemon speaking protocol 1 is accepted) or another
  protocol → `CoreIncompatibleError` with the UI sentence "Hive5 Core needs an update…";
  a newer revision → "The Hive5 app needs an update…". `client.incompatibility` and the
  `incompatible` event expose the state; reconnects keep trying.
- The client validates **every** incoming line with zod (`src/schema.ts`): a line that is not JSON,
  a bad envelope or a notification with a malformed body is logged and dropped (`frameError`
  event, `CoreFrameError {kind, method, issues}`: field paths only, never contents); a malformed
  result rejects its call with `CLIENT_ERROR.invalidResponse` (-32092). Unknown notification
  methods, event types and agent event types are ignored (forward compatible); unknown object
  fields pass through.
- `src/schema.test.ts` checks the zod schemas against `hive5-core.schema.json` (same methods,
  notifications, event types, field names and optionality, the `ErrorReason` list) and validates
  every frame of `hive5-core.samples.json` (built from the Rust types) with both ajv and zod.
  `tests/protocol.rs` (`real_frames_conform_to_the_schema_types`) proves that a real daemon's
  frames deserialize into the typed Rust frames and serialize back unchanged. After changing a
  frame: `HIVE5_CORE_UPDATE_SCHEMA=1 cargo test --manifest-path crates/hive5-core/Cargo.toml`.

---

## 4. Sessions, status, events

### 4.1 Session

The full shape is `CoreSession` in `protocol.ts`: `id` (`s_<uuid>`), `kind` (`agent` |
`terminal`), `name`, `labels` (string map; Hive5 uses `hive.runId`, `hive.agentId`, `hive.orgId`,
`hive.userId`, `hive.source`; `CORE_LABELS` in contracts), `status`, `statusReason`, `lifecycle`,
`cwd`, `pid`, timestamps, `lastSeq`, `isolation` (what was applied), `pendingApprovals`, and
`agent` / `terminal` details.

### 4.2 Status (attention): `CoreSessionStatus`

| status | agent | terminal |
|---|---|---|
| `working` | a turn is running (from `agent.turn.started` to `agent.turn.finished`) | output in the last 2 s |
| `blocked` | ≥ 1 pending approval (overrides working) | - (reserved: prompt detection later) |
| `done` | last turn `succeeded`, not acknowledged | process exited with code 0 |
| `idle` | nothing pending: new session without prompt, `session.ack`, turn interrupted by the user | alive, quiet |
| `error` | last turn `failed` / `interrupted` (daemon restart without recovery) / process crashed | exited ≠ 0 or by signal |

`session.ack` turns `done`/`error` into `idle` (herdr's "seen"). Every change emits
`session.status {status, previous, reason, lifecycle}`.

### 4.3 Lifecycle: `CoreSessionLifecycle`

`starting → running → (suspended ⇄ running) → exited`. `suspended` exists only for agents: the
CLI process was stopped while idle (`idleTimeoutSec`, default 600) or was lost with a daemon
restart; the next `session.send` respawns `claude --resume <claudeSessionId>` transparently.
When the CLI cannot resume the session (it exits before answering with "No conversation found
with session ID": another device or account, an expired or deleted session), the turn goes on in
a new session, once per turn (PLQ-622): the session id is forgotten, the CLI starts without
`--resume`, gets the same input and the run sees a `thinking` notice; the new id arrives as
`agent.claude_session` and in `agent.turn.finished`, like Codex's failed `thread/resume`.
The CLI starts with the session, so it can exit this way before the first turn: that turn then
starts the new session right away, with the same notice and no second `--resume` (PLQ-936).
Lifecycle changes are also reported through `session.status` (with unchanged `status`).
`session.kill` → `exited` (status becomes `idle` with reason `killed` if it was working/blocked).

### 4.4 Events and `seq`

- Every persisted event has a **global** `seq` (u64, strictly increasing per state dir, never
  reused; the counter survives restarts), `ts`, optional `sessionId`, `type`, `data`
  (`CoreEvent` / `CoreEventMap` in `protocol.ts`).
- Types: `session.created|updated|status|exited|removed`, `agent.event` (normalized Claude
  stream item = `AgentRunEvent` minus `status`/`done`, with `turn`), `agent.turn.started`,
  `agent.turn.finished {status: succeeded|failed|cancelled|interrupted, result, error, usage,
  claudeSessionId}`, `agent.claude_session`, `approval.requested {approval}`,
  `approval.resolved {requestId, decision: allow|deny|cancelled, message, decidedBy}`,
  `terminal.title`, `terminal.control`, `run.environment {environment}` (§20), `server.stopping`.
- **Not** in the journal: raw terminal bytes (`terminal.output` goes only to attachments; the
  screen is snapshotted instead, §7) and the raw Claude stdout (kept per session in
  `claude.ndjson` for debugging).
- `events.subscribe {fromSeq?, sessionIds?, labels?, types?}` replays journal events with
  `seq > fromSeq` matching the filter, then streams live ones. If `fromSeq` is older than the
  journal keeps → `-32006 replay_gap {oldestSeq}`; the client resyncs with `session.list` and
  subscribes without `fromSeq`. Clients persist the last seen seq and
  dedupe by seq (at-least-once delivery around reconnects).
- A replay older than the in-memory cache goes live first (PLQ-756): under the bus lock at head
  `H` the subscription is registered in a replaying state that buffers matching live events, the
  lock is released, the segments up to `H` are read from disk (on the blocking pool), the answer
  and the replay are sent to the connection, still without the lock while the subscription keeps
  buffering, and only then, under the lock, the buffered events (all after `H`) are sent and the
  subscription switches to live. No event is lost or repeated, and the lock is held only for the
  buffered events, never for the disk read or the replay itself. An `events.unsubscribe` (or a closed
  connection) during the replay cancels it: sending stops at the next event (at most one event
  already in flight may still follow the unsubscribe answer) and no `events.overflow` is sent for
  a subscription that is gone. A connection's buffer is capped like its outbound queue;
  past the cap the subscription ends with `events.overflow {lastSeq}` after the replay. The disk
  replay itself is collected only up to the same cap (serialized event bytes, PLQ-758): the read
  stops there, the answer reports what was collected in `replayed`, those events are sent and the
  subscription ends with `events.overflow {lastSeq}` (the last event delivered), so the client
  resumes from there. The
  response (`headSeq` = `H`, `replayed`) still comes before any event. An internal subscriber (the
  runner) gets the replay one segment at a time instead of after the whole range is collected
  (memory still grows with an unread backlog).
- Journal retention: last 200 000 events or 14 days (config), in segments (§8).

---

## 5. Methods

Params/results exactly as `CoreMethods` in `protocol.ts`. Summary and semantics:

| method | what |
|---|---|
| `server.hello` | handshake (§3, §3.1); returns `{protocol, version, daemonId, startedAt, features, connectionId, contractRevision, capabilities}`. `features` ⊆ `agent, terminal, approvals, runner, run_as, bwrap, seatbelt, seccomp, cgroup, replay, herdr, codex` |
| `server.status` | `CoreDaemonInfo` (contracts): version, pid, socket, state dir, session counts, runner info, isolation availability |
| `server.stop {drain?, timeoutSec?}` | stop; `drain` waits for running agent turns (default 60 s), then suspends agents and ends terminals; emits `server.stopping` |
| `rpc.discover` | the OpenRPC document |
| `session.start` | create a session (`kind: agent` + `agent: AgentSessionSpec`, or `kind: terminal` + `terminal`), with `cwd` (absolute, inside workspace roots), `labels`, `env` additions, `isolation`, `idempotencyKey` (same key → existing session, `created:false`). Agent with `prompt` starts turn 1 immediately |
| `session.list {kind?, labels?, status?, includeExited?}` | sessions (exited ones only with `includeExited`) |
| `session.get {sessionId}` | one session |
| `session.send {sessionId, text, mode?, attachments?, enter?}` | agent: new turn when idle; while a turn runs: `steer` (default) delivers now, `queue` holds until the turn ends, `interrupt` interrupts then sends. Returns `{turn, queued}`. Terminal: types the text (`enter` appends `\r`) |
| `session.interrupt {sessionId, reason?}` | agent: interrupt the running turn (`cancelled`); terminal: `^C` to the foreground process group |
| `session.kill {sessionId, signal?, remove?}` | end the process (TERM, then KILL after 5 s); pending approvals → `cancelled`; `remove` deletes the state dir and emits `session.removed` |
| `session.read {sessionId, format?, fromSeq?, limit?, scrollbackLines?}` | `events` (journal page, `limit` ≤ 5000), `transcript` (readable text of user/assistant/tool items), `screen` (terminal). Runs on the blocking pool; `events.ndjson` is streamed from the trusted handle, lines up to `fromSeq` are skipped from their `{"seq":N` prefix without a full parse, and reading stops after the page (PLQ-755) |
| `session.attach {sessionId, mode?, force?}` | live attachment: returns `attachmentId`, session and (terminal) a screen snapshot; then `terminal.output` notifications. `control` = may type; one controller per terminal, `force` takes over (previous gets `session.detached {reason: taken_over}`); `observe` = read-only |
| `session.detach {attachmentId}` | end an attachment |
| `session.approve {sessionId, requestId, decision, message?, updatedInput?, decidedBy?}` | answer an `approval.requested` (§6.4). Twice → `already_decided` |
| `session.ack {sessionId}` | done/error → idle |
| `session.update {sessionId, name?, labels?}` | rename / set or remove (`null`) labels; emits `session.updated` |
| `terminal.input {sessionId, data? \| dataBase64?, keys?}` | raw input (controller only, or anyone when nobody controls); `keys` like `Enter`, `C-c`, `Up`, `Tab`, `Esc`, `C-d`, `Backspace`; input waits until the terminal takes it and is never dropped; when 1024 inputs or more than 8 MiB of input are pending (one larger input alone is accepted) the terminal is marked overrun and that input and every later one answer `-32004 queue_full` until a client takes control with `session.attach {mode: "control"}` (an observer attaching does not clear it), so nothing typed after a refused input is delivered |
| `terminal.resize {sessionId, cols, rows}` | resize the PTY (controller) |
| `events.subscribe` / `events.unsubscribe` | §4.4 |
| `runner.status` / `runner.configure` / `runner.disable` | runner mode config (§10.1) |
| `providers.report` → `{requested}` | send `device.providers` (§10.9) now instead of at the next 15-minute tick (PLQ-587); `requested: false` when no runner connection is running |
| `providers.limits` → `{requested}` | read the Claude plan limits and send `device.limits` (§10.9) now instead of at the next 5-minute tick (D129); `requested: false` when no runner connection is running |
| `herdr.status` / `herdr.sessions` / `herdr.read {sessionId, lines?}` / `herdr.configure {export?, import?}` | herdr integration (§17) |
| `herdr.attach {sessionId, mode?, cols?, rows?, keepSize?}` / `herdr.input {attachmentId, data? \| dataBase64? \| keys?}` / `herdr.resize {attachmentId, cols, rows}` / `herdr.detach {attachmentId}` | live view of / typing into an imported herdr session (§17.8, capability `herdr-live`); output as `terminal.output`, the end as `session.detached` (`lost` = herdr went away) |
| `claude.sessions {limit?}` / `claude.read {sessionId}` | Claude Code CLI conversations on this device, read-only (§18) |
| `judge.run {provider?, model?, system, prompt, timeoutMs?}` | one short, tool-less model turn on this device's own Claude login, no session (§10.7, capability `judge`); returns `{text, model, truncated, durationMs}` |
| `review.git {cwd, op, …}` | a git operation of a result review in a repository inside the workspace roots (§10.8, capability `review-git`) |
| `repo.clone {repoId, url, branch?, dir}` → `{cloneId, dir}` / `repo.clone.cancel {cloneId}` → `{cancelled}` | clone a project repository onto this device with the person's own git credentials; progress as `repo.clone.progress`, the end as one `repo.clone.done` (§19, capability `repo-clone`, D101) |

Method calls are cheap and idempotent where possible (`ack`, `detach`, `kill` of an exited
session return the current state).

---

## 6. Agent sessions (Claude Code CLI)

### 6.1 Spawn

One long-lived `claude` process per session (stream-json input keeps it alive between turns):

```
claude -p --verbose
       --output-format stream-json --input-format stream-json --include-partial-messages
       [--model <model>]
       [--append-system-prompt <text> | --system-prompt <text>]      # systemPromptMode, default append
       [--resume <claudeSessionId>]                                  # spec.resume or after suspend
       [--max-turns <n>]
       --setting-sources <spec.settingSources joined by ",", default "user">
       [--plugin-dir <dir>]…                                         # spec.pluginDirs (inside workspace roots)
       --mcp-config <state>/sessions/<id>/mcp.json --strict-mcp-config
       --permission-prompt-tool mcp__hive5_core__approve
       --allowedTools <read-only built-ins + spec.allowedTools>      # without a sandbox: file tools only inside the cwd
       --disallowedTools <interactive built-ins + (read_only: write built-ins) + (not full: credential reads) + spec.disallowedTools>
```

- The executable is `config.claudePath` or `claude` on the session's PATH; missing →
  `-32005 claude_not_found` (message: "Claude Code CLI (claude) not found: install it").
- Host-run CLIs found on PATH (`claude` and `codex` for sessions, logins, status checks and the
  judge; `rex` and `orca` unless their path is configured) are run only when every hop of the
  path, links followed one at a time (`~/.local/bin/claude` → `~/.local/share/claude/versions/<v>`),
  stays outside the folders agent sessions can write: `~/.claude`, `~/.claude.json`,
  `~/.config/claude`, `~/.codex`, `/tmp`, `/var/tmp`, `TMPDIR`, the workspace roots (a daemon
  without `workspaceRoots` treats the whole `HOME` as one), `runAs.configRoots`, every session's
  explicit `claudeConfigDir` / `codexHome` and the state dir. The user's program folders
  `~/.local/bin`, `~/.local/share` and `~/bin` are exempt from a workspace root around them,
  because every sandbox keeps them read-only (D125, below), so the native installer's
  `~/.local/bin/claude` → `~/.local/share/claude/versions/<v>` is accepted with the default
  configuration; a link out of them is still followed and checked.
- **Program folders stay read-only (D125).** When `~/.local/bin`, `~/.local/share` or `~/bin`
  lies inside a writable bind (for example a cwd of `HOME`), bubblewrap binds the folders between
  the writable bind and the program folder onto themselves (a mount point cannot be renamed away)
  and then mounts the program folder read-only, after the cwd and writable binds; Seatbelt adds
  `(deny file-write* …)` for the program folders (subpath) and the folders in between (literal)
  after its allow rules, and the later rule wins. A cwd or writable path that is or lies inside
  a program folder is refused at session start, on load and before every respawn, so the
  protection cannot be undone. Under bubblewrap a missing program folder inside a writable bind
  is created (`0755`, walked without following links) and then mounted read-only; when the program
  folder or any folder between the writable bind and it (for example `~/.local`) is not a real
  folder (a link or a file), or the folder cannot be created, the bubblewrap session is refused
  instead of leaving the folder unprotected (PLQ-762; start it in a project folder or make it a
  real folder). Seatbelt denies the folders in between and the program folder under their own
  spelling inside the writable folder (literal and subpath, so `~/.local` cannot be removed or
  replaced and `~/.local/bin` cannot be created again) as well as under their resolved targets
  (a missing folder under a linked `HOME` too); every folder in between is denied for each writable
  folder that contains it, and a missing program folder is created before a Seatbelt session as
  well, so its on-disk spelling matches the rules on a case-insensitive volume (the session is
  refused when that fails). Codex running in its own macOS sandbox (`codexOwnSandbox`) is refused when its
  cwd or a writable path holds a program folder, and the runner skips a program folder in the
  device's write paths with the usual notice. Sessions without a sandbox are not covered: such an
  agent already has the user's full rights. By design a session whose cwd is `HOME` can no longer
  write tool data under `~/.local/share` (uv, pipx, pnpm, mise installs). Version-manager shims
  (`mise`, `asdf`, `rtx`, any path with a `shims` folder) are not trusted for host runs unless
  configured explicitly, because their configuration lives in session-writable folders. Every entry on the way belongs to the
  daemon's user or root, and no folder on the way is world writable unless it is sticky (and the
  next entry belongs to the user or root); group bits are not checked (an agent without run-as
  already has the user's uid, a run-as agent has no supplementary groups). Relative PATH entries
  are skipped, a refused copy is skipped for the next one on PATH, and the path that passed (the
  link, not its target) is what runs, so launchers that dispatch on `argv[0]` keep working
  (PLQ-761). The refusal names the setting to use instead: an explicitly configured path
  (`claudePath`, `codexPath`, `rexPath`, `orcaPath`, `HIVE5_CORE_CLAUDE_PATH`) is the operator's
  choice and is used as given; that is also the only way to use the old `~/.claude/local` install.
- The judge runs the host `claude` with `--setting-sources project` in its own empty folder and
  `--settings '{"disableAllHooks":true}'`, so `~/.claude/settings.json`, which a session without a
  sandbox can write (hooks,
  `apiKeyHelper`, `statusLine`) is never loaded on the host. `claude auth status` and
  `claude auth login` take no settings flags; `auth status` was checked to report an
  `apiKeyHelper` without running it (claude 2.1.346).
- Long system prompts (> 64 KiB) are passed through a file (`--append-system-prompt-file` /
  `--system-prompt-file`, mode 0600 in the session dir).
- Settings sources: a repository's `.claude/settings*.json` (hooks, permission rules, env) is only
  loaded when the client asks for `project`/`local`. Default `["user"]` (devices: the user's own
  `~/.claude/settings.json`); `pluginDirs` loads local plugins from
  the workspace roots. The Hive5 skills of an agent do not use it (§10.3 "Skills").
- `CLAUDE_CONFIG_DIR = spec.claudeConfigDir` when given (server: per Hive5 user), otherwise
  inherited from the allowlisted environment (desktop: the user's own login).
- `mcp.json` (0600, owned by the session uid):
  ```json
  { "mcpServers": {
      "hive":      { "type": "http", "url": "https://…/mcp/run", "headers": { "Authorization": "Bearer hive_run_…" } },
      "hive5_core": { "type": "stdio", "command": "<abs path of this hive5-core binary>",
                     "args": ["mcp-permission", "--socket", "<state>/srun/<id>/permission.sock"] },
      "…": "spec.mcpServers (validated: no name 'hive5_core')"
  } }
  ```
- Permission policy (same as `plugins/claude/0.1.0/permissions.ts`, ported to Rust):
  read-only built-ins (`Read, Glob, Grep, LS, NotebookRead, WebSearch, TodoWrite, TodoRead, Skill,
  ToolSearch, BashOutput, ListMcpResourcesTool, ReadMcpResourceTool`) + `spec.allowedTools` run
  without asking; interactive built-ins (`AskUserQuestion, ExitPlanMode, EnterPlanMode`) are
  always disallowed; write built-ins (`Write, Edit, MultiEdit, NotebookEdit, Bash, KillShell,
  Task, Agent`) are disallowed in `read_only`. Outside `full`, reading known credential files in the home directory
  is disallowed (`CREDENTIAL_READS`, D158). Everything else reaches the permission prompt tool,
  which decides by mode: `full` → allow, `read_only` → deny (message "Read-only mode"),
  `ask_first` → ask a human (§6.4). Without a sandbox the file tools are narrower ("Reading outside
  the working directory", below). Since PLQ-434 the server starts Claude sessions of
  full-access agents as `ask_first` and allows every call that hits no stop rule itself. WebFetch is deliberately not read-only (exfiltration).
- **Reading outside the working directory (D196, `src/agent/read_scope.rs`).** A session without a
  sandbox in `ask_first` or `read_only` gets `Read`, `LS` and `NotebookRead` left out of
  `--allowedTools`, and `Glob(./**),Grep(./**)` in place of the bare names. The CLI then reads inside
  the cwd without asking and sends every path that leads out, through `..` or a link too, to the
  permission prompt tool. (Left out completely, `Glob` and `Grep` disappear from the CLI's tool list.
  Checked with claude 2.1.358 against a scripted local API, no model.) The daemon answers itself for
  the run's own folders: the cwd, `srun/<id>/skills`, `srun/<id>/attachments` of this session and of
  earlier sessions of the same conversation, `readablePaths` / `writablePaths`, `pluginDirs`, and
  `skills` and `plugins/cache` of the CLI's config folder. Other paths: `ask_first` asks, and the
  approval's input holds the resolved path, so a link inside the repository does not look like a file
  of the repository to a person or to Auto (D158); `read_only` denies. A `Glob` / `Grep` path that is
  not absolute depends on the CLI's current folder, which the daemon does not know: the call is denied
  with a request for an absolute path. Sessions with a sandbox and `full` keep the bare names.
- **An `@path` in a message (D205).** By default the CLI puts the content of a file or folder named
  as `@path` into the request before the model answers: no tool call, no question. Every agent session
  (all permission modes, with and without a sandbox) and the judge (§10.7) therefore run with
  `CLAUDE_CODE_DISABLE_FILE_MENTIONS=1`; neither the request's `env`, `config.env.set` nor the
  settings of a repository can change it, and a session saved by an older daemon gets it when it is
  loaded. The text of the message is not rewritten. The CLI adds a short note with the paths it
  recognized, and the model opens them with `Read`, under the rules above. Needs Claude Code 2.1.299
  or later: older versions ignore the variable and still read the file. `env` in the device user's
  own `~/.claude/settings.json` wins over the variable. Checked with claude 2.1.200, 2.1.296 (both
  still read), 2.1.299, 2.1.331 and 2.1.358 against a scripted local API, no model.

### 6.2 Input (stdin, one JSON per line)

- User turn: `{"type":"user","message":{"role":"user","content":[{"type":"text","text":…}, …]},"parent_tool_use_id":null,"session_id":<claudeSessionId|"">}`.
- **Attachments**: images that pass `isInlineImage` (png/jpeg/gif/webp ≤ 5 MiB) become
  `{"type":"image","source":{"type":"base64","media_type":…,"data":…}}` blocks; other files are
  copied into `<state>/srun/<id>/attachments/<turn>/<sanitized name>` and listed at the end of the
  text ("Attachments: …paths…"). That folder belongs to the daemon (0750, the session uid's group
  for a run-as session), the sandbox sees it read-only, and every file is created new without
  following links, so a link the agent plants can never redirect the write (never the workspace,
  PLQ-750); it goes with the session's `srun/<id>/`. `path` must be inside the workspace roots or the
  daemon's download dir; `dataBase64` ≤ 25 MiB.
- **Steer**: while a turn runs, the user message is written immediately; Claude Code picks it up
  at its next step. **Queue**: kept in the daemon (`agent.queued`), written after
  `agent.turn.finished`. Max 32 queued → `-32004 queue_full`.
- **Interrupt**: `{"type":"control_request","request_id":<uuid>,"request":{"subtype":"interrupt"}}`;
  the CLI answers with a `control_response` and ends the turn with a `result`. If nothing arrives
  within 5 s → `SIGINT` to the process group; after another 10 s → kill, the turn ends
  `cancelled`, lifecycle `suspended` (next send resumes).

### 6.3 Output mapping (stdout stream-json → events)

The Rust mapper mirrors `plugins/claude/0.1.0/sdk-events.ts`:

| Claude message | events |
|---|---|
| `system` / `init` (has `session_id`) | `agent.claude_session` (first time / changed); stored for `--resume` |
| `stream_event` → `content_block_delta` / `text_delta` | `agent.event {text_delta}` |
| `assistant` content: text / thinking / tool_use | `agent.event {message}` (full text), `{thinking}`, `{tool_use {id,name,input}}`; `assistant.error` codes → a readable `{error}` (same table as `ASSISTANT_ERRORS`) |
| `user` content `tool_result` | `agent.event {tool_result {id, output (text-flattened), isError}}` |
| tool sizes (PLQ-758) | as in the Codex mapper: a `tool_result` output and every string inside a `tool_use` input longer than 20 000 chars are cut to 20 000 chars plus `\n… (truncated)` |
| `rate_limit_event` | `agent.event {rate_limit {limits: ProviderLimits}}` (windows `five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`; utilization 0..1 → percent; `resetsAt` epoch s → ISO), merged per session |
| `result` | `agent.event {usage}` then `agent.turn.finished` (`success` → succeeded + `result`; `error_max_turns` → "The agent exceeded the maximum number of steps."; other → failed + reason) |
| frames with `parent_tool_use_id` (subagents) | dropped (summarised by the parent's tool_result) |
| `control_response`, keep-alives, unknown types | not mapped (kept in `claude.ndjson`) |

Process exit while a turn runs → `agent.turn.finished {failed, error: "The Claude process exited
unexpectedly (code N)" + last stderr lines}`, status `error`, lifecycle `suspended`.
stderr is kept in memory (last 64 KiB ring) and written to `stderr.log`, rotated at 20 MiB like the stdout log (2 files), so a flooding agent cannot fill the disk.

### 6.4 Ask-first approvals

```
claude ──tools/call approve {tool_name, input, tool_use_id}──▶ hive5-core mcp-permission (stdio MCP)
   mcp-permission ──permission.request (NDJSON on permission.sock)──▶ daemon
   daemon: policy (§6.1) → full: allow | read_only: deny | ask_first:
       emit approval.requested {approval}, status → blocked            ──▶ clients (server / desktop UI)
       client: session.approve {requestId, decision, message?, updatedInput?}
       emit approval.resolved, status → working (when none pending)
   daemon ──result──▶ mcp-permission ──tool result──▶ claude
```

- The permission socket speaks the same NDJSON JSON-RPC without `server.hello`; its only method
  is `permission.request {toolName, input, toolUseId}` → `{behavior:'allow', updatedInput}` |
  `{behavior:'deny', message}` (the call stays open until decided). Not part of the public
  method table.
- `hive5-core mcp-permission` is a minimal MCP server (protocol `2025-06-18`, `initialize`,
  `tools/list` with one tool `approve`, `tools/call`). It returns the text content Claude Code
  expects: `{"behavior":"allow","updatedInput":<input or updatedInput>}` or
  `{"behavior":"deny","message":"<message or "Rejected by the user">"}`.
- `CoreApproval.title` (≤ 300 chars) uses the same rules as `describeToolCall`:
  "Running command: npm test", "Editing file src/a.ts", "Writing file …",
  "Tool <tool> (<server>)"; `detail` = pretty JSON of the input (≤ 20 000 chars).
- Approvals have no daemon-side timeout (a human may answer tomorrow); clients may implement one
  by sending `deny`. Interrupt/kill/turn end → pending approvals resolve `cancelled` (Claude gets
  deny "Turn interrupted").
- After a daemon restart pending approvals are gone (the CLI that asked is gone too); the turn
  is `interrupted` (§8.3).

### 6.5 Turns and results

`turn` counts user turns of the session (1-based). The session's `agent.lastResult/lastError/
usage` are updated at `agent.turn.finished`. A Hive5 *run* is one turn: the server/runner maps
`agent.turn.finished` to `run.done` (§10, §11).

### 6.6 Recovery prompt

`spec.recoveryPrompt` (e.g. "Hive5 Core was restarted during your work: check the state of the
workspace and finish the task.") makes the daemon, after a restart that interrupted a turn, emit
`agent.turn.finished {interrupted}` and immediately start a new turn with that text in mode
`recovery` (respawning with `--resume`). Without it the session ends the turn as `interrupted`,
status `error` "Interrupted by a hive5-core restart".

PLQ-436: Hive5 itself no longer sends a recovery prompt (neither for server sessions nor in
`RunnerJob.recoveryPrompt`, and the runner has no default any more): an interrupted turn ends
`interrupted`, the server parks the run `blocked` with a `restart` pause ("Interrupted by a
restart") and the person continues it ("Continue", resuming the Claude session) or cancels it.
The field stays for other clients.

### 6.7 Codex sessions (`agent.provider = "codex"`, PLQ-427)

A session with `agent.provider: "codex"` is driven through **`codex app-server`** (JSON-RPC over
stdio, the protocol of the Codex IDE extensions) instead of the Claude CLI. Everything outside the
process (session lifecycle, status, queue/steer/interrupt semantics, approvals, the journal, the
runner mapping (§10.3)) is the same as for Claude sessions. Daemons that support it announce the
feature `codex` in `server.hello`; the server routes Codex agents to the daemon only then (older
daemons: the in-process provider plugin `plugins/codex`).

- **Spawn**: `config.codexPath` / `HIVE5_CORE_CODEX_PATH` / `codex` on the daemon's PATH (missing →
  `-32005 codex_not_found`), args `app-server --listen stdio:// -c web_search="disabled"
  -c notify=[] -c features.{hooks,plugins,apps,multi_agent,browser_use,computer_use,image_generation,in_app_browser}=false`
  (Codex extras that would act outside the approval model are off). `agent.codexHome` (server: per
  Hive5 user, like `claudeConfigDir`) becomes `CODEX_HOME` and adds
  `-c cli_auth_credentials_store="file"` so the login stays in that directory; without it Codex
  uses the device user's own `~/.codex`. Same clean environment, uid and bwrap as §9.
- **Handshake**: `initialize {clientInfo: hive5-core}` → `initialized` → `thread/start` (or
  `thread/resume {threadId}` when the session has a provider session id: `spec.resume` or an
  earlier thread; a failed resume starts a new thread) with `cwd`, `approvalPolicy`,
  `approvalsReviewer: "user"`, `sandbox`, `developerInstructions = systemPrompt`, `model` (Claude
  model ids and `default` are not passed) and `config["mcp_servers.<name>"] = {url, http_headers,
  default_tools_approval_mode}` for `spec.mcpServers` (the run MCP). The thread id is the session's
  `agent.claudeSessionId` (reported with `agent.claude_session`, used as `providerSessionId`).
- **Permission mode → Codex policy** (never wider): `read_only` = sandbox `read-only`, approval
  `never`; `ask_first` = `workspace-write` (writable root = cwd, no network), approval `untrusted`,
  MCP tools `prompt`; `full` = `workspace-write` with network, approval `untrusted` (the server
  allows every request at once unless it hits a stop rule, PLQ-434 / D33), the run MCP `hive`
  `approve`, other MCP servers `prompt`. `turn/start` repeats the policy as `sandboxPolicy`.
- **Reading outside the working directory (D204, `src/agent/codex_reads.rs`).** The sandbox modes above
  let Codex read the whole disk. A session without a Hive5 sandbox in `ask_first` or `read_only`
  (Linux and macOS) therefore gets a Codex permission profile instead: `config.default_permissions =
  "hive5_<session id>"` with `config["permissions.<profile>.filesystem"]`, and neither `sandbox` nor
  `sandboxPolicy` is sent. The profile opens Codex's `:minimal` system paths, a few system folders
  (`/opt`; on macOS also `/usr`, `/Library`, `/System`, `/Applications`), the Codex program itself, the
  run's own folders of D196 (skills, attachments, `readablePaths` / `writablePaths`, `pluginDirs`), the
  `skills` and `plugins/cache` of the Codex folder and `~/.agents/skills` (not when they are links), and
  for a linked worktree the `.git` folder of its repository, when that repository names the worktree
  back. All of these are read-only. The cwd is writable in `ask_first`, together with a private `TMPDIR`
  as in §9.10, and read-only in `read_only`. Nothing else exists for a command, also behind a link, and
  Codex's own `view_image` follows the same rules. The network stays off. In `ask_first` Codex may ask to
  run one command outside its sandbox: that is a normal command approval. The session goes on only when
  the answer of `thread/start` names the profile (`activePermissionProfile`), otherwise the turn fails
  and says to update Codex. When Codex cannot start its own sandbox at all, it refuses a thread
  that loads `AGENTS.md`; the daemon then starts the thread with `project_doc_max_bytes = 0` and says so.
  Checked with real CLIs and a scripted model (`tests/codex_real.rs`): 0.150.0 to 0.180.0; 0.130.0 and
  0.138.0 keep the limits but refuse commands outside the sandbox instead of asking; 0.125.0 is refused.
- **Turns**: a turn = `turn/start {input}`; steer = `turn/steer {expectedTurnId}`; interrupt =
  `turn/interrupt` (no turn end within 10 s → the process group is killed, turn `cancelled`).
  Inline images are saved as `image-<n>.<ext>` in the same daemon attachment folder
  (`<state>/srun/<id>/attachments/<turn>/`) and passed as `localImage`.
- **Events** (same `AgentEvent`s as Claude; mapper `agent/codex_events.rs`, mirrored by
  `plugins/codex/0.1.0/events.ts`): `item/agentMessage/delta` → `text_delta`; completed
  `agentMessage` → `message` (the last one is the result); `reasoning` → `thinking`;
  `commandExecution` → `tool_use Bash {command, cwd}` + `tool_result`; `fileChange` →
  `tool_use Edit|Write {file_path, files, changes}`; `mcpToolCall` → `mcp__<server>__<tool>`;
  `webSearch` → `WebSearch`; `thread/tokenUsage/updated` (`last`, summed per turn, cached input
  apart) → `usage` at the end; `account/rateLimits/updated` → `rate_limit` (`five_hour` /
  `seven_day` by window length; a window Codex does not report stays `usedPercent: null`);
  `turn/completed` → `agent.turn.finished` (`completed` → succeeded, `interrupted` → cancelled,
  `failed` → failed with a readable message, e.g. "The Codex plan limit is exhausted").
- **Approvals**: `item/commandExecution/requestApproval` (tool `Bash`),
  `item/fileChange/requestApproval` (`Edit`/`Write` with the item's files) and MCP tool-call
  elicitations (`mcp__<server>__<tool>`) go through the same flow as §6.4 (policy, then
  `approval.requested` → `session.approve`); allow → `accept`, deny/cancel → `decline` (never
  `acceptForSession`). `item/permissions/requestApproval` is answered with no extra permissions;
  other requests get a JSON-RPC error.
- Process exit during a turn → `failed` "The Codex process exited unexpectedly (code N)" +
  stderr tail; raw stdout is kept in `codex.ndjson`.

---

## 7. Terminal sessions

- PTY via `portable-pty` (ConPTY on Windows), `TERM=xterm-256color`, default size 120×32,
  command = `terminal.command` or the user's shell (`$SHELL`, `/bin/sh`; Windows: `pwsh`/`powershell`).
- Output feeds a `vt100::Parser` (screen + scrollback, default 5000 lines). `session.read
  {format:'screen'}` returns `CoreScreen` (lines as text, cursor, title, `outputSeq`).
- `terminal.output {attachmentId, outputSeq, dataBase64}` streams raw bytes to attachments
  (coalesced ≤ 16 ms / 64 KiB). Clients render with xterm.js (`@xterm/xterm` is installed in
  `apps/web`) after painting the attach snapshot.
- Control: one controller connection; `observe` attachments never type. A human takes over an
  agent's terminal with `attach {mode:'control', force:true}`.
- Exit: `session.exited {exitCode, signal}`, lifecycle `exited`, status `done` (0) or `error`;
  final screen saved to `screen.txt`. Terminals do **not** survive a daemon restart (the PTY
  master dies with the daemon): they are marked exited with reason `daemon_restart` and their
  last snapshot (saved every 5 s while active) stays readable.

---

## 8. Persistence & recovery

### 8.1 State dir layout

```
<state>/
  daemon.lock  daemon.json            # pid, version, socket, startedAt, daemonId
  config.json                         # §8.4
  runner.json  runner.token (0600)    # §10
  journal/000000000001.ndjson …       # global event journal segments (10 000 events each)
  journal/seq                         # last seq (fsync'd every 100 events and on shutdown)
  sessions/<id>/session.json          # CoreSession + private fields (spec, queue, isolation options, claudeSessionId), daemon-only
  sessions/<id>/events.ndjson         # this session's persisted events (transcript source)
  sessions/<id>/screen.txt            # terminal screen (sessions/<id>/ is never handed to a session)
  srun/<id>/mcp.json prompt.txt settings.json guards.json permission.sock egress.sock  # exchange dir of every session (PLQ-754; run-as: root:<uid group> 0750, files 0640)
  srun/<id>/claude.ndjson stderr.log  # raw stdout and stderr, each rotated at 20 MiB (2 files), written by the daemon
  srun/<id>/hooks/state.json          # guard hook state: the only folder of the exchange dir the session may write
  srun/<id>/attachments/<turn>/                   # turn attachments of every agent session (daemon-owned, read-only in the sandbox)
  srun/<id>/skills/<slug>/…           # the run's Hive5 skills (files 0440, read-only in the sandbox), removed when the session ends (§10.3)
  environments/<repoId>.json (0600)   # values of a project environment's variables (§20)
  browser/<id>/                       # empty profile of one browser check, removed when it ends and at startup (§21)
  homes/<uid>/                        # HOME of run-as sessions (owned by the uid)
  runner/outbox/<runId>.<n>.ndjson    # unacked runner messages, 4 MiB segments (§10.4)
  downloads/<runId>/…                 # runner attachment downloads
  scratch/<agentId>/                  # runner working folder of runs without a project
  scratch/private/<channelId>/<agentId>/  # the same for a DM / group DM conversation (PLQ-595, §10.3)
  worktrees/<runId>/                  # parallel runs' temporary worktrees (§10.3)
  worktrees/check-<id>/               # clean copy of one version for its commands, removed when they end and at startup (§23)
  runner/runs.json                    # runner run state, kept runs of resume windows (§10.3)
  runner/trash/                       # private scratch folders being removed (PLQ-595)
  logs/daemon.log                     # rotated
  uids.json                           # run-as allocations (§9.3)
```

- JSON state files are written atomically (`tmp` + `fsync` + `rename`), dirs `0700`, secrets
  `0600`. On startup a corrupt `session.json` is moved to `session.json.corrupt` and the session
  is reconstructed from `events.ndjson` where possible.
- On startup the journal's last segment is scanned to restore `seq` (`max(seq file, last line)`);
  a torn last line is truncated.

### 8.2 Retention

Exited sessions are removed 14 days after `endedAt` (`config.sessionRetentionDays`), suspended
agent sessions with no activity for 30 days are exited. Journal: §4.4.

Runs of private conversations (DM / group DM, D11) are kept shorter in runner mode (PLQ-595, D67
c1): their session (`sessions/<id>/`, `srun/<id>/`: state, transcript, raw output, logs), their
scratch folder and their kept worktree are removed when the run's resume window ends or on
`run.release` ("End"), and at once when the job has no window (§10.3). What stays: the global
journal (§4.4, its own size and age limits; the session's events are not cut out of it) and the
provider's own conversation files (Claude Code: `~/.claude/projects`), which a later message in
the same DM resumes.

### 8.3 Daemon restart

1. Load sessions. Agent sessions that were `running` → lifecycle `suspended`; a turn that was in
   progress → `agent.turn.finished {interrupted}` then either the recovery turn (§6.6) or status
   `error`. Pending approvals are dropped (`approval.resolved {cancelled}`).
2. Terminal sessions that were alive → `session.exited {reason: daemon_restart}`.
3. Queued sends survive (they are in `session.json`) and are delivered when the session runs again.
4. Clients reconnect and resubscribe from their cursor; they see the interruption as normal events.

The daemon is separate from its clients, so client restarts (hive-server deploy, desktop app
restart) never affect sessions. A daemon *upgrade* drains first (`server.stop {drain:true}`).

### 8.4 Config (`config.json`, all optional)

```json
{
  "workspaceRoots": ["/data/workspaces", "/data/agents"],
  "claudePath": "claude",
  "maxSessions": 32,
  "agentIdleTimeoutSec": 600,
  "sessionRetentionDays": 14,
  "journal": { "maxEvents": 200000, "maxAgeDays": 14 },
  "allowUids": [1000],
  "env": { "allow": ["GH_TOKEN"], "set": { "GIT_TERMINAL_PROMPT": "0" } },
  "isolation": { "runAs": { "enabled": false, "uidRange": [20000, 29999], "sharedGid": 1000,
                            "configRoots": ["/data/users"] },
                 "sandbox": "auto", "required": true, "maxPermissionMode": "full",
                 "cgroup": { "mode": "auto", "memoryMb": 4096, "cpuPercent": 200, "maxProcesses": 4096 },
                 "egressPorts": [80, 443] },
  "herdr": { "export": false, "import": false }
}
```

`herdr` enables the herdr integration locally (§17); a paired device normally gets it from the
server (`runner.json` → `herdr`). Either one turns a direction on.

**Helper programs.** `git`, `bwrap`, `systemd-run`, `systemctl`, `env` and `cat` run outside the
sandbox, so `src/host_tools.rs` takes them from `PATH` by the rule for `claude` and `codex`: not from a
folder agent sessions can write (mapped projects, workspace roots, the state directory, `~/.claude`,
temporary folders), not world-writable, not another user's. A folder in the home directory outside
the projects is used only when no other one has the program. `git` gets a `PATH` without the folders
agent sessions can write, so it does not take its own helpers (`ssh`, credential helpers) from them.

Desktop default: `workspaceRoots` = the mapped project paths + `<state>/scratch`; server default
as above.

---

## 9. Spawn isolation

### 9.1 Working directory

`cwd` is canonicalized (symlinks resolved) and must be inside one of `workspaceRoots`
(`-32009 cwd_forbidden` otherwise). Attachment paths and `writablePaths` follow the same rule.
A `cwd` that is the daemon's state directory or contains it (for example `$HOME` itself, or
`~/.local/state`, or a workspace holding a custom `HIVE5_CORE_STATE_DIR`) is refused with
`-32602 invalid_params` ("… holds the Hive5 Core state directory …"), for agent and terminal
sessions alike: a sandbox would bind the state dir writable and a run-as session would get it
handed over (PLQ-751). "Contains" is checked against the configured state path, its canonical
path and every ancestor resolved level by level, so a symlinked component (say `~/.local`) does
not hide it. A runner job in such a folder gets `run.rejected {invalid_job}` before any worktree
or snapshot is made (a snapshot of a run that then fails to start is deleted again), and a
persisted session whose `cwd` or extra paths fail the check is restored without its agent spec,
so it never relaunches. Extra `readablePaths` / `writablePaths` get the same check.
A path that **lies inside** the state directory is refused the same way ("… lies inside the Hive5
Core state directory …"), for the `cwd`, the extra paths, restored sessions and runner jobs alike
(a runner `cwdSource: claude_session` folder comes from a Claude Code transcript, so it is
untrusted): `<state>/sessions` (other sessions' files and run tokens), `<state>/homes/<uid>`
(another agent's home), `<state>/srun/<id>`, `<state>/runner` … (PLQ-752). The only exceptions are
the exact folders the daemon gives sessions on purpose, and anything below them:
`<state>/worktrees/<run>`, `<state>/scratch/<agent>` (any name but `private`) and
`<state>/scratch/private/<channel>/<agent>`. `<state>/scratch`, `<state>/worktrees`,
`<state>/scratch/private` and `<state>/scratch/private/<channel>` themselves are refused (DM
privacy, D11). A runner job whose folder comes from a Claude Code transcript
(`cwdSource: claude_session`) gets no exception at all: any folder inside the state directory is
`run.rejected {invalid_job}`. In short, a path that is, holds or lies inside the state directory
never reaches a session. The `cwd` and the extra paths are checked again before every agent
process start (a respawn after an idle suspend or a restart included): if one no longer resolves
to the same canonical folder (say it was swapped for a symlink) or fails a check above, the turn
fails and no process starts (PLQ-753). Writable paths are also confined again against the current
`workspaceRoots`, and the config folders the agent gets bound (`claudeConfigDir` / `codexHome`,
stored canonical at start also without a dropped uid and refused at start when it lies anywhere
inside the state directory, scratch folders included, or the default `~/.claude`,
`~/.claude.json`, `~/.config/claude`, `~/.codex`) must not lie in or resolve into the state
directory, and an explicit one must still resolve to the stored folder. The one exception is the
default config entries in a dropped uid's own home (`<state>/homes/<uid>`): they must still be
the exact path (no link anywhere on it). Under a bubblewrap that has `--bind-fd` (probed with `bwrap --help`;
0.11.1 has it) the daemon opens every bound folder right after these checks with an `O_PATH`,
`O_NOFOLLOW` walk from `/`, checks the opened handle, and binds the handle (`--bind-fd` /
`--ro-bind-fd`, which bubblewrap closes after mounting), so a folder swapped between the check
and the mount is never what the sandbox gets; an older bubblewrap binds by path. The list of
mounts is computed once per spawn and drives both the pinning and the command line, so a folder
that appears after it is never bound, and a session folder (cwd, readable, writable, checked
config folder) without an open handle fails the spawn instead of falling back to a path bind. Only
the handles that the bubblewrap command line names are passed to the child; any other is closed
before the spawn, so no open folder handle reaches the sandbox. Every other descriptor the daemon
creates is close-on-exec (the launcher's readiness pipe included). A folder that is both readable and
writable is bound once, writable. The session's exchange folder (`srun/<id>`, read-only), its
`hooks/` folder and the session's own approval socket file are the only binds the daemon makes by
path without these checks (daemon-owned folders the agent cannot write: the state dir, or a
private short-socket folder, PLQ-754), besides the entries of the CLI's config folder (D163, §9.4:
its root is checked here, links in it are not followed). For a run-as session every config bind is
checked, pinned and required like the other session folders, and under bind-fd pinning one that
is missing at the check is left out. Without pinning (Seatbelt, an older bubblewrap, no sandbox) a
missing default entry (`~/.claude`, `~/.claude.json`, `~/.codex` …) stays in the list so the CLI
can create it, once its parent-resolved spelling is checked to lie outside the state directory; a
dangling link is left out.
With a dropped uid every readable and writable path and config folder must be reachable by that
uid (search permission on each parent folder and read, or read and write, permission on the
folder, judged by owner, primary group and mode bits), since the daemon opens them as root. A
path or parent folder that carries a POSIX access ACL (`system.posix_acl_access`) is refused for
a dropped uid, since the mode bits alone do not decide access there.
Seatbelt checks the resolved path in the kernel. Terminals start their process once, at `session.start`.

### 9.2 Environment (never inherit server secrets)

The daemon starts children with an **empty environment** plus:

- allowlist from the daemon's own env: `PATH, HOME, USER, LOGNAME, SHELL, LANG, LANGUAGE, LC_*,
  TZ, TERM (terminal: xterm-256color), TMPDIR, HTTP_PROXY, HTTPS_PROXY, NO_PROXY (+ lowercase),
  SSL_CERT_FILE, SSL_CERT_DIR, NODE_EXTRA_CA_CERTS, SystemRoot, COMSPEC, PATHEXT, APPDATA,
  LOCALAPPDATA, USERPROFILE` (Windows) + `config.env.allow`;
- `config.env.set`;
- the request's `env` (names `^[A-Za-z_][A-Za-z0-9_]*$`, values ≤ 32 KiB, ≤ 100 entries);
- `CLAUDE_CONFIG_DIR` (spec), `HIVE5_CORE_SESSION_ID=<id>`, `CLAUDE_CODE_ENTRYPOINT=hive5-core`,
  `DISABLE_AUTOUPDATER=1`, `CLAUDE_CODE_DISABLE_FILE_MENTIONS=1` (agent sessions, D205).

Always rejected/removed (request env → `-32602 invalid_env`): `DATABASE_URL, SESSION_SECRET,
GOOGLE_CLIENT_SECRET, GOOGLE_CLIENT_ID, HIVE_SECRETS_FILE, HIVE5_CORE_*` (except the one set
above), `LD_PRELOAD, LD_LIBRARY_PATH, DYLD_*, NODE_OPTIONS`, and `PATH` in the request env: the
daemon resolves `claude` with **its own** `PATH`, a client never chooses the executed binary. `session.isolation.envKeys` lists the keys a session
got (names only) for audit.

### 9.3 Run as a separate uid (optional, Linux/macOS, root daemon)

With `isolation.runAs.enabled` (server container) and a `runAsKey` in the request (Hive5 uses
`user:<userId>`): the daemon allocates a stable uid from `uidRange` for the key (`uids.json`),
then for the child: `setgroups([])`, `setgid(uid)`, `setuid(uid)`, `umask(0007)`,
`PR_SET_NO_NEW_PRIVS`, `HOME=<state>/homes/<uid>`. The state dir, `homes/` and `srun/` are `0711`
(traversable, not listable); `sessions/`, the journal and `uids.json` stay daemon-only.

What the session process reads lives in its **exchange dir** `srun/<id>` (owner root, group = the
uid's private group, `0750`; PLQ-754: every session has one, without run-as it is daemon-owned
`0750` with the daemon's group, and the session store `sessions/<id>` is never bound into a
sandbox): `mcp.json` and the prompt file (`0640`, root-owned) and the permission
socket (`0660`). The uid can read and connect but never replace anything there. The session dir
with `session.json` is **never** handed to the uid: `session.json` holds the env and the isolation
options, so on every load the daemon checks it is a regular file owned by its euid with mode `0600`
(otherwise moved aside as `session.json.untrusted`) and **recomputes** the plan (uid, sandbox) from
the persisted `isolation` options (`runAsKey`) and the current config instead of trusting a
serialized plan; denied env keys are dropped again. Dirs of older versions handed to a uid are
taken back (`root 0700`) before loading.

A root daemon **never starts a process as root**: an agent session needs a `runAsKey` (and
`runAs.enabled`), and terminal sessions are refused (portable-pty cannot switch uids):
`-32005 isolation_required`. `claudeConfigDir` of a run-as session must resolve (symlinks
resolved) inside `runAs.configRoots` or a workspace root, below the root itself and away from the
state dir (`config_dir_forbidden`), because it is handed over to the uid.

Before spawning the daemon hands `cwd`, `claudeConfigDir` and the home to that uid: the top dirs get owner uid, group
`sharedGid` (the `hive-server` user's gid) and mode `2770` (setgid, so files the agent creates stay
readable by the server through the group, but not by other sessions' uids); **recursively**, every
entry owned by an `allowUids` user (files hive-server wrote: the user's Claude login
`.credentials.json`, a fresh checkout) or already by the uid gets owner uid, group `sharedGid`,
group bits = owner bits and no access for others. Entries owned by anybody else (root, other
sessions) are left alone; the walk uses directory fds with `O_NOFOLLOW` (`openat`/`fstat`/`fchown`/
`fchmod`), never follows symlinks (they are `lchown`ed) and skips fifos/sockets/devices, so a
session cannot point the root daemon at files outside its tree. After every turn the config dir is
handed over again: the CLI rewrites `.credentials.json` with mode `0600` when it refreshes a token,
and hive-server (group `sharedGid`) must keep reading the login state and the limits. hive-server runs git in such
workspaces with `safe.directory=*` (command scope). Without root, or `runAs` disabled, sessions
run as the daemon user (`isolation.uid: null`); `required: true` turns that into
`-32005 isolation_unavailable`.

### 9.4 Sandbox (optional)

`sandbox: 'bwrap'` (or `'auto'` when `bwrap` is on PATH and user namespaces work, probed at
startup as the daemon user and, for run-as sessions, once per uid with the same uid switch and
no-new-privs as the session, because inside docker root may create namespaces while session uids
cannot): `hive5-core sandbox-exec --seccomp <profile> -- bwrap --seccomp <fd> --die-with-parent
--unshare-all [--share-net] --new-session --proc /proc --dev /dev --tmpfs /tmp --ro-bind /usr /usr
<the /etc entries below> (+ /bin /lib* symlinks) --ro-bind <exchange dir> <same> --bind <cwd> <cwd>
<the config folder, below> --bind <exchange dir>/hooks <same> --bind <permission socket> <same>
[--bind writablePaths] [--bind <egress socket> /run/hive5-core/egress.sock]
--chdir <cwd> -- [hive5-core egress-bridge … --] claude …` (seccomp filter and egress bridge:
§9.8). `--share-net` (the host network) only in network mode `direct` (the default, unchanged);
`network: false` / `{mode: 'none'}` drop it (no network at all), `{mode: 'proxy'}` drops it and
reaches the egress proxy through the bridge (§9.8, PLQ-551).

The exchange dir is bound **read-only** (PLQ-754): the session reads `mcp.json`, the prompt and
hook settings there but cannot replace them or plant links. Only `hooks/` (the guard hook's state)
and the session's own permission socket are writable binds; the socket is bound as a file, never
its folder, because a long state path puts it in a short-socket folder shared with other
sessions' sockets. The session store `sessions/<id>` (`session.json`, events) is never bound.
The daemon writes its own files without following links: logs are opened with `O_NOFOLLOW`,
atomic writes go through a fresh temp file (`O_CREAT|O_EXCL|O_NOFOLLOW`, mode set on the open
handle) renamed into place, and mode changes go through an `O_NOFOLLOW` handle. Reads from the session
store (`events.ndjson` for transcripts and reconstruction, `screen.txt`) accept only a regular,
daemon-owned file without group or other access, opened with `O_NOFOLLOW` and read up to a bound
(1 GiB, 16 MiB; a larger file is read from its end, so the newest events count); anything else is
ignored and moved aside as `<name>.untrusted` with a warning, and links in the session store are
never loaded. The event log is appended to only after the same check on the open handle (opened
with `O_NOFOLLOW|O_NONBLOCK`, so a planted FIFO can never block the daemon); an untrusted one is
moved aside and a fresh `0600` file is started. Logs refuse anything but a regular file. Sessions of older
versions keep working: the exchange files are written again at every process start, and their old
copies in `sessions/<id>` are no longer used (the guard state of a running guard starts fresh).
Known limit: a run-as session whose socket path does not fit `sun_path` gets a socket in the
daemon's `0700` short-socket folder, which the dropped uid may be unable to traverse,
so its approvals can fail; keep the state path short enough
for `srun/<id>/permission.sock` on run-as hosts.

**The CLI's config folder is the session's own (D163).** `~/.claude`, `~/.codex` and an explicit
`claudeConfigDir` / `codexHome` hold settings, hooks, MCP servers, skills and command rules that the
CLI on the host and later sessions load, so a sandboxed session never writes them
(`src/agent_config.rs`). Under bubblewrap the daemon builds a folder `srun/<id>/config/home` at every
process start and binds it in place of the real one:

| entries | in the session |
|---|---|
| Claude `projects`, `todos`, `tasks`; Codex `sessions`, `archived_sessions`, `thread-writer-locks` | the real folders, read-write (a resume needs them); created `0700` when missing |
| `.credentials.json`, `auth.json` | a copy, kept in step with the device while the process runs (below) |
| `~/.claude.json`, `.claude.json` / `.config.json` in the folder, Codex `installation_id`, `version.json`, `models_cache.json` | a copy the session may write; it is dropped |
| caches and state of a running CLI, among them the shell files it sources (`shell-snapshots`, `session-env`) and its background job files | not shared, the CLI makes its own |
| everything else, known or not (`settings.json`, `skills`, `plugins`, `hooks`, `config.toml`, `rules` …) and `~/.config/claude` | the real entry, read-only |
| a missing `settings.json`, `settings.local.json`, `CLAUDE.md`, `agents`, `commands`, `hooks`, `output-styles`, `rules`, `skills`; Codex `config.toml`, `hooks.json`, `AGENTS.md`, `prompts`, `rules` | empty and read-only, so a running CLI cannot pick up a planted one |

A new name the agent creates stays in the session's folder and is gone at the next process start
(only Codex's `*.sqlite*` index files stay for the life of the session). Links that leave the config
folder are not followed. The mounts come after the cwd and the writable paths, so a session in `HOME`
is covered; a cwd or writable path inside the config folder itself is the user's explicit choice and
stays writable. The credentials are a copy because both CLIs replace that file by a rename, which a
bound file refuses (Codex 0.171.0 then loses the rotated token). Every 500 ms and when the process ends the daemon
compares the login part (`claudeAiOauth`; `tokens` and `last_refresh`): a login that changed on the
device goes to the session, otherwise one that changed in the session goes to the device, other keys
of the file never do. A session can neither sign the device in nor out. Known limit: the CLIs' own
refresh locks are not shared between a session and the device.

Seatbelt cannot substitute files, so there the real folder is used: only the conversation folders,
the credentials (with their sibling names and lock files) and harmless runtime entries are writable, and a
`deny file-write*` on the rest and on `~/.claude.json` follows the allow rules, also for a cwd of
`HOME`. Not covered: sessions without a sandbox, Codex in its own macOS sandbox (its
commands write only the workspace) and run-as sessions, whose config folder belongs to their uid and is not used
by a CLI on the host.

**`/etc` is narrowed** (PLQ-551, `ETC_BINDS` in `src/isolation.rs`): only what programs need to
start and talk to the network, each entry read-only and skipped when missing; a symlink stays a
symlink and its target is bound too when it lies outside `/usr` (systemd-resolved's
`resolv.conf` → `/run/systemd/resolve/…`).

| entries | why |
|---|---|
| `resolv.conf`, `hosts`, `host.conf`, `nsswitch.conf`, `gai.conf`, `services`, `protocols`, `networks` | name resolution and service names (`direct` mode; the proxy resolves for `proxy` sessions) |
| `passwd`, `group` | `getpwuid`: home directory and user name for git, ssh, shells |
| `ssl`, `pki`, `ca-certificates`, `crypto-policies` | TLS trust roots (Debian / Ubuntu, Fedora / RHEL, Arch) |
| `ld.so.cache`, `ld.so.conf`, `ld.so.conf.d` | the dynamic linker |
| `localtime`, `timezone`, `locale.alias`, `locale.conf` | time zone and locale |
| `os-release`, `lsb-release`, `debian_version`, `alpine-release`, `redhat-release`, `fedora-release`, `arch-release` | platform detection of runtimes and CLIs |
| `alternatives` | Debian / Ubuntu `update-alternatives` links (`/usr/bin/editor`, `java` …) |
| `shells`, `profile`, `profile.d`, `bash.bashrc`, `bashrc`, `inputrc`, `zsh*`, `fish`, `terminfo`, `vimrc`, `vim`, `nanorc` | shells and editors in terminal sessions |
| `gitconfig`, `ssh/ssh_config`, `ssh/ssh_config.d`, `ssh/ssh_known_hosts`, `npmrc`, `pip.conf`, `wgetrc`, `mime.types`, `magic`, `fonts` | system configs of tools agents run |
| `mtab` | → `/proc/self/mounts` |

Everything else stays invisible, among it `shadow` / `gshadow`, `sudoers`, the ssh host keys,
`machine-id`, NetworkManager / WireGuard / docker / cron / systemd configuration. Unavailable +
`required:false` → runs without sandbox and emits an `agent.event {thinking: "Sandbox unavailable…"}`;
`required:true` → `-32005 isolation_unavailable`. `required` comes from the request, else from
`config.json`. Set in neither, it is **true for a session in network mode `proxy` and for every
runner job** (§10.6) and false for other sessions (D156). `auto` means bubblewrap only (Linux); macOS has
its own value, `sandbox: 'seatbelt'` (§9.10, PLQ-553). Windows has no sandbox: WSL2 is recommended
instead (D53, §9.6). Desktop runner jobs get the platform's sandbox by default (§10.6, PLQ-554).

`isolation.sandbox` in `config.json` is optional: absent, a session gets no sandbox unless it asks
for one or runs in network mode `proxy` (then the platform's, D156), and a runner job gets the
platform's (§10.6); a value (also `none`) is the default of both.

**Extra read-only paths** (`isolation.readablePaths`, PLQ-554): absolute, existing (resolved), never
`/`. Unlike `writablePaths` they may lie outside the workspace roots (a dataset in `/mnt`). bwrap
binds them `--ro-bind`; Seatbelt adds them to the readable exceptions below `/Users` and `/Volumes`.
A `readablePaths` or `writablePaths` entry that is the daemon's state dir or holds it (`~`, `~/.local`
on Linux) is refused (`-32602`): it would show the session the runner token and other sessions.

**The `hive-server` container** runs no daemon and no agent session (D146, §9.9).

### 9.5 Limits

Children run in their own process group (signals go to the group; kill is reliable). On top of
that, every session gets **CPU, memory and pids limits through cgroups v2** where the host offers
them (PLQ-552), and rlimits otherwise.

**Backends** (probed once at startup, Linux only; `isolation.cgroup.mode`, overridden by the
`HIVE5_CORE_CGROUP` environment variable: `auto` (default) | `delegated` | `systemd` | `off`):

| backend (`cgroup`) | when | how |
|---|---|---|
| `delegated` | the daemon runs in a cgroup it may manage: a systemd unit with `Delegate=yes` (`auto` trusts the `trusted.delegate` / `user.delegate` xattr systemd sets; `delegated` skips that check, which units whose daemon cannot read the xattr need, e.g. the VPS runner unit and the user unit in `packaging/linux`) | at startup the daemon moves the processes of its cgroup into the leaf `<cgroup>/daemon` (cgroup v2 has no processes in inner nodes), enables `+cpu +memory +pids` in its `cgroup.subtree_control`, checks them on a throwaway child and removes empty `hive5-*` children of an earlier run. Every session gets `<cgroup>/hive5-<sessionId>` with `memory.max`, `cpu.max` and `pids.max` (rewritten on every respawn). Agent processes join it in the forked child **before** the uid switch and `exec` (they never run outside it); terminals join right after the PTY spawn (portable-pty has no pre-exec hook). Works for run-as sessions (§9.3): the root daemon places the process before `setuid`, and the session uid cannot write the root-owned cgroup files |
| `systemd_scope` | no delegation, a non-root daemon and a working `systemd-run --user` (a desktop or user session: `XDG_RUNTIME_DIR` / `DBUS_SESSION_BUS_ADDRESS` from the daemon's environment, which systemd user units and login sessions have; without them the standard socket `/run/user/<uid>/bus` when it exists, e.g. a daemon started from `su` or a clean environment) | every session process runs as `systemd-run --user --scope --quiet --collect --unit=hive5-<sessionId>-<n>.scope -p MemoryMax=… -p CPUQuota=…% -p TasksMax=… -- env -u XDG_RUNTIME_DIR -u DBUS_SESSION_BUS_ADDRESS <bwrap …> <program>`. The bus variables reach `systemd-run` only (unless `env.allow` passes them on anyway). The probe runs one scope and reads the controllers the user manager may enable |
| `none` | not Linux, no cgroup v2 at `/sys/fs/cgroup`, no backend above, a run-as session without delegation (`systemd-run --user` cannot place another uid), or `mode: off` | the rlimits below |

**Limits** (per session): `isolation.limits` of the request, else `isolation.cgroup` of the config,
else the default; `0` = no limit.

| request / config | cgroup | default | without cgroups |
|---|---|---|---|
| `memoryMb` | `memory.max` / `MemoryMax` | 75 % of the machine's memory | `RLIMIT_AS` (only when requested) |
| `cpuPercent` (percent of one CPU, 150 = 1.5 CPUs) | `cpu.max` (`<percent × 1000> 100000`) / `CPUQuota` | 80 % of all CPUs | ignored |
| `maxProcesses` | `pids.max` / `TasksMax` | 4096 | `RLIMIT_NPROC` (only when requested; counts every process of the uid) |
| `openFiles` (request only) | | | `RLIMIT_NOFILE` |

With a cgroup, `memoryMb` and `maxProcesses` are not set as rlimits as well (`RLIMIT_AS` limits
address space, not memory, and breaks runtimes that reserve a lot of it). A limit whose
controller the backend does not offer is dropped.

**Reporting.** `session.isolation.cgroup` says what a session got (`none` | `delegated` |
`systemd_scope`); `server.status` → `isolation.cgroup` and, on Linux when cgroups are not off but
no backend works, `isolation.cgroupReason`; `features` contains `cgroup` when a backend works; the
daemon logs the result at startup. When a session asks for `limits` (or the mode is set
explicitly) on Linux and gets no cgroup, an `agent.event {thinking: "Cgroup limits unavailable
(<reason>): the session runs with rlimits only."}` follows `session.created`, like the sandbox
notice (§9.4). macOS and Windows: no cgroups, rlimits as before, no notice.

**Cleanup.** When a session exits (`session.kill`, retention, daemon restart) or is removed, the
daemon kills what is left in its cgroup (`cgroup.kill`, or `SIGKILL` to every listed pid on
kernels before 5.14) and removes it, or stops its scopes (`systemctl --user stop --no-block
'hive5-<sessionId>-*.scope'`). This also ends processes that left the process group (`setsid`,
daemonized dev servers). Empty scopes are collected by systemd on their own.

**Not covered.** A session running as the daemon's own uid without bwrap can see
`/sys/fs/cgroup` and could rewrite the limits of its own delegated cgroup (same owner); bwrap
(§9.4) does not mount `/sys`, run-as sessions do not own their cgroup files. `memory.swap.max`
is not set (a session may still swap).

### 9.6 Threat model (D53)

**From whom.** The attacker is **content the agent reads**, not the person who runs it: a prompt
injection in a web page, an issue, a webhook payload, a tool or MCP result, or a **malicious
repository** (instructions in files, install scripts, git hooks, test code the agent executes).
The agent then acts with the rights of its session. The machine is the user's own (desktop) or a
runner they own (VPS, D48). Running code of several tenants on one shared host is **not** in
scope (no microVMs, D53); on the central server, the per-user uid (§9.3) only keeps one user's
sessions away from another user's files.

**What we protect.**

| asset | examples |
|---|---|
| the host | the user's home directory, `~/.ssh`, cloud and browser credentials, other processes, system files, CPU and memory |
| other repositories | everything outside the run's `cwd`, `writablePaths` and the provider config dir |
| the internal network | the LAN, the tailnet, `localhost` services, cloud metadata endpoints, on the server Postgres and hive-server |
| tokens | the provider login (`.credentials.json` / `CLAUDE_CODE_OAUTH_TOKEN`), the run token for `/mcp/run`, `HIVE_GIT_TOKEN` / `GH_TOKEN`, server secrets |

**What the current mechanisms cover.**

| mechanism | covers | where it is on |
|---|---|---|
| clean environment (§9.2) | server secrets and unrelated env never reach a session | everywhere |
| `cwd` / config dir confinement (§9.1, §9.3) | the daemon refuses to start a session outside the workspace roots | everywhere |
| per-user uid (§9.3) | one user's sessions cannot read another user's files | central server only (root daemon) |
| bubblewrap (§9.4) | writes and reads outside the binds (`$HOME`, other repositories), all of `/etc` but the listed entries | VPS runners (`runner.sh` writes `sandbox: "auto"`) |
| Seatbelt (§9.10, PLQ-553) | reads of the home, other homes, `/Volumes` and the state dir (except the session's paths), writes outside the session's paths, direct connections in network mode `proxy` / `none` | macOS sessions that ask for `sandbox: "seatbelt"` (not the default yet; Codex keeps its own Seatbelt) |
| bwrap without the host network + egress bridge (§9.8, PLQ-551) | direct connections (LAN, tailnet, `localhost` services, metadata, any host off the allowlist); the one exception is the session's own MCP origin (`mcpOrigins`, §9.7, PLQ-560) | bwrap sessions in network mode `proxy` / `none` |
| seccomp filter (§9.8, PLQ-551) | ptrace, kernel keyring, BPF, perf, io_uring, module and kexec calls, mounts (Claude, terminals), raw / packet / other socket families | bwrap sessions on Linux x86_64 / aarch64 |
| rlimits, process group (§9.5) | runaway address space, fork bombs, open files; reliable kill | everywhere on unix when `limits` are set |
| cgroup v2 limits (§9.5, PLQ-552) | CPU, memory and pids per session; leftovers killed when the session ends | Linux with a delegated cgroup (VPS runner unit, user unit) or `systemd-run --user` (desktop session) |
| permission modes, guard hooks, approvals (§6.4, D32, D33) | policy inside the agent CLI: what it may do without asking | everywhere; this is **policy, not an OS boundary** |

**Gaps (as of D53).**

1. **Desktop has no OS isolation.** The default `sandbox` is `none` and runner jobs carry no
   isolation, so on macOS, Windows and Linux desktops the agent runs as the signed-in user and can
   read `~/.ssh`, other repositories, browser and cloud credentials. (macOS: `sandbox: 'seatbelt'`
   exists since PLQ-553, §9.10, but is opt-in until it has been checked on real Macs; the desktop
   default follows in PLQ-554.)
2. **The network is open.** bwrap keeps `--share-net`; nothing filters egress. A prompt injection
   can exfiltrate code and tokens, and can reach the LAN, the tailnet and metadata endpoints. On the
   central server sessions share hive-server's network namespace (Postgres is reachable, protected
   only by its generated password). (Closed for bwrap sessions in network mode `proxy` by PLQ-550
   and PLQ-551, §9.7, §9.8: no host network, egress only through the allowlist proxy, and for
   Seatbelt sessions by PLQ-553, §9.10: only the proxy's loopback port. Hive5's own tools stay
   reachable through the pinned MCP origin, PLQ-560, §9.7. The server switches the org allowlist on
   by default since PLQ-560 (D55); `direct`, the daemon's default, and sessions without a sandbox
   keep the host network.)
3. **The provider login is readable.** The config dir with the login is bound read-write into the
   sandbox. A container would not change this; hiding it needs credential injection, which D53
   keeps out of scope.
4. **No CPU or memory limits.** `RLIMIT_AS` is not a resident memory limit and there is no CPU
   limit; a session can starve the machine. (Closed on Linux by PLQ-552 where the host offers
   cgroups, §9.5; macOS, Windows and the central server container keep rlimits only.)
5. **No syscall filter.** bwrap loads no seccomp filter, and all of `/etc` is readable. (Closed
   by PLQ-551 for bwrap sessions on Linux x86_64 / aarch64: seccomp filter §9.8, narrowed `/etc`
   §9.4.)
6. **The central server ran agents unsandboxed.** (Closed: the server runs no agents, D60, D146,
   §9.9.)
7. **Windows has no sandbox at all**, and terminals never get the run-as uid (§16).

**Plan (D53).** Native sandbox on every runner first: bwrap without network plus seccomp on Linux,
Seatbelt on macOS, egress only through a daemon-side proxy with a domain allowlist (private,
loopback and metadata addresses always blocked), cgroup v2 limits, sandbox on by default on
desktop with explicit extra paths. Windows: WSL2 is the recommended way to run agents. The central
server coordinates runners; running agents there stays an unsandboxed mode with a clear warning.
A container mode comes later, opt-in, after a spike.

**Planned protocol changes (not implemented yet).** Nothing below exists in the daemon,
`protocol.ts` or the OpenRPC schema today; each change lands in all three places at once (§3)
together with its implementation. (`isolation.network` as an object with the egress allowlist
landed with PLQ-550, §9.7; the org / project settings for it landed with PLQ-555: Settings →
Agent network, `apps/server/src/modules/agents/README.md`; `isolation.network.mcpOrigins` and the
allowlist on by default landed with PLQ-560, §9.7, D55; network access per agent, PLQ-562, D56, is
server-side only: it shapes the same `isolation.network` object and needs no protocol change.)

- a new `isolation.sandbox` value `container` after the spike (PLQ-557) (`seatbelt` landed with
  PLQ-553, §9.10);
- the desktop default and its UI messages (PLQ-554). (bwrap without `--share-net` and with a
  seccomp filter landed with PLQ-551, §9.8; the production server as a runner coordinator with
  PLQ-556, §9.9, without a protocol change.)

### 9.7 Egress proxy (PLQ-550, D53)

`isolation.network` takes the original boolean or an object (capability `egress-proxy`; an older
daemon refuses the object with `-32602`):

```ts
network?: boolean | { mode: 'direct' | 'proxy' | 'none'; allow?: string[]; includeDefaults?: boolean }
```

| value | effect |
|---|---|
| absent, `true`, `{mode: 'direct'}` | as before: the session's own network access (bwrap keeps `--share-net`). **The default does not change.** |
| `false`, `{mode: 'none'}` | bwrap drops `--share-net`; without bwrap nothing changes (§9.4) |
| `{mode: 'proxy', allow?, includeDefaults?}` | a per-session egress proxy; the allowlist is the default list below (unless `includeDefaults: false`) plus `allow`. Only ports 80 and 443 are reachable on an allowed host (daemon config `isolation.egressPorts`, PLQ-760: `CONNECT github.com:22` is refused by default); the session's own MCP origins keep their port. Under bwrap the session has no host network and reaches the proxy through the egress bridge (§9.8) |

**Allowlist entries** are domain names: `example.com` matches that name only, `*.example.com` every
subdomain but not the apex. IP literals, `*` and single-label wildcards (`*.com`) are refused with
`-32602` (at most 512 entries). An empty list (`includeDefaults: false`, no `allow`) refuses
everything.

**Default allowlist** (`DEFAULT_ALLOWLIST` in `src/egress/mod.rs`):

- Claude: `anthropic.com`, `*.anthropic.com`, `claude.ai`, `*.claude.ai`, `claude.com`, `*.claude.com`
- Codex: `openai.com`, `*.openai.com`, `chatgpt.com`, `*.chatgpt.com`
- git hosts: `github.com`, `*.github.com`, `*.githubusercontent.com`, `gitlab.com`, `*.gitlab.com`,
  `bitbucket.org`, `*.bitbucket.org`, `codeberg.org`
- package registries: `registry.npmjs.org`, `registry.yarnpkg.com`, `repo.yarnpkg.com`, `pypi.org`,
  `files.pythonhosted.org`, `crates.io`, `*.crates.io`, `proxy.golang.org`, `sum.golang.org`,
  `rubygems.org`, `*.rubygems.org`, `repo.maven.apache.org`, `repo1.maven.org`,
  `plugins.gradle.org`, `services.gradle.org`, `api.nuget.org`, `repo.packagist.org`

An allowed git host is still a way out for data (a push to another repository, a gist): the
allowlist narrows the destinations, it does not judge what is sent there. The same holds for a
package registry (publishing a package). `CONNECT` and SOCKS5 tunnels are checked by the host they
name; the TLS name inside is not read, so a host on a shared CDN can front for another one. For a
strict session use `includeDefaults: false` with only the hosts it needs.

**The proxy** (`src/egress/`) runs inside the daemon, one per session, from `session.start` (and
again after a daemon restart for sessions that are not exited) until the session exits or is
removed. One listener speaks three protocols, told apart by the first byte: HTTP `CONNECT`
(TLS tunnels), plain-HTTP forwarding of absolute-form `http://` requests (rewritten to origin form,
`Proxy-*` headers dropped, `Host` replaced by the checked target, `Connection: close`) and SOCKS5 `CONNECT` without authentication
(`BIND` / `UDP ASSOCIATE` → reply `0x07`). A connection gets through only when

1. the host is a domain on the allowlist (IP literals never match, so `socks5://` clients that
   resolve themselves are refused: use `socks5h://`), and
2. every address the proxy resolves for it is public. Refused (IPv4 and IPv6): unspecified,
   loopback, private (RFC 1918, `fc00::/7`, `fec0::/10`), link-local (`169.254/16`, `fe80::/10`),
   cloud metadata (`169.254.169.254`, `fd00:ec2::254`, Alibaba's `100.100.100.200`),
   carrier-grade NAT (`100.64/10`, tailnets), multicast, documentation, benchmarking and reserved
   ranges, and IPv4 addresses inside IPv6 (`::ffff:a.b.c.d`, `::a.b.c.d`, NAT64 `64:ff9b::/96`,
   6to4 `2002::/16`, Teredo). One forbidden answer refuses the host. The session's own MCP origins
   are the one exception (below).

The proxy connects to exactly the address it checked and never resolves twice, so DNS rebinding
cannot swap in a private address after the check. Name resolution uses the system resolver, so
`/etc/hosts` entries are checked the same way. Limits: 30 s to send the request, 10 s to resolve,
15 s per connect attempt, 256 concurrent connections per session, a 64 KiB request head.

**Plain HTTP** is one request per client connection: the request goes upstream with `Connection:
close`, and the final response head is rewritten to `Connection: close` too (its `Connection`,
`Keep-Alive` and `Proxy-Connection` headers are dropped; `1xx` heads pass unchanged, everything
after `101` is copied as it is). Without that, a server that answers `keep-alive` anyway (Node's
SSE responses, e.g. the MCP SDK) made the client send its next request in proxy form on the same
connection straight to the upstream (PLQ-560).

**MCP origins (PLQ-560, capability `egress-mcp`).** Hive5's own tools reach an agent over HTTP MCP
(`agent.mcpServers`, §11.4): a device run uses the
server's URL, which may be a LAN or tailnet address. Neither is on the allowlist and both are
"private", so the request names them:

```ts
network: { mode: 'proxy', allow?, includeDefaults?, mcpOrigins?: string[] }  // e.g. ['http://127.0.0.1:8787']
```

- An entry is an origin `http(s)://host[:port]` (no path, query, userinfo; at most 8; the port
  defaults to 80 / 443) and must be the origin of an `http` / `sse` URL in the same request's
  `agent.mcpServers`; otherwise `-32602`. Only in mode `proxy`; terminals (no MCP servers) cannot
  pin anything. The origins come from the trusted client (hive-server, the runner), never from the
  agent, which cannot reach the daemon socket.
- The proxy lets exactly that `host:port` through without an allowlist entry (an IP literal too),
  and its addresses may be **loopback, private or carrier-grade NAT** (the server itself, a LAN, a
  tailnet). Everything else stays refused: another port of the same host, metadata (Alibaba's
  `100.100.100.200` counts as metadata now, not CGNAT), link-local, unspecified, multicast and the
  reserved ranges.
- A loopback origin on `NO_PROXY` (`localhost`, `127.0.0.1`, `::1`) is not sent to the proxy by
  clients, so the sandboxes open exactly that address: under bwrap the egress bridge listens on it
  inside the sandbox's own loopback (§9.8), under Seatbelt the profile allows its port (§9.10).
  Without a sandbox the session reaches it directly, as before.
- What the origin gives the agent: the Hive5 MCP endpoint it was configured with, with the run
  token it already has, and the other routes of the same server (as in `direct` mode). The run
  token only authorizes `/mcp/run` for that run (§11.4).
- A daemon without the capability ignores the field (serde drops unknown fields), so hive-server
  checks the capability first (`agents/runner.ts`, D55): for an explicit restriction it sends the
  PLQ-555 policy (tools reachable only outside a sandbox), for the default restriction it keeps the
  direct network and says so in the transcript.

**Listeners.** Every proxy listens on a unix socket `<exchange dir>/egress.sock` (`srun/<id>`;
mode `0600`, or `0660` with the session uid's group; a short
path as for `permission.sock` when `sun_path` is too small). A session **without bwrap** shares
the host network namespace and `HTTP(S)_PROXY` / `ALL_PROXY` need a `host:port` that the CLIs
(Claude Code, Codex, git, npm, curl, pip) understand, so its proxy also listens on an ephemeral
loopback TCP port. A **bwrap** session (Linux) gets no TCP listener: it has its own network
namespace and reaches the unix socket through the egress bridge (§9.8).

**Session environment.** A `proxy` session gets `HTTP_PROXY`, `HTTPS_PROXY`, `http_proxy`,
`https_proxy` = `http://127.0.0.1:<port>`, `ALL_PROXY`, `all_proxy` = `socks5h://127.0.0.1:<port>`
and `NO_PROXY`, `no_proxy` = `localhost,127.0.0.1,::1`, where `<port>` is the loopback listener,
or `3128` (the bridge inside the sandbox) under bwrap. These replace the daemon's own proxy
variables and any in the request's `env` (a corporate upstream proxy is not chained yet). After a
daemon restart the new port replaces the old one; if the proxy cannot start again the session keeps
the old, closed port, so its requests fail instead of going out directly.

**Refusals** are logged (session, host, port, reason) and, on agent sessions, emitted as
`agent.event {turn, event: {type: "thinking", text: "Network: blocked a connection to
<host>:<port> (<reason>)."}}`, once per distinct host, port and reason (at most 64 per session).
The event never carries the path, query, headers or credentials of the request. The client gets
`403 Forbidden` (HTTP) or reply `0x02` (SOCKS5); an unreachable host gets `502` / `0x04`.

**Boundary or policy.** Under bwrap the proxy is a **boundary** (PLQ-551, §9.8): the session has
no host network, so a process that opens its own sockets (ssh, database drivers, a hostile script)
reaches nothing, and tools that ignore the proxy variables fail. Under **Seatbelt** (macOS,
PLQ-553, §9.10) the profile allows outgoing connections only to the proxy's loopback port, so the
proxy is a boundary there too. **Without a sandbox** (Windows, Linux without user namespaces, macOS
without `sandbox: 'seatbelt'`, Codex sessions on macOS, `sandbox: none`) the proxy is enforced only
for programs that honour the proxy variables: such a process still reaches the network directly,
so `proxy` mode stays a policy for cooperative tools there. That is why a `proxy` session does not
start without a sandbox unless `required: false` or `sandbox: none` says so (D156); Codex on macOS
brings its own sandbox and starts. There is no TLS interception and no credential injection (D53: a
separate decision).

### 9.8 Sandbox network, egress bridge and seccomp (PLQ-551, D53)

Capability `sandbox-network`; `features` contains `seccomp` when the filter loads on this machine
(probed at startup with a trivial sandbox).

**No host network in `proxy` mode.** A bwrap session in network mode `proxy` (and, as before,
`none` / `false`) runs without `--share-net`: `--unshare-all` gives it its own network namespace,
in which bwrap brings up only `lo`. The default `direct` mode keeps `--share-net` and is unchanged.

**Egress bridge.** The proxy's unix socket (§9.7) is bind-mounted at
`/run/hive5-core/egress.sock`, and the session's program is started through the hive5-core binary
itself (no new dependency such as socat):

```
bwrap … --bind <exchange dir>/egress.sock /run/hive5-core/egress.sock … -- \
  hive5-core egress-bridge --socket /run/hive5-core/egress.sock --listen 127.0.0.1:3128 -- claude …
```

`egress-bridge` binds `127.0.0.1:3128` inside the namespace (the port is private to the session,
so the fixed number never collides), starts the program with the same stdio and environment and
exits with its status (128 + signal when it was killed). Every accepted connection is copied byte
for byte to the unix socket (one thread per direction, at most 256 at a time), so HTTP `CONNECT`,
plain HTTP and SOCKS5 all work; the allowlist and the address checks stay in the daemon's proxy.
The session's proxy variables point at `127.0.0.1:3128`. A `proxy` session whose proxy is not
running (it could not start again after a daemon restart) gets no bridge and therefore no network
at all: it fails closed.

**MCP forwards (PLQ-560).** For every MCP origin on `NO_PROXY` (§9.7) the bridge gets
`--forward <listen>=<host:port>` and also listens on that address inside the sandbox
(`127.0.0.1:<port>`, `[::1]:<port>`, both for `localhost`); every connection to it starts with
`CONNECT <host:port>` to the same egress socket and is copied after the proxy's `200`, so the
proxy's check (exactly the pinned origin) stays the only gate. A refused tunnel closes the client
connection; a forward that cannot listen is reported on stderr and skipped. When an origin uses
port 3128, the proxy listener moves to the next free port (3129 …) and the proxy variables follow.
Checked with a real daemon, bubblewrap 0.11.1, Claude Code 2.1.334 and Codex CLI 0.171: both
call `mcp__hive__*` tools on `127.0.0.1` (forward) and on a tailnet address (proxy); another
loopback port and another port of the tailnet host stay unreachable. Name resolution inside the sandbox has no server to talk to; the proxy
resolves for its clients (`socks5h://`, `CONNECT host:port`).

**Seccomp filter.** Every bwrap session on Linux x86_64 / aarch64 gets a seccomp filter
(`src/seccomp.rs`, a hand-assembled classic BPF program: no libseccomp, no new dependency). The
daemon never loads it itself: the spawn runs `hive5-core sandbox-exec --seccomp <profile> -- bwrap
…`, which writes the program into a pipe and `exec`s bwrap with `--seccomp <fd>`; bwrap installs it
on the sandboxed command after its own setup, and every child inherits it (`no_new_privs`). A
helper instead of an inherited fd because the daemon is multi-threaded (an inheritable fd would
leak into other children) and portable-pty closes every fd above stderr before it starts a
terminal. The filter

- refuses another ABI as a whole (i386 `int 0x80` and x32 on x86_64, arm32 compat on aarch64),
  so blocked calls cannot be reached through a second system call table;
- answers `EPERM` for: `ptrace`, `process_vm_readv` / `process_vm_writev`, `pidfd_getfd`, `bpf`,
  `perf_event_open`, `userfaultfd`, `io_uring_setup` / `_enter` / `_register`, `kexec_load`,
  `kexec_file_load`, `reboot`, `init_module`, `finit_module`, `delete_module`, `keyctl`,
  `add_key`, `request_key`, `acct`, `swapon`, `swapoff`, `quotactl`, `open_by_handle_at`,
  `name_to_handle_at`, `settimeofday`, `clock_settime`, `clock_adjtime`, `syslog`, `vhangup`,
  `lookup_dcookie` (x86_64 also `iopl`, `ioperm`, `uselib`);
- in the **`strict`** profile (Claude sessions, terminals) also `mount`, `umount2`, `pivot_root`,
  `chroot` and the new mount API (`open_tree`, `move_mount`, `fsopen`, `fsconfig`, `fsmount`,
  `fspick`, `mount_setattr`);
- answers `EAFNOSUPPORT` for `socket` / `socketpair` with an address family other than
  `AF_UNIX`, `AF_INET`, `AF_INET6` and `AF_NETLINK` with protocol `NETLINK_ROUTE`. Route netlink
  stays because `getifaddrs` needs it: Node's `os.networkInterfaces()` throws without it (Vite,
  webpack and Next.js dev servers call it) and glibc's `getaddrinfo(AI_ADDRCONFIG)` uses it;
  changing addresses or routes needs `CAP_NET_ADMIN`, which the session does not have. Netfilter,
  audit, xfrm, generic netlink, packet, raw-socket families and the rest are refused.

Namespace creation (`unshare`, `clone` flags) is not filtered: nested sandboxes need it, and what
a new user namespace would unlock (mounts in `strict`, netfilter netlink, BPF, keyrings) stays
blocked by the inherited filter.

**Codex inside the sandbox (nested user namespaces).** Codex runs every command in its own
bubblewrap sandbox, which needs `unshare(CLONE_NEWUSER)`, `mount`, `pivot_root` and a
`NETLINK_ROUTE` socket. Nested user namespaces work inside ours (checked with `codex sandbox`,
Codex CLI 0.171, bubblewrap 0.11.1, Linux 7.0, Ubuntu with
`kernel.apparmor_restrict_unprivileged_userns=1`: the inner sandbox starts, its filesystem is
read-only as Codex intends), but only without the mount block: under `strict` it fails with
"bwrap: Failed to make / slave: Operation not permitted". Codex sessions therefore get the
**`nested`** profile (everything above except the mount family). Hive5 does not switch Codex's own
sandbox off, because it is what keeps Codex's commands read-only or workspace-write
(`permission_policy`, D32, D33). Where nested user namespaces are not available (a lower
`user.max_user_namespaces`, a stricter AppArmor profile for the inner bwrap), Codex's commands
fail with the inner bwrap's error, which the turn shows like any failed command (seen with the
`strict` profile above; the other causes were not reproduced); the session itself still runs
inside ours. Claude Code's own optional bash sandbox (`sandbox.enabled` in the user's settings) is
also bubblewrap and fails under `strict` in the same way; Hive5 does not enable it.

**Fallbacks.** No filter for the architecture, or the startup probe fails (a kernel without
seccomp filters): bwrap sessions run without one, the daemon logs a warning and `features` lacks
`seccomp`. No bwrap at all: §9.4 (`sandbox_unavailable` notice or `isolation_unavailable`); a
`proxy` session then keeps the loopback TCP listener and the proxy is a policy only (§9.7).

**Not covered.** The filter is a deny list, not an allow list; it narrows the kernel surface, it
does not remove it. Unix sockets are allowed (the permission relay and the egress bridge use them);
a socket the sandbox can see is limited by the binds, not by the filter. Direct mode keeps the host
network.

### 9.9 Production server: coordinate runners (PLQ-556, D53)

**The server runs no agents (D60, PLQ-568; the old runtime removed by D146, PLQ-593).** The
organization server never runs an agent session or a model call for a person; each runs on a runner the
run's payer owns (the desktop sidecar or their VPS, §10), with that runner's sandbox (§9.4, §9.8, §9.10,
§10.6). A device runs only its owner's runs. Event, schedule and webhook starts run on the author's
runner and only with a working sandbox and the network restriction. A self-hosted install pairs its own
host as one person's runner (`runner.sh` as a systemd unit outside Docker, where bubblewrap, seccomp and
delegated cgroups work; `docs/SELF-HOSTING.md`).

`hive-server` **coordinates**: it keeps the database, the run pages, approvals, chat and the
`/ws/runner` hub, and hands agent turns to runners. The container image has no `hive5-core`, bubblewrap
or provider CLI. A run or a choice that names `server` is blocked with "Hand off..." / choose a device
(`runnerBlockedError('server_disabled')`, `test/server-runtime-off.test.ts`). Old server runs stay
readable with what their session got (`agent_runs.sandbox`, `none` = the "No sandbox" chip on the run
page). `HIVE_LEGACY_SERVER_RUNTIME` has no effect; the server logs one warning when it is set.

**Why not in the container (user namespaces, investigated for PLQ-556).** bwrap needs unprivileged user
namespaces for the session uids. Measured on Docker 29 (Ubuntu host with
`kernel.apparmor_restrict_unprivileged_userns=1`) with the `hive-server` image, running
`bwrap --unshare-all --ro-bind / / --proc /proc --dev /dev true` as root and as a session-like uid
with `no_new_privs` in a throwaway container:

| container options | result |
|---|---|
| default (docker seccomp + `docker-default` AppArmor) | `No permissions to create new namespace` (root and uid) |
| `seccomp=unconfined` | the namespace is created, then `Failed to make / slave: Permission denied` (AppArmor denies the mount) |
| `apparmor=unconfined` | `No permissions to create new namespace` (seccomp denies `unshare` / `clone` with namespace flags) |
| `seccomp=unconfined` + `apparmor=unconfined` | works for root and the uid without `--proc`; with `--proc /proc`: `Can't mount proc` (docker's masked `/proc` paths) |
| the above + `systempaths=unconfined` | works, including `--proc /proc` |

So bwrap in the container needs **three** relaxations at once: a seccomp profile that allows the
namespace syscalls (Docker's default profile allows them only with `CAP_SYS_ADMIN`; a custom
profile would be a copy of Docker's default with `clone`, `clone3`, `unshare`, `setns`, `mount`,
`umount2` and `pivot_root` allowed; not tested, the table used `unconfined`), an AppArmor profile with `userns` and mount rules (a custom
one must be loaded on the host with `apparmor_parser` by its administrator; otherwise
`apparmor=unconfined`) and `systempaths=unconfined` (unmasks `/proc/kcore`, `/proc/sys` and the
other paths Docker hides). Each of them applies to the whole container, including hive-server
itself and the root daemon, which hold the database password and the session secret. **We do not
ship this** (no change to the compose files): it widens the confinement of the most sensitive
process to sandbox the agents next to it, the AppArmor part cannot be done from compose alone, and
D53 already moves agent execution to runners.

### 9.10 Seatbelt on macOS (PLQ-553, D53)

Capability `seatbelt` (the daemon understands `isolation.sandbox: 'seatbelt'`); `features`
contains `seatbelt` when `/usr/bin/sandbox-exec` applies a trivial profile at startup (macOS only;
never looked up in `PATH`). `session.isolation.sandbox` and `server.status` → `isolation.sandbox`
say `seatbelt`.

**Status.** Written and unit-tested on Linux (profile generation, `cargo check` for
`aarch64-apple-darwin`); **not yet run on a Mac**. `auto` keeps meaning bubblewrap only; Seatbelt is
used when asked for: `sandbox: 'seatbelt'` in the request, `isolation.sandbox: "seatbelt"` in
`config.json`, `hive5-core run --sandbox seatbelt`, `HIVE5_CORE_SANDBOX=seatbelt` for a
standalone daemon, and (PLQ-554) **every desktop runner job on macOS** by default (§10.6). Unavailable
(another OS, no `sandbox-exec`) + `required: false` → the session runs without it and gets
`agent.event {thinking: "Sandbox unavailable: the session runs without Seatbelt."}` (runner jobs:
the runner's own notice, §10.6); `required: true` → `-32005 isolation_unavailable`.

**Startup probe applies the real profiles** (PLQ-554). Because the profile has not been run on
every macOS version, the probe does not stop at a trivial `(allow default)` profile: it applies the
generated profile in each shape a session can get (`direct` with the keychain, `proxy` with and
without a port, `none`) to `/usr/bin/true`. If `sandbox-exec` refuses any of them (an operation or
filter an older or newer macOS does not know), Seatbelt counts as unavailable: `features` lacks
`seatbelt`, `server.status` says `none`, and runs go on **without** the sandbox and say why ("the
Hive5 Seatbelt profile does not load on this macOS version (…)") instead of failing every run. A
profile that loads but denies something an agent needs at run time (the keychain login, a tool in
the home) is not caught by the probe: that run fails or the agent reports a missing file, and the
owner can add the path or switch the device's sandbox off (§10.6).

**Spawn.** `sandbox-exec -p <profile> -D<KEY>=<path> … -- <program> …` (`src/seatbelt.rs`). The
profile is generated per spawn; every path reaches it as a `-D` parameter (`(subpath (param
"WRITE_0"))`), never as profile text, so a path cannot add a rule. Paths are resolved first
(`/var` → `/private/var`), because Seatbelt matches resolved paths. Run-as sessions (§9.3) switch
the uid before `sandbox-exec` runs; rlimits apply as before (no cgroups on macOS, §9.5).

**The profile** (`(deny default)`, then):

| what | rule |
|---|---|
| processes | `process-exec`, `process-fork`; `signal` and `process-info*` only for processes of the same sandbox; `sysctl-read`, POSIX semaphores and shared memory, `pseudo-tty`, ioctl on `/dev/tty` and `/dev/ptmx` |
| terminals | read, write and ioctl on `/dev/ttysN` only for the session's own terminal (a terminal session: the daemon opens the pty first and passes its exact name) and for ptys the session opens itself, which macOS marks with the `com.apple.sandbox.pty` extension. The user's other terminals cannot be read, written or driven (PLQ-886) |
| reads | everything is readable (`/System`, `/usr`, `/Library`, `/opt/homebrew`, `/Applications` …: the macOS counterpart of bwrap's read-only system binds), **except file contents and directory listings below** `/Users` (every home and `/Users/Shared`), `/Volumes` (external and network volumes), the shared temp folders `/private/tmp`, `/private/var/tmp` and `/private/var/folders` (PLQ-886; bwrap gives a session its own `/tmp`), the session's `HOME` and the daemon's state dir (other sessions' `session.json`). Inside those, the session's own paths below stay readable. File metadata (`stat`) stays allowed so that paths resolve; names and sizes are not secret here, contents are |
| read-only inside them | the program's directory and its resolved target's directory (e.g. `~/.local/bin`, `~/.local/share/claude/versions`), the hive5-core binary's directory |
| read-write | `cwd`, `writablePaths`, the binds of §9.4 (the exchange dir's `hooks/` folder, the writable entries of the config folder, D163) and the session's own temp folder (PLQ-760): a short daemon-owned `0700` folder `<short-socket dir>/t/<12-char id>` (for example `/tmp/hive5-core-<uid>/t/<id>`) so that unix socket paths inside it still fit `sun_path`, or `srun/<id>/tmp` for a run-as session (`0770` with the session uid's group; there long socket paths may not fit). `TMPDIR`, `TMP`, `TEMP` and `CLAUDE_CODE_TMPDIR` point at it (Claude Code ignores `TMPDIR`, uses `/tmp/claude-<uid>` and does not start when it cannot open it, PLQ-986), `TMPPREFIX` at `<tmp>/zsh` (zsh here-documents) and `CLANG_MODULE_CACHE_PATH` at `<tmp>/clang-module-cache`. The user's shared temp folders (`/private/tmp`, the per-user `/private/var/folders/…`, whose `C` cache dir is what `confstr` users such as clang fall back to) are neither writable nor readable: they hold other programs' sockets and files (tmux, the launchd ssh-agent); tools that ignore these variables fail there instead of writing outside the session. The folder is removed with the session: it is walked by descriptor (`openat` with `O_NOFOLLOW`, never following a link), folders owned by the session's uid are reopened to `0700` through the opened descriptor (on Linux a locked `0000` folder is reopened through its `O_PATH` handle; elsewhere it is never changed by name and is left for removal to report), and on macOS file flags are cleared only on regular files owned by that uid with a single hard link, checked again on the opened descriptor (same device and inode); other systems never open a file of the tree. The walk holds one descriptor per level, goes at most 64 levels deep and stops when descriptors run out; failures are logged. A config entry that is a link, or lies behind a link in its last component, is not made writable under Seatbelt (Seatbelt follows links): a default entry is left out with a warning, an explicit `claudeConfigDir` / `codexHome` fails the start. A file entry such as `~/.claude/.credentials.json` also covers its own sibling names `<entry>.<suffix>` without a `/` (`.credentials.json.tmp.*`, `.lock`), because the CLI rewrites it through a sibling; never other names that merely start with it. A file entry is an existing regular file or the credentials file (marked by the driver while it is missing); every other entry, a missing folder included, covers only itself and what lies below it (PLQ-753). Plus `/dev/null`, `/dev/tty`, `/dev/ptmx`, `/dev/fd/*`, `/dev/dtracehelper` |
| unix sockets | connect only to the session's own sockets, each named exactly (`literal`: the permission socket, the egress socket, both passed by the daemon, never taken from a bind the agent could redirect); connect, bind and accept inside the session's own temp folder. Never a rule over the read-write folders, so the user's tmux, ssh-agent or Docker socket stays out of reach in every network mode (PLQ-760) |
| network `direct` | outgoing to any IP host and port (`remote ip "*:*"`), binding and accepting on IP (`local ip "*:*"`), and name resolution through `/private/var/run/mDNSResponder`; not `network*`, so no other unix socket |
| network `proxy` | outgoing only to `localhost:<port>` of the session's egress proxy (§9.7: its loopback TCP listener; Seatbelt sessions do not need the bwrap bridge) and, PLQ-560, to `localhost:<port>` of each MCP origin on `NO_PROXY` (Hive5's tools on `127.0.0.1`; other MCP origins go through the proxy). No DNS service: the proxy resolves. A proxy that is not running (no port) leaves no network at all (fails closed), MCP ports included |
| network `none` / `false` | nothing outgoing |
| loopback servers | in `proxy` and `none`, binding and accepting on `localhost:*` stays allowed (dev servers), but connecting to them does not (only the proxy port and the MCP ports): unlike bwrap, macOS has no private loopback, and `localhost` holds the user's other services |
| mach services | user / group lookup (opendirectoryd), logging, preferences (cfprefsd), notifications, `dirhelper`, FSEvents, power assertions, certificate trust (`trustd`), SystemConfiguration, fonts; with a network also `networkd` and `ocspd`, in `direct` also `dnssd`. Deliberately **not**: LaunchServices (`open` would start apps outside the sandbox), Apple Events (scripting other apps), the pasteboard, the window server, TCC, `nsurlsessiond` (downloads done by a daemon outside the sandbox) |

**Claude Code and the Keychain.** On macOS Claude Code keeps its login in the login keychain
(item "Claude Code-credentials", written and read through `/usr/bin/security`); whether that
also holds with `CLAUDE_CONFIG_DIR` set is one of the checks on a Mac. Claude sessions therefore get the keychain: read-write
`~/Library/Keychains`, read `~/Library/Preferences/com.apple.security.plist`, and the mach services
`com.apple.SecurityServer` and `com.apple.securityd.xpc`. The security agent (the password prompt)
is **not** reachable: an item whose access list does not already allow the caller cannot be
unlocked from inside the sandbox, so other keychain items stay closed unless their access list
trusts `/usr/bin/security` or every application. As on Linux, the agent can read its own provider
login (D53: credential injection is a separate decision). Terminal sessions get no keychain.

**Codex keeps its own Seatbelt.** Codex runs every command in its own Seatbelt sandbox
(`sandbox-exec`, `read-only` / `workspace-write` per permission mode, §6.7), and a process that is
already sandboxed cannot apply another Seatbelt profile (`sandbox_apply: Operation not
permitted`): wrapping Codex in ours would break every command it runs, and switching Codex's
sandbox off would give its commands the session's network in `read_only` / `ask_first`, where
Codex's own policy gives them none (D32, D33: never wider). A Codex session that asks for Seatbelt
therefore **is not wrapped**: it reports `sandbox: none` and gets `agent.event {thinking:
"Sandbox: Codex runs its commands in its own Seatbelt sandbox …"}`; with `required: true` it is
refused (`-32005 isolation_unavailable`). What protects a Codex session on macOS is Codex's
sandbox: writes only in the workspace (and `CODEX_HOME`), network for commands only in `full`;
reads are confined except in `full` (D204, §6.7), and in `proxy` mode the proxy is a policy for Codex itself (§9.7). Claude
Code's own optional bash sandbox (`sandbox.enabled`) is Seatbelt as well and cannot run inside
ours; Hive5 does not enable it.

**What a session does not see** (also the list for the UI, §10.6): the rest of the home (other
repositories, `~/.ssh`, `~/.aws`, `~/.gitconfig`, shell rc files, browser profiles in
`~/Library`), other users' homes, external volumes. Tools installed in the home (nvm, pyenv,
`~/.cargo/bin` beyond the program itself) are not readable either; install them system wide
(Homebrew) or add their directory explicitly. Terminals start the user's shell without its rc files.

**Not covered.** Seatbelt is a deny-by-default profile, but the kernel and the allowed mach
services are shared with the host; `sandbox-exec` is marked deprecated by Apple (still used by
Apple's own tools, Codex and Claude Code's sandbox). File metadata of the home stays visible. Names in
the shared temp folders stay visible to `stat`, their contents do not. `/Library` stays readable.
No CPU or memory limits (no cgroups on macOS, rlimits only).

---

## 10. Runner mode (device / headless): `/ws/runner` protocol v2

Types: `packages/contracts/src/runner-protocol.ts`, `runner-jobs.ts`, `runner-pairing.ts` (`RunnerServerMessage`, `runnerClientMessageSchema`,
`RunnerJob` v2 fields, pairing schemas, `RUNNER_PROTOCOL_VERSION = 2`,
`RUNNER_RESUME_GRACE_MS`). Both sides announce `protocol` in their hello and refuse anything below
`RUNNER_PROTOCOL_MIN_VERSION = 2` (`RUNNER_PROTOCOL_MIN` in `src/runner/mod.rs`); a missing `protocol`
counts as 1. The first release (v0.1.0) already speaks 2, so no released version is refused (D147).

- **Old device, new server:** the server sends `error {code: "protocol_outdated"}`, closes with
  4426 and the reason "... update the Hive5 app", and gives the device no runs. The core runner stops
  on 4426 (state `offline`, the reason in `lastError`) until it is configured or started again.
- **Old server, new device:** the core runner sends no hello, stays `offline` with "... update the
  Hive5 server" in `lastError`, and tries again about every 30 s. Its recorded runs are kept.

### 10.1 Configuration

`<state>/runner.json`: `{ server, deviceId, name, projects: { <projectId>: "/abs/repo/path" },
repos: { <repoId>: "/abs/repo/path" }, maxConcurrentRuns (default 2), cloneRoot (absolute folder
for `repo.clone`, default `~/Hive5`, §19), enabled }`; the device token lives in `runner.token` (0600);
desktop: written through `runner.configure` (the Tauri side may additionally keep it in the OS
keychain and pass it on start). `runner.status` returns `CoreRunnerInfo` (state
`disabled|connecting|online|offline|unauthorized|revoked`, lastError, activeRuns, projects, repos,
maxConcurrentRuns: the limit in force, default 2, clamped to 1…64; absent from daemons before it was
added). `runner.configure {maxConcurrentRuns}` stores a new limit and reconnects (like a changed
mapping); runs still going keep running, and a `run.start` past the limit is `run.rejected {busy}`. The server
queues a workflow, automation or task run instead of sending it past the limit, and puts it back in
its queue on `busy` (D99); the protocol is unchanged.

**Transport and token binding (D165).** The daemon, `hive5-core pair` and `hive5-core runner` accept
`http://` / `ws://` only for a loopback, private or tailnet host (the rule of the desktop's VPS
installer: private, link-local and `100.64.0.0/10` addresses, single-label names, `.ts.net`,
`.local`, `.internal`, `.lan`, `.home.arpa`). `--insecure` accepts another address and is remembered
for that origin only (`insecureOrigin`). `tokenOrigin` records the server origin (scheme, host, port)
the device token was paired with; the token is never sent to another origin, so another server
address needs a new pairing. A `runner.json` without `tokenOrigin` counts as paired with its `server`.
A refused address shows in `lastError` of `runner.status`. Pairing requests do not follow redirects.

**The owner sets the limit from Hive5 (PLQ-679, D103).** Both sides announce runner feature
`max_runs_config` (daemon capability `runner-max-runs`). The device owner changes "Agents at once"
of a remote device in Settings → Devices (`PUT /api/runners/devices/:id/max-runs
{maxConcurrentRuns: 1…64}`, owner only, admins see it read-only); the server forwards it as
`config.max_runs {requestId, maxConcurrentRuns}` and stores nothing itself: `runner.json` on the
device stays the only source of the value. The runner clamps the value to 1…64, writes
`maxConcurrentRuns` into `runner.json` (re-read from disk, so other fields stay as they are),
applies it at once without reconnecting (the next `run.start` is admitted against the new limit;
runs already going keep running) and answers `config.max_runs.result {requestId,
maxConcurrentRuns}` with the value in force, or `{requestId, error}` when it could not save it
(then nothing changes). The server takes the answer as the device's new limit (for D99, and in
`Device.maxConcurrentRuns`). An offline device or a runner without the feature shows the last value
it reported, read-only, with a hint (start the device / update the runner).

**Repository paths (PLQ-455, D36).** A project has 0..N repositories (`project_repos`), so the
device maps a local path per **repository**: `repos { <repoId>: path }`, set with
`runner.configure {repos}` (merged like `projects`; `null` removes one; paths must be existing
absolute directories and are stored canonical) or `hive5-core runner --repo <repoId>=<path>`.
`projects { <projectId>: path }` stays as the fallback for the project's **primary** repository
(the one repository a project had before D36), so existing mappings keep working. The primary
repository can change later, so the fallback is refused (`no_project_mapping`) when the project
path's `origin` (read from `.git/config`) is a GitHub repository other than `job.repo.githubRepo`. The runner
announces feature `repo_paths`; the server routes the repository (run → task → board default →
the project's only repository, never a guess) and puts it into `job.repo {id, projectId, slug,
name, githubRepo, defaultBranch, primary}`. It refuses to send a job for a non-primary repository
to a device without `repo_paths` (that device would use the project path, i.e. the primary
repository's working copy).

**Egress allowlist (PLQ-555, PLQ-560).** The runner announces features `egress_proxy` and
`egress_mcp`. A job of an org or project that restricts agent networking carries `job.network
{mode: 'proxy', allow, includeDefaults, mcpOrigins}` (the org's allowlist with the project's
override, and the origin of `job.mcp.url`), which the runner passes as the session's
`isolation.network` (§9.7); everything else in `isolation` stays the daemon default. What the
server sends depends on the device (`agents/run/backends/device.ts`, `dispatch`):

| device | explicit restriction (an admin saved it, or a project switched it on) | default restriction (the org never saved its settings, D55) |
|---|---|---|
| `egress_proxy` + `egress_mcp` | `network` with `mcpOrigins` | the same |
| `egress_proxy` only (PLQ-555 builds) | `network` without `mcpOrigins`; the exact host of `job.mcp.url` joins `allow` when it is a domain (Hive5 tools work when the server has a public name) | no `network`: direct network, and the transcript says why |
| neither | the run fails with "update the Hive5 app" (an older runner would ignore the field and run unrestricted) | no `network`, as above |

### 10.2 Pairing

- **Desktop (one click)**: the logged-in web UI calls `POST /api/runners/devices {name, os}`
  (existing), receives `{device, token}` and hands the token to the local daemon
  (`platform.core.configureRunner({server, deviceToken, projects, repos})` → Tauri command →
  `runner.configure`). Nothing to type.
- **Headless** (`hive5-core pair --server URL`): device-code flow, schemas in contracts:
  1. `POST /api/runners/pairings {name, os, runnerVersion}` (no auth, rate limited) →
     `{pairingId, userCode "KQ7M-4XPD", verificationUrl, pollToken, intervalSeconds, expiresAt}`
     (10 min). The CLI prints `Approve in Hive5: <verificationUrl>` and the code (PLQ-586; `runner.sh` without a token says the same before it).
     When the server has no public address (`--url` / `HIVE_BASE_URL`) the link is a loopback one; the CLI then
     puts the path on the `--server` address the user gave, unless that is loopback too. Any other link is kept (PLQ-592).
  2. The user opens the URL (Settings → Devices → "Pair device", code pre-filled)
     and approves: `POST /api/runners/pairings/approve {userCode, name?, useAsMyDevice?}` (session
     auth) → device registered for that user/org, owned by the approver, `runner.pairing.decided`
     event. The approve screen shows the name, system, runner version, requesting address and time;
     a code that came in a link must be retyped from the machine's screen.
  3. The CLI polls `POST /api/runners/pairings/:pairingId/poll {pollToken}` →
     `pending | approved {device, token} (once) | denied | expired`, stores the token, enables the runner.
- **Headless with a one-time pairing token** (PLQ-506, D48; a VPS installed with
  `https://hive5.run/runner.sh`, later Settings → Devices → "Add VPS"): nobody has to confirm a code.
  1. An org admin mints a token: `POST /api/runners/pairing-tokens {name?, ttlMinutes? (1-60,
     default 15), useAsMyDevice? (default false)}` (session auth, role admin) →
     `{id, token: "hive_rpt_…", scope: "runner", expiresAt, …}`; the token is shown once, only its
     HMAC is stored, `runner.pairing_token.created` is audited. `GET /api/runners/pairing-tokens`
     lists the recent ones (no secrets), `DELETE /api/runners/pairing-tokens/:id` revokes an unused one.
  2. The machine runs `hive5-core pair --server URL [--name N] --token-file -|FILE
     [--project ID=/path]… [--repo ID=/path]…` (or `HIVE5_PAIRING_TOKEN` in the environment; never a
     command-line value): `POST /api/runners/pairing-tokens/redeem {name, os, runnerVersion}` with
     `Authorization: Bearer hive_rpt_…` (no session, 10/min per address). The first redeem wins
     atomically and gets `{device, token}`; the device belongs to the admin who minted the token, in
     that org, named after the token's `name` (else the host name), `myDevice` from the token.
     Unknown, used, expired or revoked tokens, and tokens whose creator is no longer an admin, all
     get the same `401` (the CLI exits with 4). `runner.device.paired` is audited with
     `via: "pairing_token"`.
  3. The CLI stores the device token in `runner.token` (0600), enables the runner and stores the
     mappings. `hive5-core runner --no-start [--project …] [--repo …]` changes the mappings later
     without starting the daemon (for a service manager that runs `daemon --foreground --runner`).
- **The server's own host, claimed by the first admin** (PLQ-590, D64 2b, extends D48): `server.sh`
  installs the runner unpaired with a host secret (`hive_host_…`, only on the host, 0600; the
  server's `.env` has its SHA-256). Until it is paired, the systemd unit runs
  `/usr/local/lib/hive5/hive5-host-claim` (written by `runner.sh --host-secret-stdin`) instead of
  the daemon: it polls `POST /api/runners/host/poll {name, os, runnerVersion}` with
  `Authorization: Bearer hive_host_…` (sent in curl's config on stdin). When the first admin
  clicks "Run my agents on this host", the server mints a one-time pairing token for them
  (`useAsMyDevice`) and the next poll returns it once; the helper redeems it with
  `hive5-core pair --token-file -` (the flow above), deletes the secret and `exec`s
  `hive5-core daemon --foreground --runner`. `410` (removed in Hive5) deletes the secret and exits
  4 (no restart). No change to `hive5-core` itself.

### 10.3 Session mapping

| server → device | runner action |
|---|---|
| `hello {deviceId, protocol, features, contractRevision?, capabilities?}` | refuse a `protocol` below 2 (§10); then send own hello. `contractRevision` (PLQ-421) is compared with `SERVER_CONTRACT_REVISION` (1): another value is logged as a warning, a missing one as info, never a reason to disconnect |
| `run.start {job}` | validate; resolve cwd: `job.cwdSource === 'claude_session'` (feature `claude_sessions`, §18) → the folder the Claude Code conversation `job.resumeSessionId` was started in, read from its own session file (`run.rejected {invalid_job}` when it is gone; `busy` when another run works there; never a worktree), else `job.repo` (feature `repo_paths`, PLQ-455) → `repos[job.repo.id]`, for the primary repository (`job.repo.primary`) falling back to `projects[job.project.id]` unless that path's GitHub `origin` is another repository than `job.repo.githubRepo`, else `run.rejected {no_project_mapping, "No local path for the repository <name>. Set it in the Hive5 app (Device → Projects)"}` (a non-primary repository never borrows the project path), else (no `job.repo`) `job.project.id` → `projects[...]` (git repo, must exist), else if `job.workspace === 'none'` → `<state>/scratch/<agentId>`, else `run.rejected {no_project_mapping, "No local path for the project <name>: set it in the Hive5 app (Device → Projects)"}`. Busy (≥ maxConcurrentRuns) → `run.rejected {busy}`. Duplicate `idempotencyKey`/runId → `run.rejected {duplicate}` (or resume if alive). Download `job.attachments` (`GET <server><url>` with `Authorization: Bearer <device token>`, verify `sha256`) into `<state>/downloads/<runId>/`. Then `session.start {kind:'agent', cwd, labels {hive.runId, hive.agentId, hive.orgId, hive.userId, hive.source:'runner'}, idempotencyKey: job.idempotencyKey ?? runId (a run continued after a pause is a new execution with its own key, so it gets a new session instead of the first one's, which ended with its turn), agent: {prompt, attachments, systemPrompt, systemPromptMode, model, permissionMode, resume: job.resumeSessionId, maxTurns, mcpServers: {hive: {type:'http', url: job.mcp.url, headers: {Authorization: 'Bearer ' + job.mcp.token}}}, recoveryPrompt (only when the job has one)}, isolation: {sandbox, readablePaths, writablePaths (§10.6, PLQ-554), network: job.network (only when the job has one, feature `egress_proxy`; with `mcpOrigins` pinning the origin of `job.mcp.url`, feature `egress_mcp`, PLQ-560)}}` and send `run.accepted {sandbox}` (the session's notices: §10.6) |
| `run.start` with `job.resumeWindowMs` / `job.continuesRunId` (feature `resume_window`, PLQ-617) | `resumeWindowMs` (capped at 8 days): a parallel run's temporary worktree stays that long after the run ends instead of being removed (§10.3 "Resume window"). `continuesRunId`: a same-session continuation; when that run kept a worktree of the same mapped repository, the job works in it (no new worktree, no start snapshot) and the worktree becomes this run's |
| `run.start` with `job.allowedTools` (feature `allowed_tools`, PLQ-667) | the read-only Hive tools of the run (`mcp__hive__<name>` of every tool the server marks `readOnly`, e.g. `search_code`, `read_code`, `search_knowledge`), as on the server's own core backend. The runner passes the names that start with `mcp__hive__` as `agent.allowedTools` of the session and drops any other name, so a job can never allow a builtin or another MCP server's tool this way. In `read_only` they run instead of being denied ("Read-only mode"), in `ask_first` they run without asking; every other tool keeps its mode (§6). The server sends the field only to a runner that announces the feature (daemon capability `runner-allowed-tools`); an older runner gets the job without it and keeps denying Hive tools in `read_only` |
| `run.start` with `job.skills` (feature `run_skills`, D148) | `[{slug, description, entry, files: [{path, dataBase64}]}]`: the agent's Hive5 skills, written into the session's own folder and listed to the agent (§10.3 "Skills"). `[]` = the agent has skills but none is available now. The server sends the field only to a runner that announces the feature; without it the run starts without skills and says so |
| `run.start` with `job.environment` (feature `environments`, D182) | `{repoId, setup, start, port, healthPath, variables, browser}`: the project environment of the run (§20). The server sends the field only to a runner that announces the feature and only after the device owner allowed exactly these commands |
| `browser.check {requestId, runId, steps, viewports, record?}` (feature `browser`, D189; `record` only with `browser_recording`, D230) | one browser check of the run's application (§21). The device answers with `browser.screenshot {requestId, screenshot}` per picture, then one `browser.result {requestId, result}` or `{requestId, error: {code, message}}` |
| `command.check {requestId, cwd, commit, tree, network, repoId, setup, variables, commands: [{name, command}], sandbox}` (feature `command_checks`, D239) | run named commands on a clean copy of one version of a result (§23). The device answers with one `command.result {requestId, result}` or `{requestId, error: {code, message, output}}` |
| `preview.open {previewId, runId, expiresInMs}`, `preview.connect {previewId, connectionId}`, `preview.close {previewId}` (feature `preview`, D194) | a live preview of the run's application (§22). The device answers with `preview.opened {previewId, appPort}`, `preview.closed {previewId, reason}` and `preview.refused {previewId, connectionId}`; the bytes go over separate sockets |
| `run.release {runId}` (feature `resume_window`, PLQ-617) | "End": the ended run's window ends now: its kept worktree is saved on `refs/hive/runs/<runId>` and removed; nothing for a run that kept none |
| `run.steer {runId, text}` | `session.send {mode:'steer'}` |
| `run.interrupt {runId, reason}` | `session.interrupt` (turn ends `cancelled` → `run.done {cancelled}`) |
| `run.approval.decision {runId, requestId, decision, message}` | `session.approve {decidedBy:'hive-server'}` |
| `run.ack {runId, seq}` | drop outbox entries ≤ seq (whole acknowledged segments are deleted) |
| `run.resume {runId, action, lastSeq}` | `resume`: resend outbox entries with seq > lastSeq; `abandon`: kill the session, drop the outbox |
| `device.settings {integrations: {herdr: {export, import}}, herdr: {export, import}}` (feature `local_sessions`) | store in `runner.json` → `herdr`, apply (§17); `integrations.<tool>` wins, the top-level `herdr` is what servers older than PLQ-543 send (§17.9) |
| `local.read {requestId, sessionId, lines?}` (feature `local_sessions`) | `local.read.result {requestId, text \| error}`: recent text of a herdr pane (§17), or the screen of an Orca terminal for an `orca:` id (§17.9), or the end of a Rex block's text for a `rex:` id (§17.10) |
| `local.attach {attachId, sessionId, mode, cols, rows, keepSize?}` (feature `local_sessions_live`) | `herdr.attach` → `local.attach.result {attachId, flavor, cols, rows, resizable \| error, reason}`, then `local.output {attachId, seq, dataBase64}` (≤ 64 KiB each), `local.resized {attachId, cols, rows}`, `local.detached {attachId, reason}` (§17.8) |
| `local.input {attachId, data}` / `local.resize {attachId, cols, rows}` / `local.detach {attachId}` (feature `local_sessions_live`) | `herdr.input` (refused: `local.input.rejected {attachId, error, reason}`; an unknown view: `local.detached {reason: removed}`) / `herdr.resize` / `herdr.detach` |
| `claude.list {requestId, limit?}` (feature `claude_sessions`) | `claude.list.result {requestId, sessions \| error}`: the device's Claude Code CLI conversations (§18) |
| `claude.read {requestId, sessionId}` (feature `claude_sessions`) | `claude.read.result {requestId, transcript \| error}`: one conversation's bounded transcript (§18) |
| `runner.update {cancel?}` (feature `self_update`, only runners with the update helper, PLQ-995) | wait until no run is active, then ask the root helper to install the newest signed release; `cancel` only while waiting (docs/RUNNER-VPS.md) |
| `config.max_runs {requestId, maxConcurrentRuns}` (feature `max_runs_config`, PLQ-679, D103) | clamp to 1…64, store in `runner.json` → `maxConcurrentRuns`, apply to the next `run.start` without reconnecting, `config.max_runs.result {requestId, maxConcurrentRuns}` (the value in force) or `config.max_runs.result {requestId, error}` when it could not be saved (nothing changes) (§10.1) |
| `judge.start {requestId, provider, model?, system, prompt, timeoutMs}` (feature `judge`, PLQ-571) | `judge.result {requestId, text, model, truncated, durationMs}` or `judge.result {requestId, code, error}`: one tool-less model turn on the device user's login (§10.7) |
| `review.git {requestId, cwd, op, …}` (feature `result_snapshots`, PLQ-572) | `review.git.result {requestId, result \| error}`: a result review git operation in a mapped repository (§10.8) |
| `provider.login.start {loginId, provider}` / `provider.login.complete {loginId, code}` / `provider.login.cancel {loginId}` (feature `provider_login`, PLQ-589) | `provider.login.url {loginId, url, expiresAt}`, then one `provider.login.done {loginId, ok, code?, error?}`: the owner signs the device in to Claude from Hive5 (§10.10) |

| session event | device → server |
|---|---|
| `agent.event {event}` | `run.event {runId, seq, event}` (text deltas coalesced ≤ 50 ms) |
| `approval.requested {approval}` | `run.approval.request {runId, seq, requestId, tool, input, title, detail}` (the server creates the `AgentApproval`, emits `approval_request` itself and sets the run `blocked`) |
| session accepted in a mapped repository (feature `result_snapshots`) | `run.snapshot {runId, cwd, commit, head, branch}` right after `run.accepted` (§10.8) |
| connected, then every 15 minutes (feature `provider_status`) | `device.providers {providers: [{id, loggedIn, email?, plan?, error?}]}` (§10.9) |
| connected, then every 5 minutes (feature `provider_limits`) | `device.limits {provider, limits: {provider, windows: [{id, label, usedPercent, resetsAt}], fetchedAt, stale}}` (§10.9) |
| after the hello and on every change (feature `self_update`, PLQ-995) | `device.update {state: idle\|waiting\|updating\|failed, release, error}`; while `updating`, a `run.start` gets `run.rejected {busy}` |
| 2 s after the hello, then every 15 s (feature `host_metrics`, PLQ-789) | `device.metrics {metrics: {cpuPercent, cpuCount, memoryUsed, memoryTotal, diskUsed?, diskTotal?}}` (§10.9) |
| `agent.turn.finished` | `run.done {runId, seq, status (succeeded/failed/cancelled; interrupted → failed unless recovered), result, error, providerSessionId: claudeSessionId, usage, reason?: 'restart' (interrupted, not recovered; PLQ-436: the server waits for "Continue")}`; the session is then killed (state kept for the transcript) |

`job.provider = "codex"` starts the session with `agent.provider: "codex"` (§6.7) and the device
user's own Codex login (`~/.codex`); `job.resumeSessionId` is then a Codex thread id.

`seq` is **per run** (1, 2, …), independent of the daemon's global seq. The server ignores
messages with `seq ≤` the last one it stored for the run (idempotent replay).

Order on one connection: `run.accepted` (or `run.rejected`) comes before every other message of
that run. Session events that arrive while the session is still being started are held and sent
after `run.accepted`, in their order (PLQ-519). A duplicate `run.start` for a run that is still
starting gets no second `run.accepted`. After a reconnect the runner does not repeat
`run.accepted`; `run.resume` resends only the outbox (seq'd messages).

**Parallel runs (PLQ-611).** Two runs never edit one working copy at once: a job whose mapped
repository already has an active run gets its own temporary worktree,
`git worktree add --detach <state>/worktrees/<runId> HEAD` (a directory that is no git repository
answers `run.rejected {busy}`). When the run ends (after `run.done` and the session kill, or when its
start fails) the runner first keeps what the worktree holds on the hidden ref
`refs/hive/runs/<runId>` of the shared repository: the worktree written into a temporary index
(uncommitted and untracked files, .gitignore honoured, the same plumbing and hardening as §10.8)
committed with the worktree's HEAD as parent, so commits the agent made on the detached HEAD stay
reachable too. Nothing is written when nothing would be lost (the worktree equals its HEAD and a
branch, tag or remote-tracking ref contains that HEAD). Only then is the worktree removed
(`git worktree remove --force`). When the state cannot be saved, the worktree stays on disk and a
warning names it. The person recovers the work with `git checkout refs/hive/runs/<runId> -- .` or
`git switch -c <branch> refs/hive/runs/<runId>`; the ref is kept until they delete it
(`git update-ref -d`). A parallel run has no start snapshot and no result review (§10.8): the
worktree outlives the run only for its resume window and `review.git` works in mapped repositories
only, so a review of a parallel run still needs its own design (PLQ-617 follow-up).

**Resume window (PLQ-617, D67 c1).** Both sides announce feature `resume_window` (daemon
capability `resume-window`). A job's `resumeWindowMs` (the payer's window: 1 h,
24 h or 7 days; capped at 8 days) keeps a parallel run's worktree after `run.done` instead of the
steps above: it is recorded in `runner/runs.json` (`kept: {<runId>: {projectPath, worktree,
untilMs}}`, survives a daemon restart). The session itself still ends with its turn; the provider
session (Claude: in the folder) is what a continuation resumes. A job with `continuesRunId` of a
run that kept a worktree of the same mapped repository works in that worktree, and the worktree
becomes the new run's (its own window starts when it ends). The window ends when its time is up
(checked every 5 s and at start), on `run.release {runId}` ("End"), and in both cases the
worktree is saved on `refs/hive/runs/<runId>` and removed as above. A run in the mapped repository
itself or in the scratch folder has nothing to keep: its folder stays anyway, and the server treats
its session as gone once the window ends. A job without `resumeWindowMs` keeps
nothing. The runner's worktrees directory (`<state>/worktrees`) is a
workspace root like the scratch folder, so a parallel run also starts when the state directory is
outside the configured roots.

**Skills (D148).** Both sides announce feature `run_skills`. The skills of a job
(`src/session_skills.rs`) are files inside the `run.start` message, not downloads: at most 2 MiB
together, 256 KiB a file, 64 files a skill, 50 skills. They are resolved when the job is sent, never
stored in the server's copy of the job, and not logged.

- **Where:** `<state>/srun/<sessionId>/skills/<slug>/`, in the session's exchange folder. It is
  outside every repository and worktree, so a skill never shows in `git status`, a start snapshot, a
  result review or a commit. The sandbox binds that folder read-only (§9.4). Without a sandbox the
  files are 0440, which stops an accident, not a process of the same user.
- **Untrusted:** a slug is lower-case letters, digits and `-`; every path segment must be a plain file
  name (no `..`, no leading dot, no absolute path, backslash, control character or Windows device
  name; at most 8 levels). A skill is checked as a whole before anything is written; folders are opened
  without following links and files are created new. A skill that breaks a rule or a limit is left out
  as a whole, the others stay, and the run says which one and why.
- **How the agent learns of them:** the runner, not the server, writes the "Skills" section, because
  only the device knows what was written and where. It lists each skill with its description and the
  absolute path of its instruction file; the agent opens it with its normal read tools. This is the
  same for Claude and Codex. The CLIs' native skill loading is not used: Claude Code applies
  `allowed-tools`, `hooks` and inline shell commands of a native skill, and a Hive5 skill may not grant
  anything.
- **Section and resume:** a new conversation gets the section at the end of the system prompt. A job with
  `resumeSessionId` gets it at the end of its message instead: Codex keeps the instructions of a resumed
  thread, and Claude Code (checked with 2.1.356) records the system prompt of a conversation and sends
  the record again on `--resume`, whatever `--append-system-prompt` says. The section then says that it
  replaces earlier lists, or that no skills are left.
- **Lifetime:** the files stay for the whole session, so an agent process that starts again (idle stop,
  daemon restart) finds them. They are removed when the session ends (`session.kill`) and with the
  session's folder. A continued run is a new session with its own files.

**Private conversations (PLQ-595, D11, D67 c1).** Both sides announce feature
`private_retention` (daemon capability `private-retention`). The server puts
`privateConversation: {channelId}` on a job from a DM or group DM (a channel it cannot check
counts as private). Such a run:

- without a project works in its conversation's own scratch folder,
  `<state>/scratch/private/<channelId>/<agentId>`, never in the agent's shared
  `<state>/scratch/<agentId>` that its other conversations and channel runs use. A conversation
  that began before (its Claude session file says it started in the shared folder) stays there, so
  `--resume` still finds it; that folder is not removed;
- is kept for its window even without a worktree: `kept: {<runId>: {…, private: true, sessionId,
  scratch}}` in `runner/runs.json`. When the window ends or on `run.release`, its worktree is saved
  and removed as above, its hive5-core session is removed (`session.kill {remove: true}`:
  `sessions/<id>/` with transcript and logs, `srun/<id>/`) and its private scratch folder is moved
  to `runner/trash/` and removed, unless an active run or another kept run of the conversation
  still uses that folder (the last one removes it). A same-session continuation that takes the
  worktree over removes the old session at once (it has its own). A run abandoned while it was
  starting whose runner stopped before the start finished hands its scratch folder to the next
  runner, which removes it within 5 s by the same rule; that hand-over lives only in memory, so a
  daemon restart in between leaves the folder (known gap);
- without a window (none asked) loses all of it right after
  `run.done`; an abandoned run (`run.resume {abandon}`) loses its session too.

Attachments (`downloads/<runId>`) go after every run as before. A result review never needs what
is removed: reviews work in mapped repositories only (§10.8), which are never removed, and "Revise"
starts a new session. Runs outside private conversations keep the retention of §8.2.

### 10.4 Reconnect & resume

- Outbox: every `run.*` message the runner sends with a seq is appended to
  `runner/outbox/<runId>.<n>.ndjson` before sending; `run.ack` drops it (below). The server acks at least
  every 50 messages / 1 s and always after `run.done`.
- Outbox layout and size (PLQ-759): a run's outbox is a series of segment files
  `runner/outbox/<runId>.<n>.ndjson` (a new one every 4 MiB; an outbox of an older version,
  `<runId>.ndjson`, is taken over as segment 0). `run.ack` deletes the segments whose entries are
  all acknowledged, so an ack costs at most a file deletion and nothing is rewritten. At most
  64 MiB of unacknowledged entries are queued per run (counted over the segments that still hold
  unacknowledged entries). Past that, `run.event` entries are no longer queued, except `status`,
  `done`, `error`, `approval_request`, `approval_auto`, `guard`, `usage`, `rate_limit` and
  `user_message`; `run.done` and every other message type are always queued. A dropped event is
  still sent live when the connection is up and no resend of that run is running; during a
  resend it is neither queued nor sent. The first dropped event of an episode is replaced by one
  `run.event {type: "thinking"}` notice (with that event's seq) saying events were dropped there,
  so a resumed transcript shows the gap with the existing event types (no protocol change); the
  episode ends with the first droppable event queued again below the limit (kept entries do not
  end it), and a restart inside an episode does not add a second notice. At startup the saved ack
  point of each run (`runs.json`) is applied to its outbox, so acknowledged segments are deleted
  and do not count toward the limit; a run's outbox is read from disk only for the runs listed
  there or once it is appended to, and a removed run is not read back by a resend still running. The resend reads the segments after the server's last seq (older segments
  are skipped by their last seq) in batches of at most 4 MiB on the blocking pool, and the startup
  catch-up takes each segment's last seq from its tail; when a resend ends while newer entries
  were queued, another resend round sends them. Removing a run deletes all its segments and any
  stray file of it.
- Disconnect: the runner keeps sessions running and buffers. Reconnect with exponential backoff
  (1 s → 30 s, ±20 % jitter). Close codes: `4401` unauthorized / `4403` revoked → state
  `unauthorized|revoked`, stop reconnecting, kill nothing (the user decides); `4409` replaced →
  stop (another instance runs with the same token); `1001` server shutdown → reconnect.
- Hello after reconnect carries `activeRuns: [{runId, lastSeq, finished}]`. The server answers
  each with `run.resume {action:'resume', lastSeq: <its last stored seq>}` while the run is still
  live on its side (within `RUNNER_RESUME_GRACE_MS` = 120 s of the disconnect, run not
  cancelled), else `abandon`. Runs the server still waits for but the runner did not list are
  failed by the server ("The device lost the run").
- Server side (runners hub v2): on socket close, device runs are **not** failed immediately; they
  get a grace timer. Steer/approval decisions arriving meanwhile are queued for the device.

### 10.5 Tools on the device

Hive5 tools (knowledge, tasks, chat, request_approval, app tools) reach the local Claude through
the remote MCP in `job.mcp` (`/mcp/run`, run token, §11.4). No server secrets go to the device;
GitHub access for coding on devices is the user's local git credentials.

---

### 10.6 Sandbox of runner jobs (PLQ-554, D53)

D53: the sandbox is **on by default on desktop runners**. For every `run.start` the runner builds
the session's `isolation` (`src/runner/sandbox.rs`):

| | |
|---|---|
| mode | `config.json` `isolation.sandbox` when set (a VPS runner's `auto`, or an explicit `none`), else the platform's: Linux `auto` (bubblewrap), macOS `seatbelt`, Windows none (WSL2 recommended) |
| `job.sandbox` (feature `sandbox_settings`) | `{enabled, readPaths, writePaths}` from the device's settings on the server (`runner_devices.sandbox`, owner only, Settings → Devices → Sandbox). Absent (an older server) = on, no extra paths. `enabled: false` = `sandbox: none` |
| extra paths | `~/…` expands to the daemon user's home. Each must be absolute, exist, not be `/` and not hold the state dir; read-write ones must be inside the workspace roots (the home on a desktop). A path that fails is **skipped** (the run still starts) and named in a notice; the rest become `readablePaths` / `writablePaths` (§9.4). Without a working sandbox they are not passed |
| `required` | **true** unless `config.json` says `isolation.required: false` (D156): a device whose sandbox does not work answers `run.rejected` with the reason and how to allow it. Allowed on purpose: `enabled: false` from the device settings, `isolation.sandbox: "none"` or `isolation.required: false` in `config.json`. Codex under Seatbelt carries no `required`, because it runs its commands in its own sandbox (§9.10) With an explicit `isolation.required: true` (what `runner.sh` writes) the switch in the device settings does not count: a job whose `sandbox.enabled` is `false` is `run.rejected {unsupported}` |
| `isolation.maxPermissionMode` | optional in `config.json`: `read_only`, `ask_first` or `full`; a job that asks for more is `run.rejected {unsupported}`. The server never writes `config.json`, so it cannot lift either limit. Everything else in a job (extra paths, `network`) and the device messages (provider login, local sessions) stays the server's choice: pairing a device trusts its server |

**Notices** (`agent.event {thinking}` right after `session.created`, in the run's transcript; they
replace the daemon's generic "Sandbox unavailable" line):

- on: `Sandbox on (bubblewrap|Seatbelt): the agent sees the project folder and its own agent
  settings[, plus N extra …]. The rest of your home directory (other repositories, ~/.ssh, cloud
  keys, browser data) and other users' files are hidden from it. If it needs a folder, add it in
  Settings → Devices → Sandbox.` (Codex under Seatbelt gets the daemon's Codex notice instead, §9.10);
- skipped extra paths with the reason (`does not exist on this device`, `outside the directories
  Hive5 Core may give write access to`, `holds the Hive5 Core state directory`, `lies inside the
  Hive5 Core state directory` …: a path that is, holds or lies inside the state directory is
  never added, §9.1);
- unavailable and allowed by `config.json`: `Sandbox unavailable: <reason>. The agent runs without a sandbox …` (Linux: how to
  install bubblewrap; macOS: the Seatbelt probe's reason, §9.10);
- Windows with `isolation.required: false`: `No sandbox on Windows … Hive5 recommends running agents in WSL2`;
- off: `Sandbox off: the owner switched it off for this device …`.

**Reporting.** The runner's hello carries `sandbox {kind: bwrap|seatbelt|none, reason}`: what a
job with the sandbox on gets on this device (the device row in Settings → Devices shows it as a
chip; amber is never used, D15). `run.accepted` carries `sandbox`: what the run's session actually
got (`session.isolation.sandbox`); the server stores it in `agent_runs.sandbox` and the run page
shows `Sandbox: Seatbelt` / `Sandbox: bubblewrap` or the warning chip "No sandbox". The agent
cannot tell a hidden file from a missing one (bwrap shows no such path, Seatbelt denies the read);
the notice at the start of the run is how the person learns why.

### 10.7 Judge jobs (PLQ-571, D60 f2)

The server does not call a model itself. A short model call made **for a person** (the channel
router's scoring, D18; the workflow draft, PLQ-528; the multi-review judge, D52) runs as a judge
job on an online device that **person owns** (the run's payer, D9; a device shared with them is
never used), on that device's own Claude Code login (`~/.claude` of the daemon user). The local
method `judge.run` (§5) runs the same job (`src/judge.rs`).

| | |
|---|---|
| request | `judge.start {requestId, provider: 'claude', model?, system, prompt, timeoutMs}`; `model` absent = the CLI's default model (the server sends the Claude plugin's cheapest model, else the alias `haiku`, for router and review scoring, and none for a workflow draft) |
| bounds | `system` ≤ 32 000 and `prompt` ≤ 200 000 characters (else `invalid`), `timeoutMs` clamped to 1 s … 5 min (default 45 s), answer cut at 100 000 characters (`truncated: true`), at most 4 judge jobs at once per daemon (else `busy`); a model name must look like a model id (no leading `-`) |
| process | `claude -p --verbose --output-format stream-json --input-format stream-json --max-turns 1 --tools "" --strict-mcp-config --mcp-config <empty> --setting-sources user --system-prompt-file <file> [--model m]` with the clean environment of §9.2, cwd = a fresh empty folder `<state>/judge/<id>` that is removed afterwards. The prompt goes in as one stream-json user message; stdin stays open until the turn's `result`, then the process is killed. No session, no journal entry, no transcript, no Hive5 MCP, no permission tool, no workspace; with no tools there is nothing to sandbox, so no bwrap / Seatbelt wrapper. A daemon running as root refuses (`unavailable`): a judge never runs as root |
| answer | the turn's `result` text (else the assistant text); `model` from the CLI's `system/init`. A failed turn: `code: failed` with the CLI's error text (the server maps "usage limit" / "not logged in" texts to the payer's `limit` / `no_account`, `payerBlockReason`) |
| codes | `invalid` (bounds, a malformed job), `unsupported` (a provider other than `claude`: Codex has no judge jobs yet), `busy`, `timeout` (the CLI was killed), `unavailable` (no `claude` binary, a root daemon), `failed`; an unknown code counts as `failed` |
| server side | `RunnersService.judge` (runners module) picks the payer's own online devices with feature `judge` that are marked "my device" (a device paired without that mark never gets a judge job), tries the next one on `busy` or a disconnect, and waits at most `timeoutMs` + 5 s; a disconnect or a cancelled caller ends the wait at once (the device stops its CLI at its own timeout). `agents.quickJudge` checks the payer's last known limit first (nothing is sent when it is used up) |
| offline | no online device of the payer: the router does not answer (decision log `payer_skipped`, "None of the author devices is online"), the workflow draft answers 409 `payer_no_device` ("connect a device", `details.reason`: `no_device` or `device_outdated`), the multi-review judge merges with its heuristic (D52) |

### 10.8 Result reviews of device runs (PLQ-572, D60 option i1; D28, D52, D57)

A device run's worktree stays on the device. The server keeps the result review (versions,
acceptance, commit, line comments, decision checkpoints) in its database; every git
operation of it runs on the device. Code leaves the device only as the bounded diff a review shows.
Both sides announce feature `result_snapshots`; without it on either side nothing below happens and a
device run has no review (as before). Feature `review_parent` (PLQ-748): the runner applies
`commitToBranch.parent` and answers with the parent it used; the server refuses to save an accepted
result on a device that does not announce it ("update Hive5 Core on this device") before it asks the
device to commit, so an older daemon never moves its branch onto unreviewed history.

**Start snapshot.** For a job whose working directory is a mapped repository itself (`repos` /
`projects` of runner.json; not a parallel run's temporary worktree (removed at the end of the run,
its state kept on `refs/hive/runs/<runId>` instead, §10.3), not an imported conversation's folder,
not `workspace: 'none'`) the runner snapshots the repository before it starts the session:
the worktree is written into a temporary index (`git add -A`, .gitignore honoured, `skip-worktree`
paths keep their HEAD content) and committed on `refs/hive/runs/<runId>` (a run continued after a
pause keeps the existing ref). Right after `run.accepted` it sends
`run.snapshot {runId, cwd, commit, head, branch}`. The server stores the run's worktree as
`device:<deviceId>:<cwd>` with `commit` as its start commit (`ResultReviews.beginDeviceRun`), and `cwd` as
the working directory of the current session for permission and stop rules (D149); only the run's own
device can report it. A failing snapshot only logs a warning (the run starts anyway).

**`review.git`** (server → device, answered off the event loop with
`review.git.result {requestId, result | error}`), `{requestId, cwd, op, …}`:

| op | fields | result |
|---|---|---|
| `snapshot` | | `{head, tree}` (objects only, nothing else is written) |
| `commit` | `tree, parent, message, ref` | `{sha}`: a commit pinned by the hidden `ref` |
| `updateRef` | `ref`, `sha` | `{}` |
| `deleteRef` | `ref` | `{}` |
| `branch` | | `{branch?}` (absent when HEAD is detached) |
| `tree` | `commit` | `{tree}` of a commit id, optionally followed by `^` (its parent) |
| `hasCommit` | `sha` | `{exists}` |
| `files` | `from, to` | `{files}` (`ResultFileChange`, at most 300) |
| `patches` | `from, to, paths [{path, oldPath?}]` (1–300) | `{patches [{path, patch \| null}]}`: a prefix of `paths` in order, at most 640 KiB of serialized patch text (the server's websocket takes 1 MiB a message); a file over 256 KiB has `patch: null` (too large). The server asks again for the rest, up to its 2 MB total |
| `commitToBranch` | `tree, message, parent?` | `{sha, branch, parent}`: the accepted version becomes the next commit of the checked-out branch, the index follows. With `parent` (a commit id, optionally followed by `^`; it must be an ancestor of `HEAD`, PLQ-747) the commit sits on that trusted point instead of `HEAD`, so commits nobody reviewed are not kept on the branch and never pushed. The answer names the `parent` it used; the server refuses the merge when it is missing (an older daemon) or is not the one it asked for |
| `push` | `branch, sha, githubRepo` | `{}`: the accepted commit `sha` (the server's `commitToBranch` answer) to `refs/heads/<branch>` of `https://github.com/<githubRepo>.git` (`owner/name` from the server's repository record), with the person's own git credentials (the server's GitHub token never goes to the device). Refused when the checked-out branch is another one or no longer points at `sha` ("the branch moved"), and for a `githubRepo` that is not an `owner/name` |
| `origin` | | `{url?}` without credentials (display only: the repository's config is the agent's to write) |

The runner refuses a `cwd` that is not one of its mapped repositories (compared canonical), refs
outside `refs/hive/runs|results|decisions/…`, and anything that is not a 40–64 hex sha where a sha
is expected. Repository configuration is the agent's to write, so no program the repository names
runs: `core.hooksPath=/dev/null`, `core.fsmonitor=false`, `commit.gpgSign=false` (and
`--no-gpg-sign`), `--no-ext-diff --no-textconv`. Git that reads or writes the working tree (the
snapshot's `add -A`, the index reset after `commitToBranch`, the checkout of a parallel run's
worktree) never reads the repository's configuration at all: it runs with a private `GIT_DIR` the
daemon creates exclusively under `<state>/review-push/` (removed afterwards; only daemon-written
config, the repository's `info/exclude` copied as data when it opens without following a symlink
as a regular file of at most 1 MiB),
`GIT_WORK_TREE=<cwd>`, `GIT_OBJECT_DIRECTORY=<common dir>/objects` and an explicit
`GIT_INDEX_FILE`, plus `core.attributesFile=/dev/null`. So no filter, hook or setting from the
repository's config, `include.path` / `includeIf` (also `gitdir:**/worktrees/**`), `config.worktree`
or `info/attributes` runs, whatever its name and however it changes during the operation; the
person's global and system config (git-lfs) still apply. A parallel run's worktree is added with
`--no-checkout` and filled with `read-tree -u --reset` in that environment. The index refresh after
`commitToBranch` (`reset -q` in that environment) therefore applies none of the repository's own
settings either (sparse checkout, skip-worktree handling, `core.autocrlf`). Plumbing that runs no
filter (`rev-parse`, `update-ref`, `commit-tree`, tree-to-tree `diff`) runs in the repository; as
defence in depth the repository's filter drivers are still switched off there (listed with
`--null`; a failed listing or more than 4096 drivers refuses the operation). Git's stdout and
stderr are read at the same time (stderr kept up to 64 KiB), and `core.safecrlf=false` keeps
line-ending warnings out.

`push` never reads a remote from the repository: a planted `origin` / `pushurl`, `url.*.insteadOf`,
`remote.*.receivepack`, `core.sshCommand` or credential helper there could run a program as the
daemon user (a local repository's hooks run under `git push` even with `-c core.hooksPath`) or send
the branch elsewhere. The target and the commit come from the server. The device pushes
`<sha>:refs/heads/<branch>` to the HTTPS GitHub URL from an empty bare repository it creates in its
private state directory (`<state>/review-push/push-<uuid>`, created exclusively, removed afterwards)
that borrows the objects (`objects/info/alternates`), with `--git-dir` given explicitly and only the
https and ssh transports allowed (`protocol.allow=never`). Only the person's global and system git
config apply: someone who pushes over SSH sets `url."git@github.com:".insteadOf https://github.com/`
there, and the push honours it. A repository that is not on GitHub is not pushed by the device: the
review says to push the branch by hand.

**Server side.** The device's answers are untrusted: the runners service checks each against
`deviceReviewResultSchemas[op]` (`packages/contracts/src/device-review.ts`: sha / path formats,
300 files, 256 KiB per patch, 640 KiB per page) and `ReviewGit` checks that patches come back for the
paths it asked, in order. Requests wait at most 120 s. An offline device (or one without the
feature) answers nothing: the review and its versions stay, its diff answers 503 with "The device
… is offline", line comments are not marked outdated, the live "File changes" panel says why. The
same daemon method `review.git` serves local clients (the desktop app), confined to the workspace
roots.

The device keeps the review's refs (`refs/hive/results/<reviewId>/base|v<N>`,
`refs/hive/decisions/<id>`) in its repository. Known gap: a device works in the mapped repository
itself, so device runs in the same repository share one open review until it is committed (server
runs get a worktree per task).

### 10.9 Provider logins of the device (PLQ-576, D60)

The server keeps no provider login (D60): agents and judge jobs run on the device's own login. So
the device tells the server whether its owner is signed in there. Both sides announce feature
`provider_status`; then the runner sends, right after the hello and every 15 minutes while
connected,

`device.providers {providers: [{id, loggedIn, email?, plan?, error?}]}`

with one entry per provider it can run (today `claude`, from `claude auth status --json` in the
daemon user's clean environment, §9.2; at most 20 s). `loggedIn: null` means the device could not
tell (the CLI is missing or did not answer; `error` says why). A daemon running as root serves
other uids (§9.3), has no login of its own and sends nothing. Nothing secret leaves the device:
the login state, the account email and the plan name. The local method `providers.report` (§4)
makes a connected runner send the report at once: the desktop app calls it right after "Log in to
Claude" on this computer finished (PLQ-587), so the server sees the new login without waiting up
to 15 minutes. Offline, nothing is sent until the next connection, which reports on its first tick.

The server stores the last report per device (`runner_devices.provider_logins`) and answers "has
an account" for a payer from it (`RunnersService.providerLogins`, `ProvidersService.status`): a
device of the payer that reports `loggedIn: true` counts, and so does a device that never reported
(a runner older than PLQ-576; it checks its own login when a run starts there). The report is
untrusted: it only decides whether a run is offered "Hand off…" up front instead of failing on the
device, and never grants anything.

**Plan limits (D129).** When both sides announce feature `provider_limits`, the runner also reads
the Claude plan limits on the device, right after the hello and every 5 minutes while connected,
and sends

`device.limits {provider: "claude", limits: {provider, windows: [{id, label, usedPercent, resetsAt}], fetchedAt, stale: false}}`

It runs `claude -p --input-format stream-json --output-format stream-json --verbose
--setting-sources ""` in the daemon user's clean environment (§9.2), writes the control requests
`initialize` and `get_usage` (`skip_behaviors: true`), and takes the `control_response` to
`get_usage`: the same data `/usage` shows, read from the claude.ai usage endpoint (`utilization`
0-100, `resets_at` ISO 8601). Windows: `five_hour`, `seven_day`, `seven_day_opus`,
`seven_day_sonnet`. It sends no prompt, so no model call is made and nothing is billed. At most
30 s; on an error, a missing CLI, an account without plan limits or a daemon running as root
nothing is sent. The local method `providers.limits` (§4) makes a connected runner read and send
at once. The server stores the reading as the device account's limits snapshot (the same one run
`rate_limit` events update), with a reading time per window. Like the logins report it is
untrusted and only feeds the meters and the limit checks that already use device run readings.

**Machine load (PLQ-789, D135).** When both sides announce feature `host_metrics`, the runner
reads the machine's CPU use (all cores, 0-100) and memory (bytes used and total, RAM only) 2 s after
the hello and every 15 s while connected, and sends

`device.metrics {metrics: {cpuPercent, cpuCount, memoryUsed, memoryTotal}}`

(`diskUsed` / `diskTotal` are optional in the schema; the runner does not send them yet). The
server keeps only the latest sample per connected device, in memory, and forgets it when the device
disconnects; nothing is stored in the database. `GET /api/runners/devices/load` lists the online
devices the caller may see (their own; all of the org for an admin) with the sample, or
`metrics: null` and `reportsMetrics: false` for a runner without the feature (shown as an unknown
load). The reading is untrusted: it is shown in the status bar and never decides anything.

### 10.10 Provider login from Hive5 (PLQ-589, D64 f1 step 4a, D60)

A device the person cannot easily reach with a terminal (a VPS, the server's own host) is signed in
to Claude from Hive5. The CLI runs **on the device, as the daemon user, in a pseudo terminal**; only
the sign-in URL and the code the person pastes from claude.ai pass through the server, and the
credentials the CLI saves stay on the device (D60). Both sides announce feature `provider_login`
(capability `provider-login` in the local `server.hello`). A device without it is
shown as "update Hive5 Core on this device" and keeps the terminal command
(`sudo -iu hive5 claude` on a host runner).

| step | server → device | device |
|---|---|---|
| start | `provider.login.start {loginId, provider: 'claude'}` | a login already running is cancelled (one at a time, it ends with `cancelled`). `claude auth login --claudeai` (fixed argv; the binary as for sessions, §9.2 environment plus `TERM`, `COLUMNS=500` so the URL is never wrapped, and `BROWSER` pointing at a script in `<state>/login/<id>/` that only records what the CLI wanted to open, so no browser opens on the device) runs in a PTY with cwd `<state>/login/<id>` (0700, removed afterwards). Once the CLI shows its "Paste code" prompt the manual sign-in URL (https, no credentials, never the CLI's localhost callback; the recorded `BROWSER` URL only as a fallback with the same checks) goes back as `provider.login.url {loginId, url, expiresAt}`. No URL within 30 s: `provider.login.done {code: no_link}` |
| complete | `provider.login.complete {loginId, code}` | the code (whitespace removed; a pasted callback URL `…?code=X&state=Y` becomes `X#Y`; at most 2048 characters, no control characters) is typed into the PTY. The CLI exits 0: `provider.login.done {ok: true}`, then `device.providers` (§10.9) at once. Otherwise `provider.login.done {ok: false, code: refused \| failed, error}` |
| cancel | `provider.login.cancel {loginId}` | the CLI's process group is killed: `provider.login.done {code: cancelled}` |

Bounds and codes: a login lives at most **10 minutes** (`expired`), the CLI has 90 s to confirm a
typed code (`refused`), a login ends with the runner connection (the server forgets it as well).
Codes: `invalid`, `unsupported` (a provider other than `claude`), `unavailable` (no `claude` binary;
a daemon running as root, which has no login of its own, §9.3), `no_link`, `not_waiting`,
`expired`, `refused`, `cancelled`, `failed`; an unknown code counts as `failed`. Error texts are
the CLI's last lines without any line that holds a URL or `state=`; neither the URL nor the code is
logged on the device or the server.

Server side (runners module): `POST /api/runners/devices/:id/provider-login {provider}` →
`{loginId, url, expiresAt}`, `POST …/provider-login/:loginId/complete {code}` → `{ok: true}` or 400
with `details.reason` (the code above, or `offline` / `outdated` / `timeout`), `DELETE
…/provider-login/:loginId`. Only the device's owner (not an admin), only an online device with the
feature, one login per device (a new start cancels the old one), rate limited. The device's URL is
untrusted: the server (and the web UI again) accepts only an https URL on `claude.ai`, `claude.com`
or `anthropic.com` (and their subdomains) without credentials or a port. Audited:
`runner.device.provider_login.started|completed|failed` (never the URL or the code). The device
list says per device `providerLogin: true | false | null` (supported / older hive5-core / offline).
UI: the host card (after the host connects) and Settings → Devices (each of the person's own
online devices other than this computer, which has its own button, PLQ-587).

## 11. Server integration

The server keeps the coordination side: the `/ws/runner` hub (§10), run tokens and `POST /mcp/run` for
device jobs (§11.4), and the run, approval and review records. Nothing needs a runtime on the server:

- **Judge job (PLQ-571, f2, §10.7):** a short tool-less model call (router judge D18, workflow draft
  PLQ-528, multi-review judge D52) runs on the payer's device. Without an online device the router does not answer, multi-review uses its
  heuristic, the draft asks for a device.
- **Result snapshots (PLQ-572, i1, §10.8):** the device snapshots the run's worktree (hidden refs) and sends a bounded diff (300 files, 2 MB) for result
  review (D28, D52, D57); commit and push after acceptance run on the device
  (`ResultReviews.beginDeviceRun`).

The server keeps no provider login and learns from the device whether its owner is signed in (§10.9,
PLQ-576). A device always uses its own user's login.

§11.1 to §11.3 described the server runtime (the daemon inside the `hive-server` container, the
`CoreRunner` and its re-attachment after a restart). It was off by default since PLQ-575 and is removed
by D146 (PLQ-593).

### 11.4 Run tokens and `/mcp/run`

The agents module issues `hive_run_<random>` tokens (`RUN_TOKEN_PREFIX`, HMAC stored, expire at
run end + 15 min, revoked on finish) and serves **`POST /mcp/run`** (streamable HTTP MCP, root
app): it resolves the token to the run and exposes exactly that run's tool set (hive tools +
installed app tools) with the acting user's permissions. Knowledge's `/mcp` (personal API tokens) stays unchanged. Device jobs get
`job.mcp = {url: <HIVE_BASE_URL>/mcp/run, token, expiresAt}`.

The token alone does not allow a tool with side effects (D195): the server runs such a call only with an unused
approval of the same tool and input, normally the one `run.approval.request` asked for just before, and decides it
itself (rules, level, then a person) when there is none. The daemon sends nothing extra for this, so every version is covered.

---

## 12. Desktop sidecar

- `tauri` `bundle.externalBin: ["binaries/hive5-core"]` in a **separate merge config**
  `apps/desktop/src-tauri/tauri.sidecar.conf.json`, passed with `--config` by
  `desktop:dev`/`desktop:build` and the release workflow. Bare `cargo check` of `src-tauri` keeps
  working without the binary.
- Binary names (Tauri convention): `apps/desktop/src-tauri/binaries/hive5-core-<target-triple>[.exe]`
  (`hive5-core-aarch64-apple-darwin`, `hive5-core-x86_64-apple-darwin`,
  `hive5-core-x86_64-unknown-linux-gnu`, `hive5-core-x86_64-pc-windows-msvc.exe` (universal macOS:
  `hive5-core-universal-apple-darwin` built with `lipo`). The directory is git-ignored.
- Version: the sidecar is built from `crates/hive5-core` at the desktop build's commit, so it has
  that commit's crate version. Because a running daemon with the same or a newer version is reused
  (below, and `process.rs` `take_over`), the crate's minor version is bumped with every protocol
  change. 0.1.0 is the first release (D90); from 0.1.1 the crate has the app's version (D142), and a protocol change is visible through features and capabilities, not the number. Headless runners get the same crate as static musl binaries from
  `packaging/core/release.sh` (`docs/RUNNER-VPS.md`, "Releasing hive5-core").
- `scripts/build-core-sidecar.ts [--target <triple>] [--debug]` (`npm run core:sidecar`, release by
  default; the desktop wrapper `apps/desktop/scripts/tauri.ts` does the same for `desktop:dev|build`): `cargo build --manifest-path
  crates/hive5-core/Cargo.toml --target <triple>` and copy into `binaries/` (host triple from
  `rustc -vV`). Root script `core:sidecar`.
- CI (`.github/workflows/release.yml`): `desktop-build` builds the sidecar for the target before the
  app and passes `--config src-tauri/tauri.sidecar.conf.json`; the `hive5-core-<triple>` archives go
  into the release for headless installs. **Do not build
  Linux desktop bundles on the production server**: CI only.
- Runtime (Rust side of the desktop, `src-tauri/src/core.rs`): on start resolve the sidecar path
  next to the main executable; if the socket answers `server.hello` with a version ≥ the bundled
  one, reuse it, else spawn `hive5-core daemon --runner` detached (it keeps running after the app
  quits: Settings → "Keep running in the background after closing the app", default on; off → `server.stop
  {drain:true}` on quit). One typed Tauri command per daemon method the UI uses (PLQ-423,
  `src-tauri/src/commands.rs`): `core_session_list|transcript|approve|attach|detach`,
  `core_terminal_start|input|resize`, `core_runner_status|configure|disable`,
  `core_herdr_status|configure`, `claude_login` (PLQ-587: runs the fixed argv `claude auth
  login` of the local Claude Code CLI, at most one at a time, 5 minutes at most, `claude_login_cancel`
  stops it; then `providers.report`); there is no generic passthrough, and the connection only sends
  the methods of `core::Method` (the allow-list). Errors reach the UI as the tagged
  `CommandError` (`kind`, daemon errors keep `code` and `reason`). An event channel `core://event`
  / `core://terminal-output` is forwarded from one subscription. The web app reaches it only via
  `platform.core` (browser: unavailable).
- Device settings UI (runners web module): pair this device, project → local path mapping (folder
  picker through the platform adapter), runner state, local sessions with status and
  attach/observe (xterm.js), approvals for local sessions.

---

## 13. Security summary

- Local only: unix socket 0600/0700 + peer-uid check; Windows pipe DACL (owner + SYSTEM),
  remote clients rejected, first-instance only; no TCP.
- A root daemon never runs a session as root; session state the uid could touch is never trusted
  (plan recomputed on load, `session.json` ownership checked); `PATH` is the daemon's.
- Sessions cannot approve their own tool calls (permission socket only asks).
- Children get an allowlisted environment; server secrets never reach sessions (and the server
  container's secrets are not even in the daemon container).
- `cwd`/attachments confined to workspace roots; optional per-user uid and bwrap sandbox on the
  server; rlimits.
- Runner: device token in a 0600 file (or keychain), outbound WSS (plain `ws://` only inside a private network, D165), server-side authorization
  as today (owner/shared users); run tokens are scoped to one run and expire,
  and a tool with side effects needs an approval on the server besides the token (D195).
- Approvals carry the full tool input for the human; deny is the default on any doubt (unknown
  approval, daemon restart, interrupt).

---

## 14. Testing

- Root / run-as: `tests/run_as.rs` runs the daemon as root with per-session uids (exchange dir,
  approvals through the permission socket as the uid, refusals, a tampered `session.json`); it is a
  no-op unless run as root; `scripts/core-root-test.sh` runs it in a container, CI with `sudo`.
- Windows: `scripts/core-windows-check.sh` type-checks the crate for `x86_64-pc-windows-gnu`; CI
  runs the unit tests (incl. a named-pipe round trip) on `windows-latest`.
- Rust: unit tests (framing, mapper with recorded stream-json fixtures, status machine,
  permission policy, env filter, path confinement, journal replay/gap, outbox) and integration
  tests that run the daemon against a **fake `claude`** script (emits stream-json, honours
  `--resume`, `control_request interrupt`, and calls the permission tool); `HIVE5_CORE_CLAUDE_PATH`
  / `config.claudePath` points to it. Runner tests against a tiny WS test server.
- TypeScript: `packages/hive5-core-client` tests run against `FakeCore` (same protocol,
  in-process). Server/desktop workstreams test `CoreRunner` and the v2 hub with `FakeCore`
  (`agentScript`, `restart()`, `dropConnections()`, `waitForEvent`). An optional conformance test
  runs the client suite against the real binary when `HIVE5_CORE_BIN` is set (skipped otherwise).
- `npm run typecheck`, `npm run build`, `npm test` stay green; `cargo test` in `crates/hive5-core`.

---

## 15. Workstreams & file ownership (parallel phase)

| workstream | owns | consumes |
|---|---|---|
| core | `crates/hive5-core/**` (incl. OpenRPC schema), `scripts/build-core-sidecar.ts` | this doc, `protocol.ts` |
| server side of runners | `apps/server/src/modules/{agents,runners}/**` | contracts runners v2 |
| desktop | `apps/desktop/**`, `apps/web/src/platform/**` (`platform.core`), `apps/web/src/modules/runners/**`, `.github/workflows/release.yml` | §12 |
| chat + search | `apps/server/src/modules/{chat,knowledge}/**`, matching web modules | `attachments.ts`, `search.ts` (`@fastify/multipart`, `@huggingface/transformers`) |
| A2A | new module `apps/server/src/modules/a2a/**` (migrations 850–869) + web module | `a2a.ts` (`@a2a-js/sdk`) |
| workflows + automations | `apps/server/src/modules/{workflows,automations}/**`, web modules | `needs_review`, idempotency keys, `AutomationPollTrigger` |

**Status:** the parallel phase is finished and integrated (the shared contract changes listed by the
workstreams are in `packages/contracts` / `@hive/plugin-sdk` now; `scripts/build-core-sidecar.ts`
exists). Historical note: `packages/contracts` was frozen during the parallel phase: a missing type is written down in the
module README and added afterwards. Optional service methods added for v2 (`ChatService.
readAttachment/searchMessages`, `WorkflowsService.reviewStep`) become required once
implemented.

---

## 16. Limits and later

- Terminals do not survive daemon restarts (no PTY fd hand-over yet; herdr does it, later).
- Windows: named-pipe transport (§2.4) and ConPTY terminals (portable-pty); the desktop build ships
  the sidecar. No run-as uid and no sandbox there (the daemon runs as the signed-in user); the
  end-to-end daemon tests (`tests/*.rs`, POSIX fake CLI) run on unix only.
- Device jobs resume an interrupted turn only when the server sends `RunnerJob.recoveryPrompt`
  (PLQ-436: Hive5 never does; runners before PLQ-436 still use their own default).
- Outbound TLS of the runner (WebSocket, attachment downloads, pairing) trusts the bundled webpki
  roots only (not the OS store / `SSL_CERT_FILE`): private CAs are rejected.
- Terminal sessions get bwrap and the env allowlist but not the run-as uid (portable-pty has no
  pre-exec hook).
- Providers: Claude Code and Codex (§6.7, PLQ-427). Other `job.provider` values →
  `run.rejected {unsupported}`; daemons without the `codex` feature reject Codex jobs the same way.
- Codex sessions: no guard hooks (`guards` is ignored), no `maxTurns`, no `settingSources` /
  `pluginDirs` (Hive5 skills reach Codex like Claude, §10.3 "Skills"); Codex's own sandbox restricts
  writes and network, not reads; on the server the run-as uid (§9.3) is what keeps other users'
  data out of reach, exactly as for Claude sessions.
- Multi-machine sessions (herdr "machines") are out of scope; devices talk to the server only.
- herdr integration gaps (what herdr would need) are listed in §17.6.

---

## 17. herdr integration (opt-in per device, both directions)

[herdr](https://herdr.dev) is a terminal workspace manager for coding agents (Rust, Apache-2.0,
`github.com/herdrdev/herdr`, researched at 0.9.5 / API protocol 22): a background server with
workspaces → tabs → panes (PTYs it owns), named sessions (`herdr session list|attach`), remote
attach over SSH, and per-pane agent state `idle | working | blocked | done | unknown`, detected
from the screen, or **reported by an integration** (`herdr pane report-agent`). PLQ-415: a user who
starts agents in Hive5 wants to see them in herdr, and the other way round. Hive5 stays the source
of truth for its runs (approvals, history, transcripts); herdr is another window on them.

**Two herdrs.** Since the Herdr desktop app (`Herdr.app`, `herdr-app` 0.1.x), herdr is split into
the window and **herdr core** (`hc`, the `herdr-core` daemon, ≥ 0.1.22, protocol generation 1),
which runs every terminal and agent; the app is one client of it. hc has none of the TUI's API
(`agent.list` → `unknown_method`) and lives elsewhere, so the first version of this integration
(written against the TUI only) found nothing on a machine running the app. `herdr.rs` now speaks
both and prefers hc (§17.7); §17.1–17.4 describe the TUI path, §17.7 the hc one.

**One adapter of several (PLQ-543, D54).** herdr is the first **external workspace**: the daemon
drives it through the `ExternalWorkspace` trait (`crates/hive5-core/src/workspace/`, §17.9), the
contracts and the device settings are keyed by tool, and other tools come in as further adapters,
each behind its own experimental feature, off by default: Orca since PLQ-544 (import; export and live view since PLQ-545, §17.9),
Rex since PLQ-547 (an experiment, §17.10).

### 17.1 What herdr offers (and what we use)

| herdr surface | used for |
|---|---|
| API socket `${XDG_CONFIG_HOME:-~/.config}/herdr/herdr.sock`, named sessions `…/sessions/<name>/herdr.sock`, `HERDR_SOCKET_PATH` override; NDJSON `{id, method, params}` → `{id, result}` / `{id, error: {code, message}}` | everything below (`crates/hive5-core/src/workspace/herdr.rs`, one short connection per call) |
| `workspace.list` / `workspace.create {label, cwd, focus}` | the "Hive5" workspace for exported sessions |
| `layout.apply {workspace_id \| tab_id, tab_label, focus, root: {type: "pane", label, cwd, command: argv, env}}` | open a tab whose pane runs `hive5-core attach <id> --control` (the only API that starts a pane on an argv) |
| pane env `HERDR_ENV=1`, `HERDR_PANE_ID`, `HERDR_BIN_PATH`, `HERDR_SOCKET_PATH` + `herdr pane report-agent <pane> --source --agent --state --seq [--message] [--agent-session-id] [-- resume argv]`, `pane release-agent` | state of an exported session in herdr's sidebar / `herdr agent list` / notifications (herdr's documented "Add Herdr support to your agent" protocol) |
| `agent.list` → `AgentInfo {pane_id, workspace_id, tab_id, agent, display_agent, title, terminal_title_stripped, cwd, foreground_cwd, agent_status, agent_session {source, value}, focused}` | import of herdr's agent sessions |
| `pane.read {pane_id, source: "recent", lines, strip_ansi}` → `{read: {text}}` | what Hive5 shows when you open an imported session |
| `herdr agent attach <pane>` | the hint Hive5 shows for answering an imported agent in a terminal |

Not used: `events.subscribe` (polling every 2 s keeps the daemon stateless towards herdr; the
event stream disconnects slow consumers and needs a resync anyway), `session.snapshot`, plugins,
remote machines.

### 17.2 Opt-in

Two switches per device in Settings → Devices (owner only): **"Show sessions in herdr"**
(`export`) and **"Show sessions from herdr"** (`import`). Stored on the server
(`runner_devices.integrations` → `herdr`, migration 811; before it the columns `herdr_export /
herdr_import` of migration 803), changed with `PATCH /api/runners/devices/:id {integrations: {herdr}}`
(or the older `{herdr}`), pushed to the device as `device.settings` after every hello and on
change, persisted by the device in `runner.json` → `herdr`. A device without the server (or for testing) can enable it in `config.json` → `herdr` or
with `hive5-core herdr set --export on --import on` (written to `runner.json`; the server's setting
replaces it on the next connect). Both off (the default): the herdr loop only sleeps: nothing is
discovered, no socket is opened. On but herdr absent: no tabs, no sessions, `herdr.status` says why.
Runner feature `local_sessions` (both hellos) gates every new message, so older servers and
runners never see them.

### 17.3 Hive5 → herdr (export)

- Every 2 s (`herdr::run`), the daemon lists its live sessions (agents and terminals, not exited;
  a session labelled `hive.herdr=off` is skipped) and, for each one not exported yet, opens a tab
  in the default herdr session's "Hive5" workspace (created with `focus: false` on first use; its
  initial shell tab is replaced by the first session's tab). Nothing steals focus.
- The tab's pane runs `<absolute hive5-core> attach <sessionId> --control` with
  `HIVE5_CORE_SOCKET` / `HIVE5_CORE_STATE_DIR` of the daemon. `attach`:
  - **terminal** sessions: the live PTY (screen snapshot + output); typing goes to the PTY when no
    other client controls it, otherwise it falls back to watching (`--force` takes over);
  - **agent** sessions (`claude -p --input-format stream-json` has no TTY): the transcript so far,
    then the live stream; a typed line is sent to the agent (`session.send`, steer), `/t` / `/n`
    allow / deny the oldest pending approval (`decidedBy: "herdr"`), `/stop` interrupts the turn,
    Ctrl-D detaches. Approvals answered here are the same approvals the web UI shows.
- Inside herdr (`HERDR_ENV=1`), `attach` reports the session's state on every change with
  `"$HERDR_BIN_PATH" pane report-agent "$HERDR_PANE_ID" --source hive5 --agent Hive5
  --state <working|blocked|idle> --seq <ms> --agent-session-id <sessionId>` (`blocked` carries the
  approval title as `--message`; Hive5 `done`/`error`/`idle` → `idle`, herdr derives its own `done`),
  fire-and-forget; on exit `pane release-agent` (with the highest seq). When `hive5-core` is on PATH
  the report also carries the resume argv `-- hive5-core attach <id> --control`, so a herdr restart
  reopens the pane (herdr requires a bare command name there).
- Export happens once per session per daemon lifetime: closing the tab in herdr is respected.
  After a daemon restart, panes whose `agent_session` is `{source: "hive5", value: <sessionId>}`
  count as exported (no duplicates).
- Runner sessions live as long as their run (§10.3 kills the session after `run.done`), so their
  tab ends with the run: `attach` exits on `session.exited` and releases the pane.

### 17.4 herdr → Hive5 (import)

- Every 2 s the daemon discovers herdr sockets (default + named sessions), calls `agent.list` on
  each and maps every agent pane (not our own exports) to a `LocalSession` (contracts):
  `id = herdr:<session>:<pane_id>`, `workspace` = the herdr session (repeated as `herdrSession`
  for servers older than PLQ-543), agent, title, cwd, status (herdr's), focused. A changed snapshot
  goes to the server as `local.sessions {source: "herdr", available, sessions, error}` (≤ 200).
- The server keeps the last snapshot per device **in memory** (it is live state; cleared when the
  device disconnects), emits `runner.local_sessions.changed` to the device owner, and serves
  `GET /api/runners/local-sessions` (the caller's own devices with the import on; a device shared
  with someone shares runs, not its owner's terminal) and
  `GET /api/runners/local-sessions/:deviceId/screen?sessionId=&lines=` (owner only, only ids the
  device reported) → `local.read` to the device → `pane.read` in herdr (8 s timeout).
- Web: Dashboard → "Agents working now" shows a **"In herdr · view only"** section (hidden
  until a device has the import on): title, agent, folder, state; opening one shows the pane's
  recent text (refreshing every 5 s while it works) and the command to answer in herdr
  (`herdr [--session <name>] agent attach <pane>`). Since PLQ-470 (D38, §17.8) opening one shows
  the pane **live** and the owner may take control and type into it; devices or servers without
  the live relay keep this preview. Hive5 still neither runs nor approves anything for herdr's
  agents on its own.
- Locally: `hive5-core herdr ls` / `herdr read <id>` / `herdr.sessions` (RPC) without the server.

### 17.5 Security

- herdr's socket has filesystem permissions only (same user). hive5-core talks to it as that user;
  nothing from herdr is executed. Imported text is shown as text.
- Exported panes run `hive5-core attach` against the daemon socket (same rules as any local client,
  §2.4). Approving from herdr is the same as approving from the CLI.
- Imported sessions (titles, folders, screen text) reach the server only with the owner's explicit
  "Show sessions from herdr" and are visible only to the owner.
- Live views and typing (§17.8): only ids the last import pass reported, only while the import is
  on (switching it off ends every view), only the device owner's authenticated session opens a
  view, types, resizes or receives its bytes; `observe` (the default) never types. Input is
  limited (16 KiB per message, 64 KiB / 200 messages per second per view on the device, 64 KiB/s
  and 1500 requests/min on the server). Take-over sessions are audited
  (`runner.herdr.control_started` / `control_ended` with counts, never the typed text). Hive5 never
  types on its own: every byte comes from a person's keyboard (D5).

### 17.6 Gaps: what herdr would need

- **No external / virtual panes**: herdr shows only PTYs it owns, so an exported session is a pane
  running our attach client, not a native herdr entry; closing the pane hides the session in
  herdr (it keeps running in Hive5). An API to register a session with a custom attach command
  would make this native.
- **Agent sessions have no TTY**: herdr's screen detection cannot read them, so state comes only
  from our reports, and typing goes through the attach client's line editor, not Claude Code's
  TUI.
- **Resume after a herdr restart** needs `hive5-core` on PATH (herdr accepts only a bare command
  name as resume argv); the desktop sidecar is inside the app bundle, so its panes are not
  restored, and the next export pass does not reopen them either (they count as exported until the
  daemon restarts).
- **`done` / "seen"** is per herdr client; Hive5's `session.ack` is not linked to herdr's seen state
  (no API to mark a pane seen from outside besides `pane focus`, which also moves focus).
- **herdr TUI has no pane byte stream**: its live view polls the visible screen (250 ms, repainted
  only when it changed) and keeps herdr's layout size (`pane.resize` moves splits, it does not set a
  size); typing uses `pane.send_text`. herdr core has a real stream (§17.8).
- **One size per hc terminal**: with control, the view's size becomes the terminal's size (hc's
  active-viewer rule, the same as two Herdr windows); the Herdr app takes it back when it is used.
- **Import is polling** (2 s); `events.subscribe` would give instant updates but needs a resync on
  `events_lost`.
- **Windows**: herdr's named pipe is not supported by `herdr.rs` (unix sockets only).
- **Remote herdr machines** (`herdr machine`) are not discovered; only the device's own herdr.
  (hc lists its added machines' terminals as `machine/t7`; those are imported like local ones.)
- **hc space name**: an hc terminal joins a Herdr app space by label only; the app names an unknown
  space after its first terminal's folder. Naming it "Hive5" would need the app's own commands
  (`space.rename` over `herdr-app.sock`), which are not used.

### 17.7 herdr core (`hc`, the Herdr app)

Checked against herdr-core 0.1.22 / Herdr.app 0.1.18 (`hc schema` = OpenRPC of the API).

| hc surface | used for |
|---|---|
| socket: `HC_SOCKET`, else `socket = "…"` in `${XDG_CONFIG_HOME:-~/.config}/herdr-core/config.toml`, else `${XDG_STATE_HOME:-~/.local/state}/herdr-core/<session>/<session>.sock` (session `default`, `HC_SESSION` picks another); `HC_TERMINAL_SOCKET` inside an hc terminal; `<session>.holder.*.sock` files are hc's internal holders, not the API | discovery: endpoint `hc` (default session) / `hc-<session>`, tried before the TUI's sockets |
| JSON-RPC 2.0, one message per line, numeric ids; errors `{code: -32xxx, message, data: {kind}}` | `SocketApi` with `Flavor::Core` |
| `hello {generation: 1}` → `{version, core, …}` (`unsupported_generation` for a newer protocol) | diagnostics: the version shown in `herdr.status` / Settings → Devices, retried every 30 s |
| `terminal.list` → `{terminals: [{address, state, status: {app, state, title?}, labels, cwd, foreground}], machines}` | import: live terminals with a `status` (agents; shells report none), not ours; `id = herdr:hc:<address>`, title = status title → `where` label → name |
| `terminal.read {terminal, lines}` → `{text}` | what Hive5 shows when you open an imported agent |
| `terminal.run {argv, cwd, env, labels, no_parent, no_notify, outlive_parent, rm}` | export: one terminal per session running `hive5-core attach <id> --control`, labels `hive5=1`, `hive5.session=<id>`, `herdr.space=sp4869766535…` (fixed id: the app shows every labelled terminal in that space, a tab each); `rm` drops it from hc when the session ends |
| `terminal.list {labels: {hive5: "1"}}` | after a daemon restart: sessions that already have a terminal count as exported |
| OSC 7501 on the program's own output: `ESC ] 7501 ; state=<idle\|working\|done\|blocked\|error>:app=hive5[:title=<base64>][:msg=<base64>][:kind=permission] BEL` | `attach` inside an hc terminal (`HC_TERMINAL_ID` set) reports the session's state; title/msg **must** be base64 (hc drops a report with a plain-text title); never written inside a half-written escape sequence or UTF-8 character of the PTY stream (`OutputGate`). Plus OSC 2 with the session name |
| `hc attach <address>` | the hint Hive5 shows for answering an imported agent in a terminal |

| `hello {framed: true}` + `terminal.attach {terminal, observe, history, cols, rows, resize_notifications}` (framed: `[channel u32 LE][kind u8][len u32 LE][payload]`; DATA 0, CREDIT 1, CLOSE 2, RESIZE 3) | live view of an imported agent and the person's typing (§17.8) |

Never used towards the user's hc: `terminal.send/keys/kill/interrupt`, `doc.*`, `server.*`,
`machine.*`: Hive5 lists and reads terminals, starts its own, and attaches to an imported one only
for a person's live view (keys only from that person, §17.8).

### 17.8 Live view and typing (PLQ-470, D38)

What herdr offers for input and live output (checked against herdr-core 0.1.22 source and `hc
schema`, a real throwaway hc on macOS, and herdr 0.9.5 docs / API schema protocol 22):

| | herdr core (`hc`, the Herdr app) | herdr TUI (≤ 0.9) |
|---|---|---|
| live output | `terminal.attach` on a framed connection: first paint (+ `history` lines), then the PTY bytes; flow control with CREDIT (256 KiB window); CLOSE `{reason}` when the program ends | none: `pane.read {source: visible, format: ansi}` (+ `revision`), polled |
| input | DATA frames on the stream = keys exactly as a terminal sends them (what the Herdr app does); `terminal.send` / `terminal.keys` exist but wait for ~3 s of quiet (made for agents, not typing) | `pane.send_text` (raw bytes into the PTY), `pane.send_keys` / `pane.send_input` (named keys) |
| resize | RESIZE frame from a non-observer (it becomes the terminal's size); observers get RESIZE when it changes | none for the PTY (`pane.resize` moves a split) |
| state | `status.state` (OSC 7501: working / blocked / idle / done) in `terminal.list` | `agent_status` in `agent.list` |
| events | `events.subscribe` (facts, not bytes) | `events.subscribe` (`pane.output_changed` without bytes) |

How Hive5 uses it (`crates/hive5-core/src/workspace/herdr_live.rs`):

- `herdr.attach {sessionId, mode: observe|control, cols, rows}` resolves the id against the last
  import snapshot (import on, id reported, endpoint discovered) and opens a backend task:
  hc → framed `terminal.attach` (`observe: true` for `observe`; every DATA is credited at once);
  TUI → `pane.read` every 250 ms with a full repaint when the screen changed. Result:
  `{attachmentId, sessionId, mode, flavor, cols, rows, resizable}` (hc: the terminal's size;
  `resizable` only for hc `control`). At most 8 live attachments per daemon.
- Output goes to the attaching RPC connection as `terminal.output` (coalesced ≤ 64 KiB) and the end
  as `session.detached {reason: exited | lost | removed | slow}`; the runner relays the same as
  `local.output` / `local.resized` / `local.detached` (§10.3). A closed connection / runner
  disconnect ends its attachments; switching the import off ends all (`removed`).
- `herdr.input` (control only, ≤ 16 KiB, rate-limited → `rate_limited`): hc DATA frame / TUI
  `pane.send_text`. `herdr.resize`: hc RESIZE (control only), ignored for the TUI.
- Size (D38): an hc `control` attachment reads the terminal's size first (`terminal.get`), attaches
  with the viewer's size, and when it ends (`herdr.detach`, the connection or runner gone, the
  server's lease expired (`local.detach`), the import switched off) sends RESIZE back to that size
  before CLOSE. `keepSize: true` (phones) attaches with the terminal's own size instead
  (`resizable: false`, nothing to restore, `herdr.resize` ignored).
- Server (`apps/server/src/modules/runners/live.ts`): `POST /api/runners/local-sessions/:id/live`
  (owner, import on, device with `local_sessions_live`, a reported session) → `local.attach`;
  `…/live/:attachId/input|resize|keepalive`, `DELETE …/live/:attachId`. Bytes go to the owner only
  (`runner.local_live.output|resized|detached`); a view without a keep-alive for 60 s ends
  (`expired`); a device that disconnects ends its views (`offline`).
- Web: Dashboard → "In herdr" opens `/herdr/<device>/<session>`: the xterm.js view used for Hive5
  terminals, "View only" by default, "Take over control" to type (quick keys Enter, Esc,
  Ctrl-C, ↑, ↓, Tab for phones); on a phone the view scales to the pane's full width and takes
  control with `keepSize`, unless "Fit terminal to screen" is on; state chips (`blocked` = amber "waiting for you") and a Notice
  Island entry "herdr: <agent> is waiting" that opens the view. Devices or servers without the relay keep
  the 5 s text preview with the `attach` command.
- The desktop webview does not reach these methods directly (D27: the Tauri allow-list stays
  without `herdr.*` live methods); it uses the same server relay as the browser.

---

### 17.9 External workspace adapters (PLQ-543, D54)

`crates/hive5-core/src/workspace/mod.rs` holds what every tool shares; `workspace/herdr.rs` and
`workspace/herdr_live.rs` are the herdr adapter (the old `hive5_core::herdr` paths are re-exported).

- **Trait `ExternalWorkspace`**: `id()` (`LocalSession.source`, the settings key and the
  experimental feature id), `probe()` (find the tool, handshake when due), `list()` (import),
  `can_export()` / `export(sessions)` / `exported_count()` (export: each Hive5 session once per
  daemon lifetime, never reopened after the person closed it), `read(id, lines)` (recent text of an
  imported session; the caller has checked the import is on and the id came from the last import)
  and `capabilities()` for the optional parts: `live` (a live view and a person's typing, herdr:
  §17.8; Orca and Rex: below, a polled screen through the shared `LiveHub::attach_polled`) and
  `handoff` (handing a task to the tool; a manual human action outside Hive5 billing,
  none yet). `workspace::pass` runs one tick: probe, import when on, export when on and there is a
  target; the error people see is the last one.
- **Shared types**: `IntegrationSettings {export, import}` (herdr: `HerdrSettings`),
  `LocalSession` (`id = <source>:<workspace>:<pane>`, `source`, `workspace`; herdr adds
  `herdrSession` for older servers), `ImportSnapshot`, `ExportCandidate` and `candidates(sessions,
  opt_out_label)` (alive sessions without `<label>=off`; herdr: `hive.herdr`).
- **Contracts** (`packages/contracts/src/local-sessions.ts`, `devices.ts`): `EXTERNAL_WORKSPACE_SOURCES` (`herdr`),
  `LocalSession.source` + `workspace` (`herdrSession` deprecated, still sent for herdr),
  `DeviceIntegrationSettings` keyed by tool (`Device.integrations`, `Device.herdr` kept),
  `device.settings {integrations, herdr}`, `local.sessions {source}`; `EXTERNAL_WORKSPACE_FEATURES`
  (`features.ts`) maps a tool to its experimental feature.
- **Server**: `runner_devices.integrations jsonb` (migration 811 moved `herdr_export /
  herdr_import` into `integrations.herdr` and dropped the columns); a tool whose feature is off for
  the device owner is pushed as off and its routes refuse (D46, D54). Since PLQ-544 the in-memory
  snapshot is kept **per device and per tool** (a `local.sessions` replaces only its own tool's
  snapshot; sessions of another tool inside it are dropped) and the routes take `source`:
  `GET /api/runners/local-sessions?source=herdr|orca` and
  `GET /api/runners/local-sessions/:id/screen?sessionId=&source=` (no `source` = herdr, for older
  clients); `runner.local_sessions.changed {deviceId, source}`. Live views take herdr, Rex
  (PLQ-547) and Orca (PLQ-545) sessions.
- **Wire compatibility**: an older device sends only `herdrSession` (the server fills
  `workspace`); an older server sends only `device.settings {herdr}` (the device reads it); the RPC
  methods (`herdr.*`) are unchanged, `herdr.sessions` gains `workspace`.

**Orca (PLQ-544 import, PLQ-545 export and live view, experimental feature `orca`).**
`workspace/orca.rs` is the second adapter, `workspace/orca_live.rs` its live view.
[Orca](https://github.com/stablyai/orca) (MIT) is a desktop "IDE for agents" (Electron) with a
headless runtime; its local socket protocol is undocumented, so the adapter runs the `orca` CLI,
and only these commands (recorded against Orca 1.4.269; the fake CLI of the tests,
`tests/fake_orca.sh`, answers with that output, scrubbed, from `tests/fixtures/orca/`):

| command | used for |
|---|---|
| `orca status --json` | probe: `result.runtime.reachable`, `appVersion` (the version shown in Hive5), `state` (why it does not answer: `not_running` …); again after 30 s while Orca answers, every pass while it does not |
| `orca agent list --json` | the agents: `kind` (`terminal` / `chat`), `agent`, `state` (`working`, `blocked`, `waiting`, `done`), `title`, `repo`, `hostId`, `paneKey` (`<tabId>:<leafId>` of its terminal) |
| `orca terminal list --json` | the terminals: `handle` (`term_<uuid>`), `tabId`, `leafId`, `worktreePath`, `title`, `agentIdentity`, `executionHostId`, `orphaned` |
| `orca terminal read --terminal <handle> --screen --json` | the preview and the live view: `result.terminal.tail` (the rendered screen, one string per row), `status` (`exited` ends a live view); `draft` (text typed into Orca's composer, not sent) is never shown |
| `orca worktree list --json` | export: the worktrees of this computer a terminal can open in (`path`, `hostId`, `isArchived`, `isBare`) |
| `orca terminal create --worktree=path:<worktree> --title=<title> --command=<attach line> --json` | export: one terminal per Hive5 session (PLQ-545) |
| `orca terminal send --terminal <handle> --text=<keys> --json` | live view: what a person typed (without `--enter` Orca writes the text verbatim, so Enter, Esc, Ctrl-C and arrows arrive as a terminal sends them) |

- **Finding the CLI**: `orcaPath` in `config.json`, else `orca` on `PATH`, else the launcher the
  Orca app installs, `~/.orca/cli/bin/orca` (or under `ORCA_USER_DATA_PATH`). Not found = "no
  sessions" with a reason, never an error loop.
- **Mapping**: an agent of `kind: terminal` on host `local` whose `paneKey` names a live,
  non-orphaned terminal becomes `LocalSession {id: "orca:local:<handle>", source: "orca",
  workspace: "local", paneId: <handle>, workspaceId: <repo>, tabId, agent, title, status, cwd:
  worktreePath}`; a terminal with `agentIdentity` that has not reported a state yet is listed as
  `unknown`. `waiting` (the turn is over, Orca waits for the next prompt) maps to `idle`; `blocked`
  (a permission prompt) stays `blocked` and is what the Notice Island shows. Chats (no terminal)
  and agents on other Orca hosts (paired or SSH) are not imported. At most 200.
- **Untrusted output, bounded calls**: every call runs without a shell and without stdin, with a
  timeout (8 s) and a 2 MiB cap on what it reads (more = the answer is refused); a handle must
  match `term_[A-Za-z0-9_-]+` (≤ 64) before it reaches an argv; texts lose control characters and
  are cut (title 200, agent 80, cwd 1000); Orca's error envelope (`{ok: false, error: {code,
  message}}`) becomes a short message (`runtime_unavailable` → "Orca is not running",
  `terminal_handle_stale` → "The Orca terminal is gone"). A read is refused unless the import is on
  and the id is one the last import found (`ImportHub::check`).
- **Cost**: each call starts a Node process (~0.12 s here), so a pass runs every 5 s (herdr: 2 s)
  and nothing runs while both directions are off.
- **Export (PLQ-545)**: with "Show sessions in Orca" on, every pass lists the Hive5 sessions to
  export (alive, not labelled `hive.orca=off`). For each one not exported yet: the Orca worktree
  that holds its folder (the deepest local, non-archived, non-bare worktree whose path contains
  the session's `cwd`) gets a terminal, `terminal create --worktree=path:<worktree>
  --title="Hive5: <name> [<sessionId>]" --command=<attach line>`. Orca types `--command` into the
  terminal's login shell, so the attach line is POSIX-quoted and carries the daemon's paths as
  flags: `exec '<hive5-core>' --state-dir '<state>' --socket '<socket>' attach '<sessionId>'
  --control` (`exec`: the tab ends with the session, like herdr's `rm`). A session whose folder is
  in no Orca worktree is not exported (Orca refuses such a path with `selector_not_found`; Hive5
  never adds projects to Orca) and is looked at again after 60 s, not every pass. Each session is
  exported once per daemon lifetime (closing its tab in Orca is respected). After a daemon restart
  the terminals whose title names a live session (`[<sessionId>]` at the end, Orca keeps a custom
  title over the program's own) count as exported, so nothing is duplicated; those terminals are
  never imported as Orca agents. Not on Windows (Orca's shell there is not a POSIX one).
- **Live view and typing (PLQ-545, D38)**: the herdr TUI model. `local.attach` with an `orca:` id
  (import on, an id the last import found) reads the screen once, then every 500 ms (each read is
  a process; a read follows every send at once) and repaints the viewer only when it changed;
  `local.input` (only on a `control` view) goes out as one `terminal send --text=` per burst (keys
  queued while the CLI ran are joined, in order; NUL bytes are dropped, an argv cannot carry
  them). The terminal keeps Orca's size (`flavor: legacy`, `resizable: false`, `local.resize` is
  ignored). The shared `LiveHub` (`attach_polled`, also used by Rex) keeps the D38 limits for every tool (8 views per daemon, 16 KiB
  per input, 200 inputs / 64 KiB per second and view); a tool's import switched off ends only
  that tool's views (`removed`); a stale terminal ends the view as `exited`, 20 failed reads in a
  row as `lost`. Hive5 never types on its own: the only input is a person's, through the owner's
  server.
- **Daemon and runner**: `Daemon.orca` is an `ImportHub` (settings, last snapshot, version);
  `runner.json` / `config.json` `orca {export, import}` (either one enables). The runner announces
  features `local_sessions_orca` and `local_sessions_orca_live`; a server announcing
  `local_sessions_orca` gets `local.sessions {source: "orca", available, sessions, error,
  version}` after the hello and on every change, sends `device.settings {integrations: {orca}}`,
  and `local.read` with an `orca:` id reads the screen; a server that also announces
  `local_sessions_live` and `local_sessions_orca_live` may open live views of `orca:` sessions. No
  local RPC methods (`orca.*`) yet.
- **Server and web**: `integrations.orca {export, import}`, the `orca` experimental feature and
  the server capabilities `orca-import`, `orca-export`, `orca-live` gate the routes and the UI:
  "Show sessions in Orca" and "Show sessions from Orca" (Settings, Devices), the "In Orca" section
  on the dashboard, `/orca/<device>/<session>` (the live view with "View only" / "Take control"
  when the server and the device relay it, otherwise the read-only preview) and the "Orca:
  <agent> is waiting" notice. The audit of a control view is `runner.orca.control_started|ended`
  (counts, never the typed text). A device online without `local_sessions_orca` is listed as
  `outdated` (update the app).
- **Task handoff (PLQ-546, D54, `workspace/orca_handoff.rs`)**: "Open in Orca" on a Hive5 task.
  Only a person triggers it (a session of the Hive5 app, never an API token), only on their own
  online device, only with the `orca` feature on, and only after confirming that the agent runs
  **outside Hive5 billing** (on the person's own accounts in Orca, not through `resolveRunPayer`).
  It does not need the import or export switch. The runner announces feature `orca_handoff`; a
  server announcing it sends `orca.handoff {requestId, op}`, answered with `orca.handoff.result
  {requestId, result | error}`:
  - `options`: `orca repo list` + `orca agent installed` → this computer's git repositories (id,
    name, path, remote) and the agent ids;
  - `create {repoId, name, agent, prompt, linearIssue?}`: the repository and the agent must be in
    those two lists, the name becomes a slug, the prompt loses control characters (at most 8000
    characters), the Linear key must look like `PLQ-546`; then `orca worktree create
    --repo=id:<repo> --name=<slug> --no-parent --agent=<agent> --prompt=<prompt>
    [--linear-issue=<key>] --json` (60 s timeout; every value as `--flag=value`) → `{worktreeId,
    worktreePath, branch, name, paneKey, linearIssue}`;
  - `status {worktreeId, paneKey?}`: `orca agent list --worktree=id:<worktree id>` (the agent in
    that pane, else the only one there) and, once its state is `done`, `orca agent read
    orca_session_id:<id> --limit 40` → `{found, state, agent, title, sessionId, transcript?,
    truncated?}`; the transcript keeps user and assistant messages only, without control
    characters, at most 4000 characters per entry and 20,000 in all (the newest kept).
  The server stores the handoff (`runner_orca_handoffs`, migration 815, no prompt), audits
  `runner.orca.handoff` (agent, repository, worktree, Linear key, `outsideBilling: true`, never the
  prompt), and while it is `open` asks the device every `HIVE_ORCA_HANDOFF_POLL_MS` (30 s; only while
  the device is online and the person still has `orca` on). When the agent is `done` the handoff is
  claimed (`open` → `returned`, a conditional update) and its state and transcript become **one**
  system comment on the task, `metadata {source: "orca", untrusted: true, author: "Orca",
  orcaHandoffId, state, agent, transcript, truncated}`: the web shows it as plain text under an
  "untrusted" label and agent prompts mark it as data. The task is never closed or moved. A
  handoff can be dismissed by the person who made it; after 14 days without a result it expires.
  Verified against Orca 1.4.269 by the ignored test `real_orca_handoff_round_trip`.

### 17.10 Rex (PLQ-547, experimental feature `rex`, an experiment)

`workspace/rex.rs` is the third adapter. [Rex](https://www.superlogical.com/rex) (Superlogical,
closed source, free public beta; GUI on macOS, server on Linux / FreeBSD / Windows) is a terminal
multiplexer: a Rex server keeps sessions → windows (tabs) → blocks (panes) alive and GUI clients
attach to it. The adapter runs the `rex` CLI (`rexPath` in `config.json`, else `rex` on `PATH`),
always as `rex --autostart=false --color never --timeout 5s …` with `REX_SERVER`, `REX_BLOCK`,
`REX_SESSION` and `REX_CLIENT` removed from its environment: only the **local** Rex server, never
started by Hive5, never a target implied by the daemon's own environment. Exit code 4 (server
unreachable) = "Rex is not running", 3 (target not found) = "The Rex block is gone".

| command | used for |
|---|---|
| `rex server status --json` | probe (again after 30 s while Rex answers, every pass while it does not) |
| `rex version --json` | the version shown in Hive5 (`version` / `rex_version`) |
| `rex block ls -A --json`, `rex window ls -A --json` | import: blocks, their window and session, Program Status records |
| `rex capture -b block:<id> --format text --trim` | preview (last `lines` lines) and the polled live view |
| `rex send -b block:<id>` (bytes on stdin) | a person's typing in a `control` live view (D38) |
| `rex ls --json`, `rex window ls -s <session> --json` | export: find the "Hive5" Rex session and the windows it already shows |
| `rex new Hive5 -- <attach>`, `rex window new -s <session> --focus=false -c <cwd> <label> -- <attach>` | export: open a Hive5 session |

**Unverified against a real Rex.** Rex documents the commands and flags above but not the JSON
shapes of `block ls`, `window ls`, `new` or `window new`. The parsers are tolerant: a block is any
object with `block_id` (or an `id` starting with `block:`) at any depth, with the `session_id`,
`window_id` and labels of the objects it is nested in, `pwd` / `cwd`, `label`, `title`, a
foreground process (`process` / `command` / `argv` …) and Program Status records under
`program_status` / `status` / `records` (one record, a list, or a map by record id, each with
`state`, `app`, `title`). The tests (`tests/rex.rs`, `tests/runner.rs`) use a fake CLI
(`tests/fake_rex.sh`) with **synthetic** answers (`tests/fixtures/rex/`). Whether `block ls`
reports program status at all is unknown; without it every imported block is `unknown`.

- **Import**: a block running a known agent (Program Status `app` such as `claude-code`, `codex`,
  `pi`, or that name as its process, label or title) becomes `LocalSession {id:
  "rex:local:<block id without the block: prefix>", source: "rex", workspace: "local",
  workspaceId: <Rex session label or id>, tabId: <window id>}`. The leading record (blocked, then
  working, error, done, idle) gives `status` (`error` → `unknown`) and the title. Left out: blocks
  running no known agent (shells, `cargo` reporting its own status), blocks reporting `app=hive5`
  (our own export), blocks of a window labelled `… [<Hive5 session id>]`, blocks we opened, and
  ids that are not `[A-Za-z0-9-]{1,64}` (not starting with `-`). At most 200.
- **Export**: Hive5 sessions open in a Rex session labelled `Hive5` (created with the first one by
  `rex new Hive5 -- …`, then `rex window new -s <it> --focus=false`), each as a window labelled
  `<name> [<session id>]` (leading `-` removed, so a label is never read as a flag) running
  `hive5-core --socket … --state-dir … attach <id> --control`. Once per daemon lifetime (a closed
  window stays closed); after a restart, windows of the `Hive5` session whose label names a live
  session count as exported. `hive.rex=off` on a session keeps it out.
- **Status (OSC 7501)**: inside a Rex block (`REX_BLOCK` set) `hive5-core attach` reports the
  session's state with the same `OSC 7501 ; state=…:app=hive5[:title=…][:msg=…][:kind=permission]
  BEL` it writes for herdr core (§17.7). Rex's Program Status Protocol has the same grammar; the
  title is cut to 192 bytes (Rex's limit). A test checks the reports against the documented
  grammar and limits; no running Rex has displayed one yet.
- **Live view** (D38): `local.attach` with a `rex:` id polls `capture` every 500 ms (the last `rows`
  lines, repainted when they change) and sends a person's keys with `rex send` (stdin, never the
  argv). `flavor: legacy`, `resizable: false`: the block keeps Rex's size. Same limits as herdr
  (8 views, 16 KiB per input, 64 KiB/s); switching the Rex import off ends Rex views only.
  `capture` has no line limit (it prints the whole scrollback, up to about 64 MiB): the adapter
  reads at most 80 MiB and keeps the last 512 KiB.
- **Daemon and runner**: `Daemon.rex` is an `ImportHub`; `runner.json` / `config.json` `rex
  {export, import}`, either one enables; a pass every 3 s while one direction is on, nothing runs
  while both are off. The runner announces `local_sessions_rex`; a server announcing it gets
  `local.sessions {source: "rex", …, version}`, sends `device.settings {integrations: {rex}}`, and
  `local.read` / `local.attach` with a `rex:` id read and watch the block.
- **Server and web**: `integrations.rex` (both directions stored), the `rex` experimental feature
  and the `rex` server capability gate the routes; live views of Rex sessions are audited as
  `runner.rex.control_started` / `control_ended` (counts only, never the text). Settings, Devices
  has "Show sessions in Rex" / "Show sessions from Rex"; the dashboard "In Rex"; the page
  `/rex/<device>/<session>` (live view, or the preview on an older device); the "Rex: <agent> is
  waiting" notice. Rex output is data: nothing it says is executed or grants authority.

## 18. Claude Code CLI conversations (import, PLQ-436)

A person who worked with `claude` in a terminal can bring that conversation into Hive5 and go on
with a Hive5 agent: `claude --resume <session id>` semantics, on the same device, in the same
folder, on their own Claude account (the caller pays, D9).

**Source.** Claude Code keeps every conversation in
`${CLAUDE_CONFIG_DIR:-~/.claude}/projects/<cwd with every non-alphanumeric char as '-'>/<session uuid>.jsonl`,
one JSON entry per line (`user` / `assistant` messages with `cwd`, `gitBranch`, `timestamp`,
`entrypoint`; `ai-title` / `custom-title` / `summary` entries; tool use and results; bookkeeping).
`crates/hive5-core/src/claude_history.rs` reads them **read-only** (never writes, renames or
uploads a file):

- **list**: the 200 newest session files by mtime (top-level `*.jsonl` named by a uuid; subagent
  sidechains skipped), each scanned up to 64 MiB: title (custom → AI title → summary → first user
  text, ≤ 120 chars), `projectPath` (first `cwd`), `gitBranch`, `lastActivityAt` (last timestamp,
  else mtime), `messageCount` (user messages + assistant turns with text), `entrypoint`. Sessions
  Hive5 itself started (`entrypoint: hive5-core`) and empty ones are left out.
- **read**: the text of user / assistant messages only (no tool input / output, thinking,
  images, meta or slash-command bookkeeping); consecutive assistant entries merge into one turn.
  Bounds: the latest 400 messages, ≤ 20 000 chars each, ≤ 450 000 bytes in all (the server's 1 MiB
  websocket frame), `truncated` says something was left out.
- **cwd**: the folder of a session (`session_cwd`): the first `cwd` of its file; must still exist.

**Surfaces.** Local RPC `claude.sessions {limit?}` / `claude.read {sessionId}` (§5); runner
messages `claude.list` / `claude.read` → `claude.list.result` / `claude.read.result` (feature
`claude_sessions` in both hellos, §10.3; answered off the runner loop, 20 s server timeout).
Nothing is sent to the server unless the person asks: the list when the import page is open, one
transcript when they import it.

**Server** (runners module): `GET /api/runners/devices/:id/claude-sessions` and
`POST /api/runners/devices/:id/claude-sessions/:sessionId/import {agentId}`: the device's owner
only (sharing a device shares runs, not its owner's history), device online with the feature.
The import hands the validated transcript to `ChatService.importClaudeConversation`: a **new tab**
in the person's DM with the agent (`chat_conversations.import_meta`, migration 121) with the
messages copied as they were (user → the person, assistant → the agent; no mentions, no
notifications, no agent run, original timestamps kept in order). DM privacy applies as to any DM
tab (D11).

**Read-only until "Continue in Hive5".** Posting in an imported tab is refused until the importer
continues it (`POST /api/chat/conversations/:id/continue`, `import_meta.continuedAt`). Then every
message of the tab runs the agent with `runnerTarget = device:<the import's device>` (anything
else is refused) and context `claudeImport {deviceId, sessionId}`; the agents module resumes the
imported session for the first run (`resumeSessionId`, later the tab's own provider session) and
sends `job.cwdSource = 'claude_session'`, so the device works in the conversation's folder read
from its own session file; the server never sends a path. The chat prompt leaves the imported
history out (it is already in the resumed session).

**Not covered.** The CLI conversation and the Hive5 tab diverge after the import (a later
`claude --resume` in the terminal does not show Hive5's turns and vice versa, as with two
resumes of one session). Devices without the runner connection (desktop app not paired) cannot
import. Windows paths are read like any other but are not tested.

## 19. Clone a project repository onto the device (PLQ-669, D101)

A device runs agents in a project repository only after it has a local path for it (§10.1). The
desktop app can make that working copy itself: Device → Projects shows "Clone to this device" next to
a repository without a path. Nothing clones on its own: the person clicks.

**Credentials.** The clone uses the person's own git setup on the device (credential helper,
`gh auth login`, ssh-agent / SSH key). The org GitHub token never goes to the device (§10.5, D48);
the same local credentials are needed later anyway for the agent's `fetch` / `push` and for
reviews (§10.8). Hive5 stores nothing.

**RPC** (local socket, capability `repo-clone`; the desktop hides the button for a daemon without
it). `repo.clone {repoId, url, branch?, dir}` checks the input and returns `{cloneId, dir}` at
once; the clone runs in the background:

- `url`: `https://host/path` (no credentials in it), `ssh://…` or `user@host:path`. Anything else
  (`file://`, `ext::`, a local path, an option) is `-32602`. The desktop sends only repositories
  with `sourceKind` `github` (`https://github.com/<owner>/<name>.git`) or `url`.
- `dir`: absolute, or relative to `runner.json` `cloneRoot` (default `~/Hive5`); the desktop sends
  `<project-slug>/<repo-slug>`, or `<chosen folder>/<repo-slug>` when the person picks a folder.
  No `..`, not inside the state directory. One clone per repository and per folder, at most 4 at
  once (`-32004 queue_full`).
- `git clone --progress --filter=blob:none --no-recurse-submodules [--branch <branch>] -- <url>
  <dir>.partial` (history is fetched on demand) with `GIT_ALLOW_PROTOCOL=https:ssh`,
  `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `-c core.hooksPath=/dev/null
  -c core.fsmonitor=false -c submodule.recurse=false`, a low-speed abort (120 s under 1 KB/s) and a
  30-minute limit, in its own process group (cancel kills the group).
- The target must be absent or an empty folder; a leftover `<dir>.partial` is refused. Only after
  git succeeded is `<dir>.partial` renamed to `<dir>`, and `origin` must be the requested `url`.
  Any failure, cancel or timeout removes `<dir>.partial`.
- `repo.clone.progress {cloneId, repoId, phase, percent}` (`starting`, `counting`, `compressing`,
  `receiving`, `resolving`, `checkout`; at most every 250 ms per phase) and one
  `repo.clone.done {cloneId, repoId, ok, path? | code?, message?}` go to the connection that
  started it. `code`: `no_access` (private repository or missing credentials), `branch_not_found`,
  `target_not_empty`, `disk_full`, `git_missing`, `network`, `timeout`, `cancelled`,
  `origin_mismatch`, `failed`. `message` is git's last error line with credentials stripped from
  any URL; the daemon log names the clone and repository id, never the URL.
- `repo.clone.cancel {cloneId}` → `{cancelled}`; `server.stop` cancels running clones.

**Mapping.** `repo.clone` does not change `runner.json`. The desktop checks the new folder
(`check_repo_path`) and saves it with `runner.configure {repos: {<repoId>: path}}` like a folder
the person picked (§10.1). The Tauri commands `core_repo_clone` / `core_repo_clone_cancel` take
only these fields (no generic shell or file system channel) and forward the two notifications to
the webview as `core://repo-clone`.

**Not covered.** Headless runners (VPS) get no clone command from the server (a later step); clone
there by hand as the runner user and map it with `hive5-core runner --repo <repoId>=<path>`. If
the app closes during a clone, the clone still finishes but the mapping is not saved: choose the
folder in Device → Projects.

## 20. Project environments (PLQ-911, D182)

A runner job may carry `environment {repoId, setup, start, port, healthPath, variables, browser}`: what a
project admin configured for the repository. The daemon runs it next to the agent session, in the
run's workspace (`src/environment/`). The agent does not wait for it.

**Sessions.** `setup` (optional, at most 10 minutes, must exit 0), then `start` (kept running), each
as a terminal session `/bin/sh -c <command>` (Windows `cmd /C`) with the label
`hive.environmentOf=<runId>`. The device owner sees them in the local session list. They get the
isolation the agent gets (sandbox, network policy, limits; without the MCP origins of the run), the
stored values and `PORT`. A daemon that runs as root has no environments (terminals need a dropped
uid, §9.3).

**Approval.** Before each command the daemon asks through the agent session's own permission path
as tool `Bash` (§6.4): `full` runs it, unless a guard asks; `ask_first` asks the person; `read_only`
starts nothing. The commands come only from the job. A file of the repository never sets or replaces
one, although a configured command may of course run code of the checked-out branch
(`npm run dev` reads `package.json`): that is why it runs with the agent's isolation and approval.

**Address.** Always `http://127.0.0.1:<P>` on the device, for the agent, the health check and later
readers of `RunEnvironment.url`.

- Sandbox with its own network namespace (bubblewrap with the egress proxy): the application listens on
  its configured port inside its own namespace. The daemon binds an ephemeral `P` for the life of the
  run and carries connections over `srun/<id>/ingress.sock`: the in-sandbox bridge
  (`egress-bridge --ingress-socket S --ingress-port N`, §9.8) parks connections on it, one byte
  opens one. Only the configured port is reachable. The agent's own sandbox forwards `P` like an MCP
  origin; it reaches no other run's port.
- Everything else (no sandbox, Seatbelt, direct network): the application shares the device's
  loopback. `P` is the configured port when it is free, else a free one; `PORT` says which. The
  start command must honour `$PORT`. Two runs of one daemon never get the same `P`.
- A sandbox without any network: `unavailable / network_off`.

**Health.** `GET <address><healthPath>` every 500 ms without proxy or redirects; 2xx or 3xx is ready;
2 minutes at most.

**Values.** Only names travel. `hive5-core env set <repoId> <NAME>` reads the value from stdin into
`<state>/environments/<repoId>.json` (0600). `PORT` and the names of §9.2 are refused. A name without
a value: `unavailable / missing_variables` with the names. The agent gets the names, never the values,
but the application runs code of the branch and can read them: use development values only.

**Reports.** Event `run.environment {environment}` on the agent session becomes
`run.environment {runId, seq, environment}` to the server, with the ordering and resend of run events
(§10.4). `environment`: `state` (`waiting_approval`, `setup`, `starting`, `ready`, `failed`, `stopped`,
`unavailable`), `step` (`setup`, `start`, `health`), `reason`, `url`, `missing`, `exitCode` and
`output`: the last 100 lines and 4000 characters of the failed step, every stored value of 4 or more
characters replaced by `[NAME]`.

**End.** The sessions are killed and removed before the run's files are cleaned up: when the run ends,
is cancelled or abandoned, when the agent session is gone, or 30 seconds after its turn ended. Then
every process that still carries the session's `HIVE5_CORE_SESSION_ID` in its environment is killed, so a
process that left the process group goes too. After a daemon restart the leftovers are removed the
same way and the run reports `stopped / restarted`; the environment does not start again in that run.

**Limits.** Under Seatbelt with the egress proxy the application cannot call itself on the loopback.
Any process of the device user can open `P`. On a shared loopback another program can take the port
between the choice and the start; the step then fails openly. The start and setup commands see only the
tools the agent sees (§9.4).

## 21. Browser checks (PLQ-912, D189)

With `job.environment.browser` true, the server may ask the device to open the run's ready application in
a headless browser (`src/browser/`). The agent asks through the server's tool `browser_check`; it never gets
a DevTools address.

**Browser.** An installed Chrome, Chromium, Edge or Brave: `config.browserPath`, `HIVE5_CORE_BROWSER_PATH` or the usual
places. Nothing is bundled or downloaded. Without one the answer is `no_browser`. One in a folder that other users can
write to is not used. The browser keeps its own sandbox on, so one that cannot create it (for example an unpackaged
Chromium on Ubuntu 24.04, where AppArmor blocks user namespaces) gives `could_not_start`. Every check and screen size
starts a new process with a new empty profile in `<state>/browser/<id>`, the clean environment of §9.2 and
DevTools only on inherited pipes (`--remote-debugging-pipe`), so no port is open. The process group is killed and
the profile removed at the end; leftovers go when the daemon starts. When `<state>` is so deep that the
browser's socket path would be too long, its temporary folder is `/tmp/hive5-browser-<id>` (0700). A running browser or a person's profile
is never used.

**Network.** All traffic of the browser goes through its own egress proxy (§9.8), loopback included. The proxy
lets it reach `127.0.0.1` and `localhost` on the port of the application, always connected to this run's
address, plus the hosts the run's egress rules allow. Everything else is refused below the page: redirects,
frames, workers, WebSockets, names that resolve to a local address, other local ports. `file:`, `chrome:` and
`view-source:` pages do not open, and WebRTC cannot send outside the proxy. The daemon checks that the
environment is `ready` and has `browser` on before each check.

**Request.** 1 to 40 `steps`, the first is `open`: `open {path}`, `click {target}`, `type {target, text}`,
`press {key}`, `wait {ms?, text?}`, `screenshot {name?, fullPage?}`. `target` is a visible text, label or
placeholder, or `css=<selector>`. `viewports`: `desktop` (1280 x 800) and/or `phone` (390 x 844, touch). At
most 4 screenshots per screen size, WebP, at most 675 000 bytes each. A failed step ends that screen size with
a last screenshot. One check at a time per run, two per device, 120 seconds at most.

**Recording** (PLQ-979, D230, runner feature `browser_recording`). With `record: true` the device films each screen
size from the moment the first step opened the page. It asks the browser for a WebP picture every 250 ms, leaves
out repeated pictures, waits 700 ms after each step so a person can follow, and puts the pictures into a silent
WebM file (`src/browser/webm.rs`): a lossy WebP picture is a VP8 key frame, so nothing is encoded again and no
extra program is needed. At most 6 MiB per screen size; then the film stops (`cut`) and the steps go on. The file
goes to the server as `browser.recording {requestId, part: {viewport, dataBase64}}`, up to 512 KiB each, before
`browser.result`. The mouse pointer is not visible in it.

**Result.** `{browser, commit, uncommitted, views}`; a view has `viewport`, `address`, `title`, `text`, `controls`,
`consoleErrors`, `failedRequests` (with `blocked` for the network rules), `stepError` and `recording`
(`{width, height, durationMs, bytes, cut}` or null). Query values are left out
of addresses. All of it is untrusted page content. Error codes: `invalid`, `not_ready`, `not_enabled`,
`no_browser`, `could_not_start`, `unsupported`, `busy`, `ended`, `timed_out`.

**Limits.** Windows answers `unsupported`. New windows are not followed. The phone size changes width, scale and
touch, not the user agent. The browser runs as the daemon's user with Chrome's own sandbox, not inside
bubblewrap. A Chromium from snap may not be able to use the profile folder and then answers
`could_not_start`.

## 22. Live preview (PLQ-913, D194)

The owner of the device may let the people who see a run open its ready application in their own browser. The
daemon only carries bytes (`src/runner/client/preview.rs`); the origin, the people and the headers are the
server's part (`apps/server/src/modules/runners/README.md`).

**Control.** `preview.open` on `/ws/runner` starts a preview of one run. The daemon answers `preview.opened` with
the port the application was declared on, or `preview.closed` with a reason: `not_ready`, `app_ended`, `expired`,
`busy`, `closed`. The server names a run, never a host or a port.

**Data.** For every `preview.connect` the daemon dials one extra WebSocket to `/ws/runner/preview` with its device
token and the header `x-hive5-preview-connection`, and joins it to one TCP connection to `127.0.0.1` on the port
of that run's application. So a slow preview never waits in front of the messages of runs. A connection that
cannot be made is answered with `preview.refused`.

**Limits.** 3 previews per device, 40 connections each, one hour at most whatever the server asks, 4 MiB per second
for all previews of the device together. Reading stops while the other side does not take the bytes.

**End.** `preview.close`, the end of the application or of the run, the time limit and a lost connection to the
server each cut every open connection of the preview at once. Nothing is reopened after a reconnect.

## 23. Commands that check a result (PLQ-1003, D239)

The daemon runs commands an admin named in the project environment on a clean copy of one recorded version of a
result, and records how they ended (`src/command_check/`). This happens outside every agent session: the agent
neither starts it, nor names the command, nor sees or writes the answer.

**Request.** `command.check` on `/ws/runner` names the folder of the result, its commit and tree, the setup command,
up to 5 commands and the names of the variables. The folder must be one the device maps (the same rule as for
`review.request`). The daemon refuses (`isolation`) what it would refuse for an agent: the sandbox of the device, its
own isolation settings and the network policy of the agent apply, without the origins of Hive5's own tools.

**Copy.** `review_git` writes the tree of the commit into `<state>/worktrees/check-<id>`, with no `.git`, no hooks,
no filters and no attributes of the repository. An agent can write into `.git`, so the daemon then hashes the written
files again from an empty index: the tree must equal the one the server recorded when the version was made.
Otherwise the answer is `no_files` and nothing runs.

**Run.** The setup command, then each command in turn, as terminal sessions of the daemon with the stored values of
the variables and `CI=true`. A command gets 10 minutes, the setup 10 minutes, all together 30 minutes. When a command
ends, its leftover processes are ended too. The copy is removed at the end, and leftovers at startup.

**Result.** `{commit, commands: [{name, reason, exitCode, output, durationMs}]}`. `output` is the end of the screen,
limited as in §20, with the values of the variables taken out. It is untrusted text. Error codes: `invalid`, `busy`,
`no_files`, `missing_variables`, `isolation`, `could_not_start`, `setup_failed`, `timed_out`.

**Limits.** One check at a time per device, none while hive5-core updates itself. The copy has no git history, no
submodules and no content of Git LFS files. Without a sandbox another process of the same user could change the copy
while a command runs. The commands come from the version itself (`npm test` runs what `package.json` says), so an
agent can still weaken a test in its change: the result says that the command passed, not that the test is good. A
lost connection loses the answer; a person starts the check again.
