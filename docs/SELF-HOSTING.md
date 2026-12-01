# Self-hosting from the published image

Run a Hive5 server without a checkout of this repository: one `compose.yml`, one `.env`, and the
image `ghcr.io/mateuszpalak/hive5-server` that every release publishes for `linux/amd64` and
`linux/arm64` (PLQ-524). The same stack is what the VPS installer and the desktop app's local server
start. Building from source instead: [`GUIDE.md`](GUIDE.md#production-with-docker--tailscale).

## What runs

| service | image | data | reachable at |
|---|---|---|---|
| `hive-postgres` | `pgvector/pgvector:pg17` | volume `hive-pg` | only inside the compose network (no published port) |
| `hive-server` | `ghcr.io/mateuszpalak/hive5-server:${HIVE_IMAGE_TAG:-latest}` | volume `hive-data` (`/data`) | `${HIVE_BIND:-127.0.0.1}:${HIVE_PORT:-3000}` |

The server image holds the API, the built web UI, `git`, the Claude Code and Codex CLIs and the
Hive5 Core daemon. Its entrypoint starts `hive5-core` as root with an empty environment (it drops
every agent session to its own uid) and the server as `node` ([`docker/README.md`](../docker/README.md)).
Migrations run when the server starts. Both containers restart `unless-stopped` and have
healthchecks (`pg_isready`, `GET /api/health`).

## Requirements

- Docker with the `docker compose` plugin (Compose 2.24 or newer), on Linux x86_64 or aarch64, or
  Docker Desktop on macOS / Windows.
- About 2 GB of disk for the images, plus your data.

## Quick start

```sh
mkdir hive5 && cd hive5
curl -fsSLO https://hive5.run/compose.yml            # the same file as deploy/compose.yml
cat > .env <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 24)
SESSION_SECRET=$(openssl rand -hex 32)
EOF
chmod 600 .env
docker compose up -d
docker compose ps                                     # both services "healthy" after a minute
curl -s http://127.0.0.1:3000/api/health              # {"ok":true,...}
```

Open `http://localhost:3000`. A full `.env` with comments: [`deploy/.env.example`](../deploy/.env.example).

## `.env`

`compose.yml` reads `.env` from its own directory twice: for the `${...}` values in the file, and as
the server's secrets file (mounted read-only at `/run/secrets/hive-env`). Secrets are read from that
file, so they are never in the server's process environment. Keep it `chmod 600`.

| variable | required | default | meaning |
|---|---|---|---|
| `POSTGRES_PASSWORD` | **yes** | none | database password, at least 16 characters; compose does not start without it and the server refuses a short one or `hive` |
| `SESSION_SECRET` | **yes** | none | signs login sessions, at least 32 characters; the server does not start without it |
| `HIVE_PORT` | no | `3000` | host port of the server (the container always listens on 3560) |
| `HIVE_BIND` | no | `127.0.0.1` | host address the port is published on; `0.0.0.0` exposes it on every interface |
| `HIVE_PUBLIC_URL` | no | `http://localhost:$HIVE_PORT` | the address people open (OAuth redirect, links); set the `https://` address on a server |
| `HIVE_IMAGE_TAG` | no | `latest` | image tag: `latest` or a release version such as `0.1.0` |
| `HIVE_SETUP_TOKEN` | no | empty | one-time token for creating the first admin (PLQ-523; set by the installers) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | no | empty | Google login ([OAuth client](GUIDE.md#google-login-creating-the-oauth-client)) |
| `HIVE_ALLOWED_EMAILS`, `HIVE_ALLOWED_DOMAINS` | no | empty | who may sign in with Google; both empty = nobody |
| `HIVE_ORG_NAME` | no | `Hive5` | organization created for the first user |
| `POSTGRES_USER`, `POSTGRES_DB` | no | `hive` | database user and name (set before the first start) |

Optional, with defaults in `compose.yml`: `HIVE_LOG_LEVEL` (`info`), `HIVE_TRUST_PROXY`
(`loopback,uniquelocal`), `HIVE_AGENT_RUNTIME` (`auto`), `HIVE5_CORE_RUN_AS` (`1`),
`HIVE5_CORE_SANDBOX` (`none`), `HIVE_DESKTOP_UPDATE_MANIFEST_URL`. Other server settings
(`HIVE_SUPPORT_URL`, `HIVE_SUPPORT_EMAIL`, `HIVE_CORS_ORIGINS`, ...) are passed through from `.env`.
Test login (`ALLOW_DEV_LOGIN`) is always off in this stack.

## On a server (VPS)

Keep `HIVE_BIND=127.0.0.1` and put an HTTPS proxy on the same machine in front of
`127.0.0.1:$HIVE_PORT` (Caddy, nginx or `tailscale serve`). Set `HIVE_PUBLIC_URL` to its `https://`
address; with Google login, add `<HIVE_PUBLIC_URL>/auth/google/callback` as the redirect URI of the
OAuth client. A Caddy example:

```
hive.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

`X-Forwarded-For` is trusted only from loopback and private networks (`HIVE_TRUST_PROXY`), which
covers a proxy on the host. Devices that run agents on other machines connect to this server
as runners: [`RUNNER-VPS.md`](RUNNER-VPS.md).

## Updates, logs, backups

```sh
docker compose pull && docker compose up -d          # new image; migrations run on start
docker compose logs -f hive-server
docker compose exec hive-postgres pg_dump -U hive hive > hive-$(date +%F).sql
```

Pin a version with `HIVE_IMAGE_TAG=0.1.0` to update only when you change it. The data lives in the
volumes `<project>_hive-pg` and `<project>_hive-data` (`<project>` is the directory name unless you
pass `-p`); `docker compose down` keeps them, `down -v` deletes them.

## Notes

- `compose.yml` is versioned in this repository as [`deploy/compose.yml`](../deploy/compose.yml);
  `apps/landing/public/compose.yml` is the copy served at `https://hive5.run/compose.yml`, and a
  test (`apps/landing/src/compose.test.ts`) fails when the two differ.
- The image is pushed by the `server-image` jobs of `.github/workflows/release.yml` on a `v*` tag:
  `:<version>`, and `:latest` for a stable (non pre-release) version. A new GHCR package is private;
  the owner makes it public once in the package settings so `docker compose pull` works without a
  login.
- When the server can not read the mounted `.env` (a root-owned `0600` file), the entrypoint gives
  it a private copy in the tmpfs `/run/hive-secrets`.
