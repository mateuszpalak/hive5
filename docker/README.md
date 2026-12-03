# docker/: deployment of the `hive` compose project

| file | what |
|---|---|
| `hive-entrypoint.sh` | entrypoint of the `hive-server` image: starts the **hive5-core** daemon (root, empty environment) and **hive-server** (user `node`, restarted on exit) |
| `rotate-postgres-password.sh` | moves the compose Postgres to a generated password (keeps the data) |
| `postgres/init/` | init scripts of a *fresh* Postgres volume (extensions) |

## Processes in the `hive-server` container (PLAN §4b, docs/HIVE5-CORE.md §11)

```
tini ── hive-entrypoint (root)
          ├─ hive5-core daemon --foreground          root, env -i (no DATABASE_URL / SESSION_SECRET / GOOGLE_*)
          │     └─ claude (one per agent session)   uid 20000+ per Hive5 user, umask 007, no-new-privs, rlimits,
          │                                          bubblewrap when user namespaces work, only its workspace writable
          └─ node apps/server/src/main.ts            user node; restarted by the entrypoint when it exits
```

- hive-server talks to the daemon over `/run/hive5-core/hive5-core.sock` (dir `root:node 0750`, peer uid
  checked by the daemon). Daemon state (sessions, journal, transcripts) is in `/data/core` (`root 0700`).
- **Sessions survive hive-server restarts**: when Node exits (crash, `kill`), the entrypoint starts it
  again; on boot the agents module re-binds every run with `runtime = core` to its session and replays
  the events it missed from the persisted cursor (`agent_core_cursor`, `agent_runs.core_last_seq`).
  Pending tool approvals stay pending. A container restart / image update restarts the daemon too:
  running turns end `interrupted` and are resumed by the daemon with the recovery prompt (`--resume`).
- D60 (PLQ-575): by default the entrypoint does **not** start the hive5-core session daemon and
  hive-server starts no agent session; agents run on the payer's devices. `HIVE_LEGACY_SERVER_RUNTIME=1`
  (exactly `1`) is the transitional server mode, removed one release later: the entrypoint starts the
  daemon (as described above) and logs a warning, admins see a strip in the app.
- `HIVE_AGENT_RUNTIME` (transitional server mode only): `auto` (default: hive5-core when its socket
  answers, else the in-process Agent SDK of `plugins/claude`), `core` (fail runs when the daemon is
  down), `sdk` (never use the daemon).
- `HIVE5_CORE_RUN_AS=0` turns off the per-user uids (the daemon then runs as `node`, sessions with the
  clean env as `node`; weaker isolation, for debugging), `HIVE5_CORE_REQUIRE_ISOLATION=1` makes runs fail instead of running
  without a separate uid, `HIVE5_CORE_SANDBOX=none|bwrap|auto` (not set by the compose files; the
  entrypoint's default is `none`). In this container bwrap does not
  work under Docker's default seccomp / AppArmor profiles, so server runs have no sandbox and the
  UI says "No sandbox"; the server is meant to coordinate runners (D53). What it would take to
  enable bwrap here and why the compose files do not do it: `docs/HIVE5-CORE.md` §9.9.
- Repository Claude Code settings (`.claude/settings*.json` hooks, permission rules, env) are
  neutralised in the workspace before a session starts (`WorkspaceManager.neutralizeClaudeSettings`).
- `/data` is `0711`: session uids can reach their own workspace (`/data/workspaces/...`, owned by the
  session uid, group `node`, `2770`) and the user's Claude login dir, but cannot list `/data` or read
  other module data. `.env` is mounted as `/run/secrets/hive-env`; keep it `chmod 600` on the host
  (owner = uid 1000 = `node`) so session uids cannot read it; the entrypoint warns otherwise. When
  `node` cannot read it (e.g. a root-owned `0600` file on a VPS), the entrypoint copies it to
  `/run/hive-secrets/env` (owner `node`, `0600`; a tmpfs in `deploy/compose.yml`) and points
  `HIVE_SECRETS_FILE` there (PLQ-524).
- Without the `hive5-core` binary in the image (or `HIVE5_CORE_ENABLED=0`) only hive-server runs.

## Postgres password

The compose file requires `POSTGRES_PASSWORD` in `.env` (no default anymore). For an existing
installation that still uses the old default password:

```bash
docker/rotate-postgres-password.sh          # generates POSTGRES_PASSWORD into .env, ALTER USER in the running
                                            # hive-postgres, updates DATABASE_URL/TEST_DATABASE_URL for 127.0.0.1:5442
sg docker -c 'docker compose up -d --build' # recreate the containers with the new password
```

hive-server never gets a `DATABASE_URL` with the password in its process environment
(readable through `/proc/<pid>/environ` by anything running as `node`): compose sets
`DATABASE_URL=""`, `HIVE_DATABASE_HOST=hive-postgres:5432` and `POSTGRES_PASSWORD=""`, and the
server assembles the URL from the password in the mounted secrets file (`/run/secrets/hive-env`).
In production it refuses to start with the default (`hive`) or a short (< 16) password.

The data volume is untouched (`POSTGRES_PASSWORD` of the image only applies when a volume is
initialised). `--rotate` generates a new password later. The password is never printed and only
passed to `psql` through stdin. Fresh installations: put any long random value into `.env` as
`POSTGRES_PASSWORD=` before the first `docker compose up` (or run the script after starting
`hive-postgres` with a temporary value).

## Deploy (production host)

```bash
chmod 600 .env
docker/rotate-postgres-password.sh            # once
sg docker -c 'docker compose build hive-server && docker compose up -d'
sg docker -c 'docker logs --tail 50 hive-server' # "hive5-core listening on /run/hive5-core/hive5-core.sock"
curl -s http://127.0.0.1:3560/api/health
```
