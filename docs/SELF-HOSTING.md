# Self-hosting from the published image

Run a Hive5 server without a checkout of this repository: one `compose.yml`, one `.env`, and the
image `ghcr.io/mateuszpalak/hive5-server` that every release publishes for `linux/amd64` and
`linux/arm64` (PLQ-524). The same stack is what the [VPS installer](#one-command-on-a-vps) and the desktop app's local server
start. Building from source instead: [`GUIDE.md`](GUIDE.md#production-with-docker--tailscale).

## What runs

| service | image | data | reachable at |
|---|---|---|---|
| `hive-postgres` | `pgvector/pgvector` (PostgreSQL 17), pinned by digest | volume `hive-pg` | only inside the compose network (no published port) |
| `hive-server` | `ghcr.io/mateuszpalak/hive5-server:${HIVE_IMAGE_TAG:-latest}` | volume `hive-data` (`/data`) | `${HIVE_BIND:-127.0.0.1}:${HIVE_PORT:-3000}` |

The server image holds the API, the built web UI and `git` (for the code index and result reviews).
It contains neither the Claude Code CLI nor the Claude Agent SDK, which are Anthropic's proprietary
software (D178): the server does not need them, you install the CLI on the devices that run agents.
The images of releases 0.1.0 to 0.1.2 contained them and are being withdrawn; until a newer release is
published, [build from source](GUIDE.md#production-with-docker--tailscale).
Its entrypoint starts the server as `node` ([`docker/README.md`](../docker/README.md)).
Migrations run when the server starts. Both containers restart `unless-stopped` and have
healthchecks (`pg_isready`, `GET /api/health`).

**Where agents run (D60, D146).** Agents run only on runners their payer owns (a desktop app or a
VPS). The server keeps the data, chat, knowledge, embeddings, the code index and the reviews, and
coordinates the runners. To run agents on this machine, register the host as your runner:
[Agents on this host](#agents-on-this-host). The agent runtime that used to live inside the server
image is gone: [upgrade notes](#upgrading-from-the-server-agent-runtime).

## Requirements

- Docker with the `docker compose` plugin (Compose 2.24 or newer), on Linux x86_64 or aarch64, or
  Docker Desktop on macOS / Windows.
- About 2 GB of disk for the images, plus your data.

## One command on a VPS

On a Linux server with Docker and the `docker compose` plugin (PLQ-525):

```sh
curl -fsSL https://hive5.run/server.sh | sudo sh
# with the public https:// address of your proxy or Tailscale:
curl -fsSL https://hive5.run/server.sh | sudo sh -s -- --url https://hive.example.com
```

The installer ([`apps/landing/public/server.sh`](../apps/landing/public/server.sh)) checks that
Docker, Compose 2.24+ and the daemon are there (if not, it says how to install them and stops;
with `--install-docker` it installs them from the distribution's packages first), downloads
`compose.yml` into `/opt/hive5`, writes `.env` (`chmod 600`) with a random `POSTGRES_PASSWORD`,
`SESSION_SECRET` and `HIVE_SETUP_TOKEN`, runs `docker compose pull` and `up -d`, and waits until
the server is healthy. At the end it prints the server URL and, while the server has no admin yet,
a **setup link** (PLQ-583, D64): `https://<server>/#setup=hive_setup_…` for the browser and
`hive5://setup?server=<server>#token=hive_setup_…` for the desktop app. Opening either shows the
first-admin form with the token filled in. The token rides in the URL fragment, which is never sent
to the server or a proxy, and the app removes it from the address bar and the history entry as soon
as it has read it (the desktop app only fills in the server; you still press "Connect"). The bare
token is printed too, as a fallback to paste. The database password and the session secret are
never printed.

| option | default | meaning |
|---|---|---|
| `--dir DIR` | `/opt/hive5` | where `compose.yml` and `.env` live (the compose project is the directory name) |
| `--url URL` | empty | `HIVE_PUBLIC_URL`, the `https://` address people open |
| `--port PORT` | `3000` | `HIVE_PORT`, the host port |
| `--bind ADDR` | `127.0.0.1` | `HIVE_BIND`; `0.0.0.0` publishes plain HTTP on every interface and prints a warning |
| `--tag TAG` | `latest` | `HIVE_IMAGE_TAG`, a release version newer than `0.1.2` |
| `--no-pull` | | use images already on the machine |
| `--timeout SEC` | `300` | how long to wait for the healthcheck |
| `--compose-file FILE` | | use this Hive5 compose file instead of downloading `compose.yml` (the desktop app sends the one it was built with, PLQ-588) |
| `--install-docker` | | when Docker or the compose plugin is missing, install them from the distribution's packages (apt: `docker.io` + `docker-compose-v2` or Compose 2.x `docker-compose`; dnf: `moby-engine docker-compose`; pacman: `docker docker-compose`) and start the service; needs root. Never Docker's convenience script |
| `--no-host-runner` | | do not set up the runner on this host ([below](#agents-on-this-host)) |
| `--host-runner` | | set up the host runner on an existing install too (a new host secret; re-enables one that was removed) |

**Host runner (PLQ-590, D64).** On a new install, as root, the installer also installs the Hive5
runner on this host, outside Docker, **unpaired**: it downloads `https://hive5.run/runner.sh` and
runs it with `--host-secret-stdin --install-deps --server http://<bind>:<port>` (user `hive5`, the
hardened systemd unit, sandboxed sessions, never root; `--install-deps` adds git, bubblewrap and
the Claude Code CLI as on the "this host" card). It generates a **host secret** (`hive_host_…`)
that is only ever piped (to `runner.sh` and `sha256sum`), kept in the runner's state
(`/var/lib/hive5/core/host.secret`, mode 0600, user `hive5`) and never printed; `.env` gets only
its SHA-256 as `HIVE_HOST_RUNNER_SECRET_HASH`. The runner waits as "this server's host, not
claimed": it has no device and gets no runs. The server's first admin then sees **"Run my agents
on this host"** (see [Agents on this host](#agents-on-this-host)). If `runner.sh` or `hive5-core`
cannot be downloaded, the installer warns and goes on without it. A re-run (the upgrade) leaves the
host runner as it is.

It needs root (`sudo`) or a user in the `docker` group who can write to `--dir`. `HIVE5_BASE_URL`
points it at another copy of `compose.yml` (testing).

**Running it again** is the upgrade: the existing `.env` and the volumes are kept, `compose.yml` is
replaced by the current one (the previous one is kept as `compose.yml.bak` when they differ), the
images are pulled and the containers recreated. `--url`, `--port`, `--bind` and `--tag` passed again
change only those keys in `.env`; secrets are never regenerated. A hand-written `.env` without a
`HIVE_SETUP_TOKEN` gets one, so the token stays the same across restarts.

**The setup token later** (PLQ-585). `sh server.sh --print-setup-token [--dir DIR]` prints only
the setup token of the Hive5 server running on this machine, and only while it still waits for its
first admin. It finds the running `hive-server` container of any Docker Compose install (this
installer's `/opt/hive5` or a repository checkout started with `docker compose up`) and reads the
token the way the server does: `HIVE_SETUP_TOKEN` in the container, else in its secrets file (the
mounted `.env`), else the last one the server logged. `--dir` picks one install when several run on
the machine. The desktop app runs exactly this over SSH ("Read the token over SSH" on the
first-admin form, after "Connect to a server"): you confirm the host key fingerprint, it logs in
with your SSH key (never a password), uses root, `sudo -n` or the `docker` group, and puts the
token straight into the form without showing it. When sudo needs a password, paste the token or
use the setup link instead. Exit codes: 3 no Hive5 server, 4 the first admin exists, 5 no token
found, 6 several servers (pass `--dir`), 7 the server is stopped or not answering.

**From the desktop app over SSH** (PLQ-588, D64). On first run, "Set up on your own server
(VPS)" does all of the above without a terminal: you enter the SSH host (`user@host`), how your
computer will reach the server, and whether Docker may be installed. The app confirms the host key
fingerprint with you, logs in with your SSH key (never a password), and as root or through
`sudo -n` runs the `server.sh` and `compose.yml` it was built with (sent over SSH, nothing
downloaded from hive5.run; `--install-docker` only when you tick it). Then it reads the setup token
over SSH as above, waits until the server answers at its address from your computer, and connects
to it: the first-admin form has the token filled in (never shown). `server.sh` sets up the runner
on this host as on any new install (PLQ-590), so the next screen offers "Run my agents on this
host" (one click); when that runner could not be set up, or under "Install another way", the SSH
install of the host runner is prefilled with the same SSH host. How the address is chosen:

- **Tailscale** (recommended): the server must be in a tailnet with HTTPS certificates turned on
  (Tailscale admin console, DNS page), and your computer in the same tailnet. The app reads the
  server's certificate name from `tailscale status --json`, installs with
  `--url https://<machine>.<tailnet>.ts.net` and runs `tailscale serve --bg http://127.0.0.1:3000`
  there, so TLS ends at Tailscale with the tailnet's Let's Encrypt certificate and nothing is
  exposed to the internet. An existing `tailscale serve` setup for something else is left alone
  (the install stops and says so).
- **Your own HTTPS address**: `--url https://hive.example.com`; your DNS and reverse proxy (Caddy
  below) forward it to `127.0.0.1:3000` on the server. The app keeps trying until it answers.

The server always listens on `127.0.0.1` only; plain HTTP is never published. When SSH cannot do it
(no key login, sudo that wants a password), the wizard switches to "the only step in a terminal":
the one command above, which ends with the setup link.

**Reaching the server.** By default the port is open only on the VPS itself (`127.0.0.1:3000`).
Pick one:

- Tailscale on the VPS and on your computer: `tailscale serve --bg 3000`, then re-run the installer
  with `--url https://<machine>.<tailnet>.ts.net`. Nothing is exposed to the internet.
- An HTTPS reverse proxy on the VPS (Caddy example below), then `--url https://hive.example.com`.
- `--bind 0.0.0.0` only on a private network or behind a firewall: it is plain HTTP, and until the
  first admin exists anyone who reaches the port can try the setup token.

The first admin can also be created with the API: `POST /api/setup/admin` with
`{ "token", "email", "name", "password" }` (PLQ-523).

### E-mail and password accounts (D134)

Invited people open the link from their invite and create their own account: name, e-mail and a password
of at least 12 characters. Google is not needed. The link carries a single-use token, and sign-up works only
with it (D150): being on `HIVE_ALLOWED_EMAILS` / `HIVE_ALLOWED_DOMAINS` is enough for Google, not for a
password. An invite from before this change has no token: send it again. Sign-up never adds a password to an
existing account: a person who already signs in with Google keeps doing so, or gets a password from you with
the reset command. The first Google login of an account that has a password removes the password and signs
it out everywhere, because only Google proves who owns the address.

There is no e-mail sending, so a forgotten password is reset on the server:

```sh
docker compose exec hive-server node apps/server/src/password-cli.ts ada@example.com
```

Without input it generates a password and prints it once; pipe one in to choose it
(`echo 'a long new password' | docker compose exec -T hive-server node apps/server/src/password-cli.ts ada@example.com`; in a checkout: `npm run password:reset -- ada@example.com`). The account is signed out everywhere, and its API and A2A tokens stop working. `HIVE_PASSWORD_AUTH=0`
turns password sign-in and sign-up off.

### Setup without copying secrets (D64)

No step of the setup asks you to copy a secret (D64, PLQ-581). What each step does now:

| step | how | PR |
|---|---|---|
| setup token | `server.sh` prints a **setup link**: `https://<server>/#setup=…` and `hive5://setup?server=…#token=…`. The token is in the fragment (never sent to the server or a proxy) and the app removes it from the address at once; the bare token is printed too, as a fallback | PLQ-583 |
| Docker on a clean VPS | `server.sh --install-docker` installs Docker and Compose from the distribution's packages, only when asked; without it the installer never installs Docker | PLQ-583 |
| first admin from the desktop app | "Read the token over SSH" on the first-admin form: the app confirms the host key, runs `server.sh --print-setup-token` (works only while the server has no admin) and puts the token straight into the form, never on screen or the clipboard | PLQ-585 |
| this host as a runner, desktop app | the host card installs `runner.sh` over SSH, the pairing token on ssh's stdin | PLQ-584 |
| this host as a runner, any browser | `server.sh` also installs the host runner unpaired, with a host secret that never leaves the host; the first admin claims it with one click (see [Agents on this host](#agents-on-this-host)) | PLQ-590 |
| another machine from a browser | "Add server (VPS)" and the host card give a command with **no secret**; the machine prints an "Approve in Hive5" link and a code, approved by a signed-in person ([`RUNNER-VPS.md`](RUNNER-VPS.md)) | PLQ-586 |
| Claude login on a device | the desktop app signs this computer in with one click (PLQ-587); Hive5 signs a remote device in through the runner (`provider.login.*`, feature `provider_login`): you open claude.ai and paste the code it shows into Hive5, the credentials stay on the device | PLQ-587, PLQ-589 |
| the whole install from the desktop app | "From the desktop app over SSH" above: the server over SSH, the setup token, the address, the first admin, then the host runner claim or an SSH install | PLQ-588 |

SSH from the desktop app uses keys only and root only through `sudo -n`; the app never asks for
a sudo password. Without a key or with a password-protected sudo, the one step in a terminal stays
`curl -fsSL https://hive5.run/server.sh | sudo sh`, which ends with the setup link. The server
itself never gets SSH or root access to its host (D60); trusting `localhost` or tailnet identity
instead of the setup token is rejected (D64).

## Quick start

By hand, without the installer:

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
| `HIVE_IMAGE_TAG` | no | `latest` | image tag: `latest` or a release version newer than `0.1.2` |
| `HIVE_SETUP_TOKEN` | no | empty | one-time token for creating the first admin (PLQ-523; set by the installers) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | no | empty | Google login ([OAuth client](GUIDE.md#google-login-creating-the-oauth-client)) |
| `HIVE_ALLOWED_EMAILS`, `HIVE_ALLOWED_DOMAINS` | no | empty | who may sign in with Google without an invite; both empty = invites only. A password sign-up always needs an invite link (D150) |
| `HIVE_PASSWORD_AUTH` | no | `1` | e-mail and password sign-in and sign-up (D134); `0` turns them off, the first-admin setup and Google stay |
| `HIVE_ORG_NAME` | no | `Hive5` | organization created for the first user |
| `HIVE_INTEGRATIONS_ALLOWED_PRIVATE_HOSTS` | no | empty | host names of self-hosted GitHub, Sentry or git servers that are on a private network or use http; everything else must be public (D155) |
| `HIVE_REPO_ROOTS` | no | empty | folders (inside the container) that repositories given as a server path or `file://` may be in (D155) |
| `HIVE_RUNNER_RELEASE_URL` | no | `https://hive5.run/download/core/LATEST` when `HIVE_DESKTOP_UPDATE_MANIFEST_URL` is set, else empty | where the server reads the name of the newest hive5-core release; empty = no update hints for runners |
| `HIVE_PREVIEW_URL` | no | empty | address pattern of live previews, for example `https://*.hive-previews.net`; empty = previews are off ([below](#live-previews-d194)) |
| `POSTGRES_USER`, `POSTGRES_DB` | no | `hive` | database user and name (set before the first start) |

Optional, with defaults in `compose.yml`: `HIVE_LOG_LEVEL` (`info`), `HIVE_TRUST_PROXY`
(below), `HIVE_DESKTOP_UPDATE_MANIFEST_URL`. Agents run only on the devices of
the person who pays for the run (the Hive5 app or a VPS runner, `RUNNER-VPS.md`, D60); a person
without a device gets "Add device" / "Hand off...". Other server settings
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

The server sends the security headers itself (`Content-Security-Policy`, `X-Frame-Options`,
`X-Content-Type-Options`, `Referrer-Policy`, and `Strict-Transport-Security` when `HIVE_PUBLIC_URL`
is `https://`; D169), so the proxy needs none. A proxy that adds its own content security policy
narrows this one.

A browser session (cookie) may change data or open `/ws` only from `HIVE_PUBLIC_URL`, from the host the
request was sent to, or from an origin in `HIVE_CORS_ORIGINS`; anything else counts as signed out.

`X-Forwarded-For` is trusted only from loopback and the gateway of the container's network, which is
where a proxy on the host connects from through `127.0.0.1` (D159). For a proxy in another container,
on another machine, or on the host but using a non-loopback `HIVE_BIND` address, set
`HIVE_TRUST_PROXY` in `.env` to its address or subnet (comma-separated; `uniquelocal` means every
private network). Without it all visitors behind that proxy count as one address for the login limits
and in the audit log. Devices that run agents on other machines connect to this server
as runners: [`RUNNER-VPS.md`](RUNNER-VPS.md).

### Live previews (D194)

A live preview lets the people who may see a run open the application that runs on the payer's device. That
application is untrusted code, so it never gets an address on Hive5's own domain. Previews stay off until you
give them another one:

1. Use a domain with a **different registrable name** than Hive5: with Hive5 on `hive.example.com`, take
   `hive-previews.net`, not `previews.example.com` (a sibling could set cookies for Hive5). Hive5 compares the last
   two labels, so it also refuses two names under a shared suffix such as `co.uk`. Use the domain for nothing else.
2. Point the wildcard `*.hive-previews.net` at the server and get a wildcard certificate (it needs the DNS
   challenge of your proxy).
3. Send it to the same port with the `Host` header unchanged:

   ```
   *.hive-previews.net {
     tls {
       dns <your DNS provider>
     }
     reverse_proxy 127.0.0.1:3000
   }
   ```

4. Set `HIVE_PREVIEW_URL=https://*.hive-previews.net` in `.env` and restart.

An address that is not safe is not used: previews stay off, the log says why and the run page says that they are
not set up. For Hive5 on your own computer `http://*.localhost:<port>` works without DNS or a certificate. After
that the owner of a device opens each preview by hand; it closes with the run and after 60 minutes.

A proxy that asks for its own sign-in in front of Hive5 does not cover this domain; Hive5 checks every request
to it.

## Agents on this host

Register the host as **one person's runner** (D60, D53): install `runner.sh` on the host, outside
Docker, and pair it as that person's device. It runs that person's runs with their own provider
login, inside bubblewrap with a seccomp filter, cgroup limits and the egress proxy. On a
one-person install that person is you; on a team install every member adds their own desktop app
or VPS (under D60 a device runs only its owner's runs; enforced from PLQ-573). Steps:
[`RUNNER-VPS.md` → Runner on the server's own host](RUNNER-VPS.md#runner-on-the-servers-own-host).
Right after the first admin is created, Hive5 offers this step on the first screen (the "Add a
device" card on the Dashboard, "Run agents on this server's host", with the command for this
server's address; PLQ-577). It stays there for every admin without a device of their own. The
screen mints a one-time pairing token that pairs the host as the admin's own device; the command
asks for the token on the terminal, so it stays out of the shell history (PLQ-580). After the host
connects, the screen shows the provider login step and when the host reports the login.
In the desktop app the card installs the runner over SSH instead (PLQ-584, D64); the copy-paste
command stays as the fallback. See
[Setup without copying secrets](#setup-without-copying-secrets-d64).

**Claimed with one click (PLQ-590, D64 2b).** When `server.sh` set up the host runner (above), the
card shows **"Run my agents on this host"** instead of the install paths, to the server's **first
admin** only (an owner or admin of the server's first org, the earliest account first: on a fresh
install the account created with the setup token or setup link). One click, once, audited
(`runner.host.claimed`): the server mints a one-time pairing token for that admin
(`useAsMyDevice`), the runner picks it up within about 10 seconds, pairs and becomes the admin's
own device; the card goes on with the provider login. **"Remove the host runner"** stops it
instead (audited `runner.host.removed`; it can no longer be claimed; `server.sh --host-runner`
sets up a new one). "Install another way" shows the SSH and command paths. Other admins see those
paths with a note. The offer is also in Settings → Devices, for a first admin who already has a
device (the desktop app pairs itself). If nobody claims it, nothing happens: it keeps waiting,
with no device and no runs. The server gets no new way to run anything on its host (D60): it can
only hand the waiting runner a one-time pairing token, as any admin can for any VPS (D48).

How it fits with the other D64 paths: the setup link (PLQ-583) creates the first admin, who then
sees the claim on the first screen; the SSH card (PLQ-584) is what "Install another way" leads to,
and it is the path when the host runner was not set up (`--no-host-runner`, an older install, or
the download failed). An install that already has a paired runner on the host is left alone.

Why the `hive-server` container does not run agents itself:
[`HIVE5-CORE.md` §9.9](HIVE5-CORE.md#99-production-server-coordinate-runners-plq-556-d53).

### Upgrading from the server agent runtime

Until D146 `HIVE_LEGACY_SERVER_RUNTIME=1` turned on agents inside the `hive-server` container. That
mode is removed. An install that never set the variable changes nothing.

- **The variable has no effect.** The server starts normally and logs one warning that
  `HIVE_LEGACY_SERVER_RUNTIME` no longer has an effect. Delete it from `.env`, together with
  `HIVE_AGENT_RUNTIME`, `HIVE5_CORE_RUN_AS` and any `HIVE5_CORE_*` value in a `compose.override.yml`:
  the server reads none of them.
- **Before the upgrade** let the running agents finish: a server run still active at the restart is
  interrupted: it ends as failed or waits for "Continue", which then asks for a device. Pair a device for every person who runs agents (the Hive5 app, or
  `runner.sh` on this host for one person, [above](#agents-on-this-host)).
- **Runs that name the server are blocked, not moved.** Continuing, revising or commenting on an old
  server run, and accepting a handoff while your "Run on by default" (Settings → Team limits) is still the server,
  answers that agents do not run on this server any more and offers another device or "Hand off...".
  Choose a device there once. "Continue" with a fresh session works on a device.
- **History stays.** Old server runs, their transcripts, costs and result reviews stay readable, and an
  accepted result of an old server run can still be committed from its worktree in `/data/workspaces`.
  No row is changed or deleted.
- **Provider logins stored on the server** (`/data/users/<user>/<provider>`) are not used any more and
  not deleted automatically. Each person removes theirs in Settings → AI accounts → "Remove server
  login"; an admin can remove every member's. Sign in on the device instead (D64: "Log in to Claude" in
  the desktop app, from Hive5 for a remote runner, or `claude` in a terminal).
- **The image** no longer contains `hive5-core`, bubblewrap, the Claude Code and Codex CLIs or the
  Claude Agent SDK (D178). The old
  daemon state in `/data/core` is not used; you may delete that folder. While it exists, the entrypoint
  gives files of the old per-user session uids back to `node`, so logins and worktrees can be removed.

## Updates and logs

```sh
docker compose pull && docker compose up -d          # new image; migrations run on start
docker compose logs -f hive-server
```

Pin a version with `HIVE_IMAGE_TAG=<version>` to update only when you change it. The data lives in the
volumes `<project>_hive-pg` and `<project>_hive-data` (`<project>` is the directory name unless you
pass `-p`); `docker compose down` keeps them, `down -v` deletes them.

## Backup and restore

Run the commands in the folder with `compose.yml`. They use the default database user and name
(`hive`); with another `POSTGRES_USER` or `POSTGRES_DB`, change them.

### Back up

```sh
docker compose exec -T hive-postgres pg_dump -U hive hive > hive-$(date +%F).sql          # plain SQL
docker compose exec -T hive-postgres pg_dump -U hive -Fc hive > hive-$(date +%F).dump     # or: compressed custom format
```

One of the two is enough. A dump holds the database only. Keep with it:

- `.env`: the secrets stored in the database are encrypted with a key from `SESSION_SECRET`, so
  without the same value they can not be read;
- the volume `<project>_hive-data`: uploaded files are there, not in the database.

Check that the dump is complete: the plain file ends with `-- PostgreSQL database dump complete`
(`tail -n 5 hive.sql`). A plain file that was cut off can restore without an error and with rows missing.

A dump contains everything people wrote, private conversations included. Store it like a password.

### Restore

The dump goes into a new database next to the current one, which stays untouched until the restore
has succeeded. On a new machine put `compose.yml` and the kept `.env` in place first. The Hive5
version must be the one the dump comes from or a newer one; migrations run on start.

```sh
docker compose up -d --wait hive-postgres
docker compose stop hive-server
docker compose exec -T hive-postgres createdb -U hive -T template0 hive_restored

# plain SQL
docker compose exec -T hive-postgres \
  psql -q -v ON_ERROR_STOP=1 --single-transaction -U hive -d hive_restored < hive.sql > /dev/null
# or custom format
docker compose exec -T hive-postgres \
  pg_restore --no-owner --exit-on-error --single-transaction -U hive -d hive_restored < hive.dump
```

Both stop at the first error and then leave `hive_restored` empty. Go on only when the command ended
without an error:

```sh
docker compose exec -T hive-postgres psql -v ON_ERROR_STOP=1 --single-transaction -U hive -d postgres \
  -c 'ALTER DATABASE hive RENAME TO hive_before_restore' \
  -c 'ALTER DATABASE hive_restored RENAME TO hive'
docker compose up -d
```

When you have checked the restored server, delete the old database:
`docker compose exec -T hive-postgres dropdb -U hive hive_before_restore`.

### Restore a dump from 0.1.2 or older

These dumps are complete, but the commands above stop with
`function knowledge_tags_text(text[]) does not exist` (PLQ-938; a dump made after the update to a newer
release does not have the problem). Restore them with `search_path` set to `public`; use these commands in
place of the `psql` / `pg_restore` step above, the other steps stay the same. An error from
`pg_restore` counts too, even when `psql` after it ends normally: then drop `hive_restored` and start again.

```sh
# plain SQL
sed "s/^SELECT pg_catalog.set_config('search_path', '', false);$/SELECT pg_catalog.set_config('search_path', 'public', false);/" hive.sql \
  | docker compose exec -T hive-postgres \
    psql -q -v ON_ERROR_STOP=1 --single-transaction -U hive -d hive_restored > /dev/null
# or custom format
docker compose exec -T hive-postgres pg_restore --no-owner -f - < hive.dump \
  | sed "s/^SELECT pg_catalog.set_config('search_path', '', false);$/SELECT pg_catalog.set_config('search_path', 'public', false);/" \
  | docker compose exec -T hive-postgres \
    psql -q -v ON_ERROR_STOP=1 --single-transaction -U hive -d hive_restored > /dev/null
```

## Notes

- `compose.yml` is versioned in this repository as [`deploy/compose.yml`](../deploy/compose.yml);
  `apps/landing/public/compose.yml` is the copy served at `https://hive5.run/compose.yml`, and a
  test (`apps/landing/src/compose.test.ts`) fails when the two differ.
- The Postgres image and the base image of the server are pinned by digest; dependabot proposes the
  updates. A new Postgres image must keep the major version (17) and the Debian release (`trixie`
  here, `bookworm` in the repository's `docker-compose.yml`): another Debian release brings another
  glibc, and text indexes of an existing volume would need a `REINDEX`.
- The image is pushed by the `server-image` jobs of `.github/workflows/release.yml` on a `v*` tag:
  `:<version>`, and `:latest` for a stable (non pre-release) version. Before the push,
  `scripts/check-server-image.ts` fails the job when a layer contains the Claude Code CLI or the Claude
  Agent SDK (D178); `ci.yml` runs the same check on every pull request. The job that writes the tags
  runs in the `release` environment, which waits for the owner once it is configured (D167,
  `apps/desktop/README.md`, "Release gate"). A new GHCR package is private;
  the owner makes it public once in the package settings so `docker compose pull` works without a
  login.
- When the server can not read the mounted `.env` (a root-owned `0600` file), the entrypoint gives
  it a private copy in the tmpfs `/run/hive-secrets`.
