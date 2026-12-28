# docker/: deployment of the `hive` compose project

| file | what |
|---|---|
| `hive-entrypoint.sh` | entrypoint of the `hive-server` image: prepares `/data` and the secrets file as root, then runs **hive-server** (user `node`, restarted on exit) |
| `rotate-postgres-password.sh` | moves the compose Postgres to a generated password (keeps the data) |
| `postgres/init/` | init scripts of a *fresh* Postgres volume (extensions) |

## Processes in the `hive-server` container (PLAN §4b, docs/HIVE5-CORE.md §11)

```
tini ── hive-entrypoint (root)
          └─ node apps/server/src/main.ts            user node; restarted by the entrypoint when it exits
```

- The container runs no agents (D60, D146): they run on the payer's devices, and the image has no
  `hive5-core`, bubblewrap, provider CLI or Claude Agent SDK (D178, `scripts/check-server-image.ts`). `HIVE_LEGACY_SERVER_RUNTIME`, `HIVE_AGENT_RUNTIME` and the
  `HIVE5_CORE_*` variables have no effect; for the first one the server logs a warning at startup.
- The container has only the capabilities the entrypoint uses (prepare `/data`, read a root-owned
  `.env`, switch to `node`, stop hive-server), `no-new-privileges` and a process limit; hive-server
  itself runs as `node` with none. The entrypoint also narrows the compose default of
  `HIVE_TRUST_PROXY` to loopback and the network's gateway (D159).
- `git` and `openssh-client` stay for the knowledge code index and for result reviews of old server runs.
- `/data` and its folders are `0700`, owned by `node`. `/data/core` (state of the removed daemon) is
  unused and may be deleted; while it exists, the entrypoint gives files of the old per-user session uids
  (20000 to 29999) in `/data/users` and `/data/workspaces` back to `node`, so "Remove server login" and
  the worktree cleanup can delete them.
- `.env` is mounted as `/run/secrets/hive-env`; keep it `chmod 600` on the host (owner = uid 1000 =
  `node`); the entrypoint warns otherwise. When `node` cannot read it (e.g. a root-owned `0600` file on a
  VPS), the entrypoint copies it to `/run/hive-secrets/env` (owner `node`, `0600`; a tmpfs in
  `deploy/compose.yml`) and points `HIVE_SECRETS_FILE` there (PLQ-524).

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
sg docker -c 'docker logs --tail 50 hive-server'
curl -s http://127.0.0.1:3560/api/health
```
