# hive-core

Hive5's own runtime daemon for Claude Code agent sessions and terminals — the implementation of
[`docs/HIVE-CORE.md`](../../docs/HIVE-CORE.md) (normative). JSON-RPC 2.0 over NDJSON on a per-user
unix socket; the TypeScript client is `packages/hive-core-client`, the machine-readable protocol
is [`schema/hive-core.openrpc.json`](schema/hive-core.openrpc.json) (also served by `rpc.discover`).

Standalone Cargo workspace (own `Cargo.lock`, `target/` git-ignored), Rust ≥ 1.82, no OpenSSL
(rustls + ring).

The command is **`hive5-core`** (Hive → Hive5 rename). `hive-core` is built as a
backward-compatible alias with the same CLI (`src/bin/hive-core.rs`, both use `src/cli.rs`), so
existing scripts, service units and herdr panes keep working. The crate, the `hive_core` library,
the state directory (`$XDG_STATE_HOME/hive-core`), the socket (`hive-core.sock`), the named pipe,
the `HIVE_CORE_*` variables and the protocol keep the `hive-core` name: existing installs keep their
state.

```sh
cargo build --release --manifest-path crates/hive-core/Cargo.toml   # → target/release/hive5-core (+ alias hive-core)
cargo test  --manifest-path crates/hive-core/Cargo.toml
HIVE_CORE_REAL_CLAUDE=1 cargo test --manifest-path crates/hive-core/Cargo.toml --test agent real_claude   # opt-in, real CLI + local login
```

## CLI

```
hive5-core daemon [--state-dir D] [--socket S] [--config F] [--foreground] [--runner] [--allow-uid UID]... [--workspace-root DIR]...
hive5-core server start|stop [--drain]|status
hive5-core connect                       # stdio ⇄ socket NDJSON bridge
hive5-core run [--cwd D] [--permission-mode read_only|ask_first|full] [--model M] [--sandbox bwrap|auto] [--interactive] [--detach] PROMPT…
hive5-core term [--cwd D] [CMD…]         # terminal session
hive5-core ls [-a] [--json] | read ID [--format transcript|events|screen] | attach ID [--control] [--force]
hive5-core send ID [--mode steer|queue|interrupt] TEXT… | interrupt ID | kill ID [--remove] | ack ID
hive5-core approve ID REQUEST_ID allow|deny [--message M]
hive5-core runner --server URL (--device-token T | --token-file F) [--project ID=/path]…   # headless device runner
hive5-core pair --server URL [--name N]  # device-code pairing, stores runner.token
hive5-core mcp-permission --socket P     # (alias mcp-approve) stdio MCP server used by Claude Code
hive5-core hook --config F --state F     # guard hook command (started by Claude Code from the session's settings)
hive5-core schema                        # OpenRPC document
hive5-core --version                     # "hive5-core 0.2.0 (protocol 1)"
```

Exit codes: 0 ok, 1 runtime error, 2 usage, 3 daemon not reachable, 4 unauthorized.

## Modules

| module | what |
|---|---|
| `rpc` | NDJSON framing (8 MiB lines), socket listener (0600/0700, peer-uid check), hello gate, concurrent dispatch, ordered writer with a 16 MiB outbound cap |
| `bus`, `journal` | global seq, NDJSON segments with retention, replay/`replay_gap`, per-session `events.ndjson`, subscriptions with overflow |
| `daemon`, `session` | registry, status machine (working/blocked/done/idle/error), lifecycle, approvals, recovery after restarts, retention |
| `agent` | one `claude -p --input-format stream-json` process per session (actor): turns, steer (`--replay-user-messages` acks), queue, interrupt (control request → SIGINT → KILL), idle suspend + `--resume`, attachments, stream-json mapper |
| `permission` | per-session permission socket (can only ask) + the stdio MCP server for `--permission-prompt-tool mcp__hive_core__approve` |
| `terminal` | portable-pty + vt100 screen, coalesced `terminal.output`, controller/observer attachments, snapshots |
| `isolation` | env allowlist/denylist, cwd confinement, run-as uid (root daemon), bwrap sandbox, rlimits, process groups |
| `hook` | guard hooks (Hive5 PLAN §15.1 p.4): an agent spec / runner job with `guards` gets `<session dir>/settings.json` (passed with `--settings`, a flag source that loads even with `--setting-sources ""`) whose command hooks run `hive5-core hook`: Stop with unfinished TODOs (TodoWrite / TaskCreate / TaskUpdate) → `decision: block` (max `maxPerPrompt` per prompt, reset on UserPromptSubmit), reply guard for chat runs (max 2), SessionStart `compact` → task, acceptance criteria and TODO state as `additionalContext`. State in `<session dir>/hooks/state.json` (the only dir the session uid may write; flock-serialised) |
| `runner` | `/ws/runner` protocol v2 client (v1 fallback): jobs → sessions, per-run seq + outbox, ack/resume, approvals relay, reconnect with backoff, attachment download, pairing |

## Tests

`tests/fake_claude.py` is a fake Claude Code CLI speaking stream-json (steer, interrupt,
`--resume`, permission tool through the real `hive5-core mcp-permission`, command hooks of
`--settings` run like the real CLI does: `todo:never|fix`, `silent`, `compact`); `tests/fixtures/*.ndjson`
are sanitized recordings of the real CLI. Integration tests run the daemon binary
(`tests/agent.rs`, `terminal.rs`, `protocol.rs`) and a tiny WebSocket server for runner mode
(`tests/runner.rs`). Regenerate the committed schema with
`HIVE_CORE_UPDATE_SCHEMA=1 cargo test committed_schema_is_current`.
