# Hive5 guide

The full setup and operations guide: local development, self-hosting with Docker, Google login,
building the desktop apps (Linux, macOS, Windows), integrations, Hive5 Core, devices, knowledge,
A2A and MCP. For a short overview see the [README](../README.md).

- Product specification: [`PLAN.md`](PLAN.md)
- Architecture and conventions for module authors: [`ARCHITECTURE.md`](ARCHITECTURE.md)
- Hive5 Core (agent daemon, device runner): [`HIVE5-CORE.md`](HIVE5-CORE.md)
- Desktop (technical details): [`apps/desktop/README.md`](../apps/desktop/README.md)
- Docker deployment: [`docker/README.md`](../docker/README.md)

In the examples below `https://<host>.<tailnet>.ts.net:10000` stands for the public address of your
Hive5 server (here: served in a Tailscale tailnet). Replace it with your own.

## Contents

1. [Requirements](#requirements)
2. [Quick start (dev)](#quick-start-dev)
3. [Scripts](#scripts)
4. [Production with Docker (+ Tailscale)](#production-with-docker--tailscale)
5. [Google login: creating the OAuth client](#google-login-creating-the-oauth-client)
6. [Desktop app](#desktop-app): Linux, [Building on macOS](#building-on-macos), Windows, releases from GitHub Actions
7. [Login in the desktop app](#login-in-the-desktop-app)
8. [Connecting a Claude account](#connecting-a-claude-account)
9. [Integrations: GitHub, Sentry, Linear](#integrations-github-sentry-linear)
10. [Webhooks or polling](#webhooks-or-polling)
11. [Hive5 Core: the agent runtime](#hive5-core-the-agent-runtime)
12. [Agent security](#agent-security)
13. [Devices (runners) and pairing](#devices-runners-and-pairing)
14. [Attachments and files](#attachments-and-files)
15. [Semantic search in knowledge](#semantic-search-in-knowledge)
16. [A2A: agents of other systems](#a2a-agents-of-other-systems)
17. [External agents through MCP](#external-agents-through-mcp)
18. [E2E test (smoke)](#e2e-test-smoke)
19. [Dashboard](#dashboard)
20. [Factory results](#factory-results)
21. [Team limits and handing off work](#team-limits-and-handing-off-work)
22. [What's new in v3](#whats-new-in-v3)
23. [CI](#ci)

## Requirements

- **Node 26** (exact version in `.node-version`, npm from the `packageManager` field; e.g. through `mise`): the server
  runs `.ts` files directly, without a build step. Dependencies have exact versions (no `^`),
  always installed with `npm ci` from `package-lock.json`.
- **Docker** + `docker compose` (Postgres 17 with pgvector; on a host where your user is not in the `docker` group, wrap the commands in `sg docker -c '…'`).
- **Rust stable** (rustup/mise): Hive5 Core (`crates/hive5-core`) and the desktop app (+ the Tauri system
  libraries, below). The Docker image builds Hive5 Core itself (the `rust` stage).

## Quick start (dev)

```bash
npm ci
npm run db:up                 # postgres (pgvector/pg17) on 127.0.0.1:5442
cp .env.example .env          # set SESSION_SECRET; set ALLOW_DEV_LOGIN=1 for local work
npm run dev                   # API :3560 + UI (Vite) :5173 → http://127.0.0.1:5173
npm run core:build            # (optional) Hive5 Core, to pair this machine as a device
```

The server runs no agents (D60, D146). To run them locally, pair a device with the local server: the
desktop app (`npm run desktop:dev`) or `hive5-core pair` and `hive5-core runner` from the built binary.

With `ALLOW_DEV_LOGIN=1` the login screen has a "test login" form (any e-mail, no password).
The first person to log in becomes the organization owner, the next ones members.
The server refuses to start with it when `NODE_ENV=production` or when `HOST` or `HIVE_BASE_URL` is not a
loopback address. With an empty `SESSION_SECRET` a development server generates a random one and keeps it in
`<HIVE_DATA_DIR>/dev-session-secret`.

## Scripts

| script | what it does |
|---|---|
| `npm run dev` | server (watch) + Vite + Hive5 Core (when built) |
| `npm run build` | UI build (`apps/web/dist`, served by the server in production) |
| `npm run typecheck` | TypeScript in all workspaces + plugins |
| `npm run lint` / `lint:fix` | ESLint (typescript-eslint, react-hooks, module boundaries `hive/module-boundaries`) |
| `npm run format` / `format:check` | Prettier (without Markdown and HTML, see `.prettierignore`) |
| `npm run check` | typecheck + lint + format:check + DB-free tests (`test:unit`: web and packages) |
| `npm test` | vitest: server (real Postgres, a separate database per test file), web (happy-dom), packages, plugins |
| `npm start` | production server (`node apps/server/src/main.ts`) |
| `npm run migrate` | apply migrations without starting the server (the server also does it at startup) |
| `npm run smoke` | e2e test of a running server (HTTP + WebSocket, attachments, semantic search, A2A, device runner; optionally UI screenshots) |
| `npm run core:build` / `core:test` | Hive5 Core: `cargo build --release` / `cargo test` (`crates/hive5-core`) |
| `npm run core:sidecar` | Hive5 Core as the desktop app sidecar (`apps/desktop/src-tauri/binaries/hive5-core-<triple>`) |
| `npm run desktop:dev` / `desktop:build` | Tauri app (dev / installer packages) |
| `npm run desktop:build:mac-universal` | universal macOS package (Apple Silicon + Intel) |

## Production with Docker (+ Tailscale)

Without building from source: the published image and `deploy/compose.yml`,
[`SELF-HOSTING.md`](SELF-HOSTING.md). This section builds the image from the checkout.

The `docker compose` stack (project `hive`): `hive-postgres` (volume `hive-pg`, only
`127.0.0.1:5442`) and `hive-server` (`127.0.0.1:3560`, volume `hive-data` = `/data`: attachments,
the code index, organization marketplace items). The image contains the built UI and `git`; agents run
on paired devices, not in the container (D60, D146). Process and permission details:
[`docker/README.md`](../docker/README.md).

```bash
# 1. configuration (.env is shared with dev; in the container NODE_ENV=production and the overrides below)
#    SESSION_SECRET (≥ 32 characters, e.g. `openssl rand -base64 48`), GOOGLE_CLIENT_ID/SECRET,
#    HIVE_ALLOWED_EMAILS (or HIVE_ALLOWED_DOMAINS), HIVE_ORG_NAME,
#    HIVE_PUBLIC_URL (the public https address of the server, used for the OAuth redirect)
$EDITOR .env

#    POSTGRES_PASSWORD: for an existing installation generate and apply a database password (the data stays):
docker/rotate-postgres-password.sh     # ALTER USER through stdin, updates DATABASE_URL/TEST_DATABASE_URL in .env
#    (without POSTGRES_PASSWORD compose does not start; in production the server refuses to start with the default
#    or a short password: agent sessions share the container network, the database password is the only barrier)

# 2. build and start (migrations run at server startup)
sg docker -c 'docker compose -p hive up -d --build'
sg docker -c 'docker exec hive-server node apps/server/src/migrate-cli.ts'   # optional: migration status
curl -s http://127.0.0.1:3560/api/health                                    # {"ok":true,...}
sg docker -c 'docker logs hive-server 2>&1 | grep hive5-core'                # "hive5-core listening on /run/hive5-core/hive5-core.sock"

# 3. HTTPS in the tailnet
tailscale serve --bg --https=10000 http://127.0.0.1:3560
#    → https://<host>.<tailnet>.ts.net:10000
```

The container always sets (regardless of `.env`): `HIVE_BASE_URL` = `${HIVE_PUBLIC_URL}`
(required in `.env`, e.g. `https://<host>.<tailnet>.ts.net:10000`; empty = hive-server refuses to
start) and `ALLOW_DEV_LOGIN=0`: test login is not available in the container (`HIVE_DOCKER_DEV_LOGIN`
no longer has an effect).

**Secrets outside the process environment.** The container reads `SESSION_SECRET` and `GOOGLE_CLIENT_SECRET` from
the mounted `.env` (`/run/secrets/hive-env`, `HIVE_SECRETS_FILE`), and in the process's environment variables
they are empty: an agent cannot read them through `/proc/<pid>/environ`. `X-Forwarded-For` is
trusted only from loopback and the Docker network's gateway (the host; `HIVE_TRUST_PROXY` overrides it, D159), so login and webhook limits
count per real client address.

**First login in production** (to do by hand): without `GOOGLE_CLIENT_ID/SECRET` and
`HIVE_ALLOWED_EMAILS`/`HIVE_ALLOWED_DOMAINS` in `.env` nobody can log in (test login
is off in the container). Create the OAuth client (section below), fill in `.env` and run
`sg docker -c 'docker compose -p hive up -d'`.
Without Google, the first admin is created with an e-mail and a password and the one-time setup
token (D50; [`SELF-HOSTING.md`](SELF-HOSTING.md#one-command-on-a-vps)). Under D64 that token is
not copied: the desktop app reads it over SSH, or the installer prints a setup link
([Setup without copying secrets](SELF-HOSTING.md#setup-without-copying-secrets-d64)).

Update: `git pull && sg docker -c 'docker compose -p hive up -d --build'`. Logs:
`sg docker -c 'docker logs -f hive-server'`. Data: the volumes `hive_hive-pg` and `hive_hive-data`;
backup and restore: [`SELF-HOSTING.md`](SELF-HOSTING.md#backup-and-restore).

## Google login: creating the OAuth client

1. [Google Cloud Console](https://console.cloud.google.com/) → create (or choose) a project.
2. **APIs & Services → OAuth consent screen** (Google Auth Platform → Branding/Audience):
   type **External** (or Internal for Google Workspace), app name "Hive5", contact e-mail.
   Scopes: `openid`, `email`, `profile` (they need no verification). In *Testing* mode add
   the team members' addresses as **Test users**.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application** (also for the desktop app: the server does OAuth),
   - Name: `Hive5`,
   - **Authorized redirect URIs**: `https://<host>.<tailnet>.ts.net:10000/auth/google/callback`
     (for local work you can also add `http://localhost:3560/auth/google/callback`),
   - Authorized JavaScript origins: not needed.
4. Copy the **Client ID** and **Client secret** into `.env`:

   ```bash
   GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=GOCSPX-...
   HIVE_ALLOWED_EMAILS=ala@example.com,bartek@example.com      # or HIVE_ALLOWED_DOMAINS=example.com
   ```

5. `sg docker -c 'docker compose -p hive up -d'` (reloads the configuration). Empty allow
   lists = nobody can log in. The first person to log in becomes the organization
   owner; you change roles in Settings → Members.

**Inviting people without editing `.env` (PLQ-477).** An owner or an admin invites people in
Settings, Members ("Członkowie"), with the "Zaproś" (Invite) button: an e-mail address and a role
(member or admin). The invited person signs in with Google even without an `HIVE_ALLOWED_*` entry, or
opens the invite link and creates an account with a password (D150), and joins the inviting organization
with that role. An invite is valid for 14 days; in the list of pending invites you can send it again (which
renews it and copies it with a new link; the previous link stops working) or cancel it. The invite text
contains a link to the server and a `hive5://join?server=...` link that fills in the server address in the
desktop app. Both carry the single-use token of the invite, so send the text only to the invited person; the
server shows the token once and keeps only its hash. Invites sent before this change have no token: they
work with Google, and for a password you send them again. No e-mail is sent: you copy the text and send it yourself. Note: while the OAuth client
is in *Testing* mode, the invited address must also be added as a **Test user** in the Google Cloud
Console. A person removed from the organization (Members, the remove icon) loses their sessions
and does not come back through the allowlist, only through a new invite. The `HIVE_ALLOWED_*` lists
still work as an option for the server administrator.

## Desktop app

The app (`apps/desktop`, Tauri 2) loads the same UI as the browser and connects to the team's
server. Native features: system notifications (mentions, DMs, approval gates), an unread
counter (badge + tray), closing to the tray, `hive5://` deep links, the session token in the system
keychain (Keychain / Credential Manager / Secret Service).

### Linux

```bash
sudo apt install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
  librsvg2-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev libssl-dev libdbus-1-dev \
  build-essential curl wget file patchelf
npm ci
npm run desktop:dev      # window with hot reload (Vite :5173)
npm run desktop:build    # → apps/desktop/src-tauri/target/release/bundle/{deb,appimage,rpm}/
```

`desktop:dev` loads the UI from `http://127.0.0.1:5173`. The production server (Docker) lets this address in
only explicitly: add `HIVE_CORS_ORIGINS=http://127.0.0.1:5173` to `.env` and restart the container,
or point the dev window at a local `npm run dev` server (`http://127.0.0.1:3560`).

### Building on macOS

You build the macOS package on a Mac (Apple Silicon). Once:

1. **Xcode Command Line Tools**: `xcode-select --install`
2. **Rust** through rustup and the macOS targets:

   ```bash
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh     # then open a new terminal
   rustup target add aarch64-apple-darwin x86_64-apple-darwin          # x86_64 only for the universal/Intel build
   ```

3. **Node 26**: `brew install mise && mise use -g node@26` (or `nvm install 26`, or the installer from nodejs.org).
4. Code and dependencies:

   ```bash
   git clone https://github.com/mateuszpalak/hive5.git && cd hive5
   npm ci
   ```

Build (first the **Hive5 Core** sidecar is created: `cargo build` from `crates/hive5-core`, copied to
`apps/desktop/src-tauri/binaries/hive5-core-<triple>`; for `universal` both targets are joined with `lipo`):

```bash
npm run core:sidecar                     # optionally on its own (desktop:build does it itself)
npm run desktop:build                    # native for Apple Silicon (aarch64)
npm run desktop:build:mac-universal      # universal (Apple Silicon + Intel), needs both targets
# or for Intel: npm run desktop:build -- --target x86_64-apple-darwin
```

Result:

| build | `.app` | `.dmg` |
|---|---|---|
| native | `apps/desktop/src-tauri/target/release/bundle/macos/Hive5.app` | `apps/desktop/src-tauri/target/release/bundle/dmg/Hive5_0.1.0_aarch64.dmg` |
| universal | `apps/desktop/src-tauri/target/universal-apple-darwin/release/bundle/macos/Hive5.app` | `…/universal-apple-darwin/release/bundle/dmg/Hive5_0.1.0_universal.dmg` |

Installation: open the `.dmg` and drag **Hive5** to **Applications** (`hive5://` deep links work
only from the app in `/Applications`). The `hive5-core` sidecar is in `Hive5.app/Contents/MacOS/`:
the app starts it itself (or uses an already running daemon of the same or a newer version).
`HIVE_DESKTOP_SIDECAR=0 npm run desktop:build` builds the app without the sidecar (server client only).

**Gatekeeper (unsigned app):** the package is only ad-hoc signed (no Apple
Developer certificate), so macOS blocks it on the first launch. Pick one:

- in Finder **right-click Hive5.app → Open → Open** (only the first time), or
- `xattr -cr /Applications/Hive5.app` (removes the quarantine attribute after download), or
- System Settings → Privacy & Security → "Open Anyway".

The first launch asks for the **server address**: enter `https://<host>.<tailnet>.ts.net:10000`
(the Mac has to be in the same tailnet: the Tailscale app turned on). You can change the address later
on the login screen ("change server").

The macOS bundle configuration is in `apps/desktop/src-tauri/tauri.conf.json` (`identifier`
`app.hive5.desktop`, icons from `icon.icns`, `bundle.macOS.minimumSystemVersion` 11.0, ad-hoc signature
`signingIdentity: "-"`, deep link scheme `hive`). Distribution outside the team needs a
Developer ID certificate and notarization (the `APPLE_*` secrets in the release workflow).

### Windows

Requirements: Microsoft C++ Build Tools (MSVC), WebView2 (included in Windows 10/11), Rust (rustup), Node 26.
`npm ci && npm run desktop:build` → `apps/desktop/src-tauri/target/release/bundle/{msi,nsis}/`.
On Windows the app is **without Hive5 Core** for now (the daemon has no named pipe transport yet):
it works as a server client, agents work on other devices.

### Releases from GitHub Actions

`.github/workflows/release.yml` (tauri-apps/tauri-action) builds macOS (aarch64 and x86_64), Windows
and Linux after a `v*` tag is pushed and attaches the packages to a **draft** GitHub Release:

```bash
git tag v0.1.0 && git push origin v0.1.0      # then publish the draft in the Releases tab
```

Required repo secret: `TAURI_SIGNING_PRIVATE_KEY` (the content of `~/.tauri/hive-updater.key`, a key
generated during setup; the public one is in `tauri.conf.json`). A key without a password needs no
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: GitHub stores no empty secret, and an unset one reads as empty.
Releases contain signed update packages and
`latest.json`. The app checks for updates on the **configured Hive5 server**
(`<server>/api/desktop/updates/{{target}}/{{arch}}/{{current_version}}`; the server proxies
`latest.json` through `HIVE_DESKTOP_UPDATE_MANIFEST_URL`, D23; the "Preview" channel in Settings →
App adds `?channel=preview` and also gets `latest-preview.json` /
`HIVE_DESKTOP_UPDATE_PREVIEW_MANIFEST_URL`, `apps/desktop/README.md`), and verifies the packages with the public
key from `tauri.conf.json`. A fixed manifest address at build time is set by the repository
variable `HIVE_UPDATER_ENDPOINT` (https, `{{target}}`, `{{arch}}`,
`{{current_version}}` may be used), locally `npx tauri build --config '{"plugins":{"updater":{"endpoints":["https://…"]}}}'`.
Once the repository or its releases are public, you can put
`https://github.com/mateuszpalak/hive5/releases/latest/download/latest.json` there.
Optional: `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`,
`APPLE_PASSWORD`, `APPLE_TEAM_ID` (macOS signing + notarization). The macOS and Linux packages contain
the Hive5 Core sidecar; the release also gets the bare binaries `hive5-core-<platform>.tar.gz`
(a runner without the app: a CI server, a second computer).

**Before tagging (D77):** add the version's "What's new" entry to `apps/web/src/app/whats-new/releases.ts`
(3 to 5 highlights, the smaller changes under `details`) with its English and Polish text in
`releases.messages.ts`, and set the same version in `apps/web/package.json` as in the desktop files below.
People see the entry once after they update; a version without an entry shows nothing.

Release gates: the tag must equal the version in `apps/web/package.json`, `apps/desktop/package.json`, `tauri.conf.json`,
`src-tauri/Cargo.toml` and `crates/hive5-core/Cargo.toml` (D142; otherwise nothing is built); with the Apple secrets the macOS app must
pass `codesign --verify`, and after notarization also `spctl --assess` and `stapler validate`.
A red run = do not publish the draft. The last step attaches `SHA256SUMS.txt` with the hashes of
all release files.


### Release checklist

The steps of a release, as done for 0.1.0. Secrets in GitHub are write-only, so keep a backup of
every key and password outside GitHub (a password manager): without the updater key no installed
app accepts another update, and a lost key means a new pair, a new public key in
`tauri.conf.json` and a manual download for everyone.

**Once per repository:**

1. Updater key: `npx tauri signer generate -w ~/.tauri/hive-updater.key -p "" --ci`, its public
   key (the content of `hive-updater.key.pub`) into `plugins.updater.pubkey` of `tauri.conf.json`
   by a pull request, the private key into the secret:
   `gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/hive-updater.key`.
2. macOS signing (Apple Developer Program, a "Developer ID Application" certificate):
   - `APPLE_SIGNING_IDENTITY`: the certificate's name, e.g. `Developer ID Application: <name> (<team id>)`
     (`security find-identity -v -p codesigning`); `APPLE_TEAM_ID`: the team id in brackets;
     `APPLE_ID`: the Apple Account of the developer team.
   - `APPLE_CERTIFICATE`: Keychain Access → My Certificates → the certificate (with its private
     key under it) → Export as `.p12` with a password; `base64 -i devid.p12 | tr -d '\n' | gh secret set APPLE_CERTIFICATE`,
     the password as `APPLE_CERTIFICATE_PASSWORD`. Delete the `.p12` file afterwards. Keychain
     writes a legacy `.p12` (RC2): `openssl pkcs12` reads it only with `-legacy`, the macOS
     runner imports it as it is.
   - `APPLE_PASSWORD`: an app-specific password (account.apple.com → Sign-In and Security →
     App-Specific Passwords), not the account password. A `notarytool` keychain profile on your
     Mac does not reach CI.
   - Set all six or none: with `APPLE_SIGNING_IDENTITY` but no `APPLE_CERTIFICATE` the macOS build
     looks for a certificate the runner does not have.

**Every release:**

1. On `main`, before the tag: the same version in `apps/web/package.json`,
   `apps/desktop/package.json`, `tauri.conf.json`, `src-tauri/Cargo.toml` and hive5-core
   (`crates/hive5-core/Cargo.toml`, `schema/hive5-core.openrpc.json`; D142), and in both
   `Cargo.lock` files and the Arch `PKGBUILD`, the "What's new" entry (above), a green CI run on that commit.
2. `git tag vX.Y.Z <commit> && git push origin vX.Y.Z`, then watch the run
   (`gh run watch <id> --exit-status`).
3. Check the macOS jobs' "Verify macOS signature and notarization" step: `accepted`,
   `source=Notarized Developer ID` and "The validate action worked!" for both architectures. A
   notice "ad-hoc signed build" or a warning "signed but not notarized" means a secret is missing.
4. If a job fails:
   - "The job was not acquired by Runner … capacity constraints": no macOS runner was free and the
     job was cancelled; re-run only the failed jobs (`gh run rerun <id> --failed`).
   - A bug in the repository (for 0.1.0: the Arch `PKGBUILD`): fix it by a pull request. A re-run
     builds the tag's old commit, so while the release is still a draft delete it and the tag
     (`gh release delete vX.Y.Z --yes --cleanup-tag`, `git tag -d vX.Y.Z`) and tag the new `main`.
     A published release is never retagged: release the next patch version instead.
5. All jobs green (`SHA256SUMS.txt` is skipped after any failure): install the `.dmg` on a Mac,
   it must open without a Gatekeeper warning; then publish the draft
   (`gh release edit vX.Y.Z --draft=false --latest`) and check that
   `releases/latest/download/latest.json` names the new version.
6. Headless runners ("Add VPS", `runner.sh`) do not use this release: they download the static
   musl binaries of `packaging/core/release.sh` (`docs/RUNNER-VPS.md`, "Releasing hive5-core").
   Run it without `--upload` first (needs Docker), then `--upload-only` for the same files, and
   check `curl -sL https://hive5.run/download/core/LATEST`.
7. When `apps/landing` changed since its last deploy: `npm run landing:deploy`; hive5.run serves
   what was deployed, not what is on `main`.

## Login in the desktop app

Google does not allow logging in inside an embedded webview, so:

1. Login screen → **"Sign in with Google"** opens the **system browser**
   (`/auth/google/start?client=desktop…` with PKCE).
2. You log in to Google; the server verifies the account (allow list) and redirects with
   a one-time code (valid 120 s) to the app: through a local port
   `http://127.0.0.1:<port>/auth/callback` (default) or the deep link `hive5://auth?code=…`.
3. The app exchanges the code for a session token (`POST /auth/exchange` with the PKCE verifier) and stores it
   in the system keychain. The browser can be closed.

Logout: user menu → Log out (the token is revoked on the server).

## Connecting a Claude account

Provider logins live on your runners, never on the server (D60, D146). Agents run on the **Claude
account of the person on whose behalf they work** (the caller or the automation owner): every team
member signs in on their own device with their own subscription (Pro/Max):

1. **This computer:** the desktop app, "Log in to Claude" (one click, PLQ-587).
2. **A remote runner:** Hive5 starts the login there and you paste the code claude.ai shows (PLQ-589;
   the device needs a hive5-core with the `provider_login` feature).
3. **A terminal on the runner:** `claude`.

The panel shows the account's e-mail and plan and the **limits** (5 h window, 7 days, Opus/Sonnet: % used and reset
time, as the devices report them). The credentials never leave the device. A login stored on the
server before D60 is not used; Settings → **AI accounts** → "Remove server login" deletes it. Without a connected account agent steps end with a readable error ("connect your Claude
account…"); in a workflow such a step can be **completed manually** and the run continued.

## Integrations: GitHub, Sentry, Linear

Installation: **Marketplace → Apps** (or automatically as a dependency, e.g. the Code Reviewer agent
installs GitHub). Configuration (admin): **Settings → Integrations**: the fields from the plugin manifest,
secrets are encrypted (AES-256-GCM, key from `SESSION_SECRET`) and never displayed,
the Hive5 project ↔ repository / Sentry project mapping, the webhook address to copy,
"Test connection".

Webhook address (the same scheme for all apps):
`https://<host>.<tailnet>.ts.net:10000/api/plugins/<github|sentry|linear>/webhook?org=<organization ID>`
(the exact address with the ID is in the panel). Compatibility alias: `/webhooks/<app>/<orgId>`.
`?org=` is required when the server has more than one organization. A GitHub, Sentry or Linear delivery that
was already processed is answered with `duplicate: true` and starts nothing, also when you redeliver it by hand.

> `tailscale serve` is reachable only in the tailnet: GitHub/Sentry/Linear will not deliver webhooks
> until the server has a public address (e.g. `tailscale funnel --bg --https=10000 http://127.0.0.1:3560`,
> a deliberate decision that exposes the app to the internet; webhook signatures are verified).

| app | settings | webhook |
|---|---|---|
| **GitHub** | `token`: a fine-grained PAT (repo: *Pull requests* RW, *Contents* R, *Metadata* R; *Contents* RW to merge from Hive5) or a GitHub App token; `webhookSecret`; `defaultRepo` (`owner/repo`); `apiUrl` for GitHub Enterprise | repo → Settings → Webhooks → Payload URL = the address above, Content type `application/json`, Secret = `webhookSecret`, events: *Pull requests* |
| **Sentry** | `authToken` (Internal Integration: *Issue & Event* R/W, *Project* R, *Organization* R); `org` (organization slug); `webhookSecret` = the integration's Client Secret; `baseUrl` for self-hosted | Settings → Developer Settings → Internal Integration → Webhook URL = the address above, tick *issue* (and alert rules → "Send a notification via <integration>") |
| **Linear** | `apiKey` (Settings → API → Personal API keys); `team` (team key, e.g. `ENG`); project and status mapping; `webhookSecret`; `pushStatus`; `syncIntervalMinutes` | Settings → API → Webhooks → URL = the address above, events *Issues* and *Comments*; tasks appear on the board (two-way status sync + periodic pull) |

Ready-made automations in the Marketplace: "New Sentry error → task + bugfix workflow", "New PR →
Code Reviewer", "Daily digest at 9:00": after installing, fill in their settings (Marketplace →
item → **Settings**: project, channel). Until then the automation is off and marked
"Needs configuration"; once the settings are saved it turns itself on.

Project repository (git worktrees of agent tasks): **Settings → Projects → project** (GitHub
repository, default branch, Linear/Sentry mappings, archiving) or **Integrations → GitHub →
Project repositories**. Private repositories are cloned with the organization's GitHub token (passed
to git only through the environment, never in the URL or `.git/config`); an agent in the worktree can also push the
branch (`git push`, the credential helper reads `$HIVE_GIT_TOKEN`).

## Webhooks or polling

Webhooks need a public server address. Without one (tailnet only) the
GitHub, Sentry and Linear apps can **poll** the integration API:

- **Settings → Integrations → app → Polling** (admin): turn it on, pick the interval,
  "Check now". Polled events have the same names, data and deduplication keys as
  webhooks, so they feed all existing automations. The first poll only remembers the
  state (fires nothing retroactively); the position is saved, errors lengthen the interval.
- or per automation: the **"Polling"** trigger in the automation editor.
- The integration card shows the mode: **Webhook / Polling / Webhook + polling**, the last delivery
  and errors. The same event from a webhook and from polling runs the automation **once**.

| app | what it polls |
|---|---|
| GitHub | PRs: opened / closed / new commits |
| Sentry | new errors (issues) |
| Linear | created / changed issues |

Reliability: workflow actions have an idempotency key: after a server crash Hive5
checks in the integration whether the action already ran (a hidden marker in the GitHub comment, a
`hive:` reference in Sentry, a deterministic id in Linear); when that cannot be determined, the step goes to
**"Review manually"** (Retry / Mark as done / Reject). Missed scheduled runs
are caught up (the option "After server downtime": skip / once / all, max. 24).

## Hive5 Core: the agent runtime

`hive5-core` (Rust, `crates/hive5-core`, no dependency on herdr) is a daemon that runs sessions of
Claude Code agents (`claude -p` in stream-json mode) and terminals (PTY). Sessions survive a client
disconnect and a Hive5 server restart (the server itself runs no agents, D146); events have a global `seq` and are replayed after a
reconnect. Protocol: JSON-RPC 2.0 over a unix socket (OpenRPC schema:
`crates/hive5-core/schema/hive5-core.openrpc.json`), TS client: `packages/hive5-core-client`.

- **On a device**: the daemon in runner mode (the desktop app sidecar or a standalone
  binary) runs jobs from the server on local repositories, with the user's local Claude Code login and
  limits.
- CLI: `hive5-core server start|status|stop`, `hive5-core ls`, `hive5-core run "…"`,
  `hive5-core attach <session>`, `hive5-core approve`, `hive5-core pair`, `hive5-core runner`.
- **Windows:** transport over a named pipe (`\\.\pipe\hive5-core-<user>`, access only for the
  owner, no remote clients), terminals through ConPTY; the Windows desktop app has
  the sidecar like macOS/Linux.
- **Terminals and session view (desktop):** Settings → Devices → This device → "Sessions on this
  device": "New terminal" (in the mapped repository), live view, "Control" and "Take
  over" (forced), the agent session transcript.

```bash
npm run core:build && crates/hive5-core/target/release/hive5-core --version
npm run core:test
```

## Agent security

- **Agents never run on the server** (D60, D146): a session runs on a device of the person who pays for
  it, with that person's provider login, a clean environment without server secrets and the device's
  sandbox (bubblewrap on Linux, Seatbelt on macOS). A run without a working sandbox says **"No
  sandbox"** on its page (`agent_runs.sandbox`).
- **Remote A2A agents** connect only to public addresses (no loopback, private networks,
  link-local, CGNAT/Tailscale), redirects outside the card's origin are blocked, and credentials go
  only to the card's origin and only over https. The server connects to the address it checked, so a
  DNS answer that changes in between does not help. Exceptions (private addresses, and credentials over
  http): `HIVE_A2A_ALLOWED_PRIVATE_HOSTS=host1,host2`.
- **Integrations and server-read repositories** (D155) connect only to public addresses, integrations only
  over https. A self-hosted GitHub Enterprise, Sentry or git host on a private network needs
  `HIVE_INTEGRATIONS_ALLOWED_PRIVATE_HOSTS=ghe.corp.example,sentry.corp.example`. Repositories given as a
  path on the server or `file://` need `HIVE_REPO_ROOTS=/srv/repos`; without it only a development server
  that listens on and is opened at a loopback address reads them. The data directory is never read.
- Automation **polling parameters** see only the non-secret integration settings (no tokens),
  and polling errors are scrubbed of secret values before they reach the database and the organization.
- Grant the "Full permissions" mode only to trusted agents: the agent can then run any
  commands in its workspace without asking.
- Agent runs from private conversations are seen only by the person who started them, admins and people with
  access to that channel; automations get only the events their owner can see.

## Devices (runners) and pairing

An agent runs on a device of the person who pays for the run: **"My device"** (the preferred one, else
any online) or a specific device. When the device is offline the run waits (`waiting_for_runner`) with
the device name, **"Resume"** and **"Hand off..."**; the server never takes it over (D60, D146).

**Desktop app (macOS / Linux):** Settings → **Devices → This device** →
**"Pair"** (one click, code confirmation) → the **"Share this device"** toggle.
Also there: runner state, local Claude Code login (`claude auth login` on this computer),
the **project → local repository** mapping (folder picker), "Keep running in the background after closing
the app", local sessions with approving/rejecting tool approvals, unpairing and the list of people you
share the device with.

The runner can be chosen per run: in the agent's "Assign task" form, in a workflow step ("Where
the agent runs"), in an automation action, when assigning a task to an agent and per conversation in the chat
(a list in the conversation header: it applies to agents replying to you). Sharing a device with a person
covers their agents (a run always works on behalf of a person).

Pairing with a code/link shows the IP address and the time of the request plus a new device warning; from
the link you have to retype the code shown on the device. A device paired this way gets
"My device" runs only after "Use it as my device" is ticked (or toggled in the device
list). On a device two parallel runs of the same project do not edit one copy:
the second one gets its own git worktree (`<state>/worktrees/<run>`).

Setting up devices without copying secrets (D64): the desktop app pairs itself and adds a VPS
over SSH; from a browser, "Add server (VPS)" shows a command without a secret, and the
machine prints an "Approve in Hive5" link and a code you approve while signed in (PLQ-586). Details: [`RUNNER-VPS.md`](RUNNER-VPS.md).

**Without the app (server, second computer, CI):**

```bash
hive5-core pair --server https://<host>.<tailnet>.ts.net:10000 --name "Ala's laptop"
#   → prints an address and a code; confirm it in Hive5: Settings → Devices → "Pair with code"
#     (or open the link ?pair=<code>)
hive5-core runner --project <project id>=/home/ala/src/repo   # daemon + runner in the foreground
```

The device token is issued once (a `0600` file in the state directory or the keychain in the desktop app).
The `/ws/runner` v2 protocol: numbered events with acknowledgements, resumption after a dropped
connection (2 min), queuing of steer and decisions, forwarding **tool approval requests**:
the person who started the run decides. Runs on a device survive a Hive5 server restart.
The device gets Hive5 tools (knowledge, tasks, chat) through `/mcp/run` with the run token;
attachments through signed links (1 h, refreshed on resume).

## Attachments and files

The chat takes files: the paperclip in the message field, pasting a screenshot, dragging onto the conversation
(up to 10 files per message, size limit `HIVE_ATTACHMENT_MAX_BYTES`, default 25 MiB). Images
have thumbnails and a viewer (arrows, swipe, Esc), audio/video a player, the rest a file card.
The file type is detected from the content; HTML/SVG/JS are always downloaded, never displayed.

- Access = the right to read the channel (checked on every download; removal from the channel immediately
  takes access away). Signed links (`HIVE_ATTACHMENT_URL_TTL_S`, default 300 s) are used to open files
  in the system browser and by runners.
- **Files** (top menu): a search over files from all accessible conversations, a type filter,
  preview and "Show in conversation". Chat search also finds the content of text files.
- Agents get the attachments of the message that started them: text in the prompt, images as images,
  other files as paths; devices download them through signed links and Hive5 Core keeps them in its own folder outside the workspace
  (`<state>/srun/<session>/attachments/<turn>/`).

## Semantic search in knowledge

Knowledge has **hybrid** search: full-text (Postgres) + vector (the local model
`Xenova/multilingual-e5-small`, pgvector), combined with RRF. It finds documents and memories
"by meaning", even without shared words. The UI, the agent tools (`search_knowledge`,
`recall`) and the MCP server use it.

- The model (~120 MB) is downloaded on the first start into `<HIVE_DATA_DIR>/models` (the container needs
  outbound HTTPS) and runs in a separate thread (~200–300 MB RAM). `HIVE_EMBEDDINGS=off` turns it off for
  the whole server: then (and while the model is loading) search falls back to full-text.
- **Settings → Knowledge search**: model and index state (progress), an admin turns semantic search
  on/off for the organization and can **rebuild the index**.
- In the document search: default / hybrid / keywords / semantic mode; hits
  have "words" / "meaning" markers and a relevance score.

### What is indexed (and what is not)

| source | in Knowledge? |
|---|---|
| documents, rules, memory | yes: keywords + meaning |
| the project's repository code | **only once turned on** in **Knowledge → Code** (admin, per project); connecting a repository in Settings → Projects alone indexes nothing |
| chat messages and attachments | no: they have their own chat search; "Save to knowledge" turns a conversation into a document |
| local repo copies on devices (hive5-core) | no: the branch fetched by the server is indexed |

## Code indexing (Knowledge → Code)

A repository connected to a project (`githubRepo`, `repoUrl`, `repoPath` or a mapping in
Integrations → GitHub, the same as for agents) can be searched in Knowledge. An admin turns
this on **separately for every project**; indexed code is visible to all members and agents of the organization
(like project documents), also to people without access to the repository on GitHub.

- The server fetches **only the last commit** of the branch (the project's `defaultBranch` or the repo's default branch)
  into a shallow bare copy `<HIVE_DATA_DIR>/code-index/<project>.git` (private GitHub repo: the token from
  Integrations → GitHub, only in git's environment variables). `repoPath` is read in place
  and must be inside `HIVE_REPO_ROOTS` (D155).
  Nothing is checked out: files are read from the commit tree (`ls-tree` / `cat-file`), so what
  `.gitignore` excludes never gets here.
- Skipped: dependencies and build output (`node_modules`, `vendor`, `dist`, `target`, …), lock files, `*.min.js`,
  maps, binary / non-UTF-8 files, minified files, unsupported extensions (images etc.) and files larger
  than the limit. The UI shows how many files were skipped and why.
- Files are split into chunks at declaration boundaries (functions, classes, methods of large classes,
  markdown headings; comments and decorators stay with the declaration), with a line range and a symbol.
  Search: full-text (identifiers also by camelCase/snake_case parts, paths) +
  semantic with the same local model as documents (when on): RRF fusion.
- Update: every `HIVE_CODE_INDEX_INTERVAL_MIN` (default 15) the server compares the branch head
  (`ls-remote`) with the indexed commit; also after a PR merge (a GitHub integration event) and
  with the "Sync" button. Re-indexing is **incremental** (by blob SHA): unchanged files
  and their vectors stay. Turning it off removes the code from the index and the repository copy.
- Agents: the `search_code` / `read_code` tools (also in the MCP server). `read_code` reads only files
  that are in the index, in the version of the indexed commit.

Resources (measured on the Hive5 repository: ~950 files / 6.5 MB of text, MacBook Air M-series):
sync + chunking ~3 s (5.3 thousand chunks, shallow copy ≈ the repo size without history);
vectors computed in the background after documents and memory, ~8–10 chunks/s on 2 threads (`HIVE_EMBEDDING_THREADS`):
about 10 min for such a repo, then only changed files. In Postgres: ~1.5 KB of vector + the chunk's text
per chunk (~45 MB for the example above, with HNSW and GIN indexes).

| variable | default | |
|---|---|---|
| `HIVE_CODE_INDEX` | `on` | `off` turns code indexing off on the whole server |
| `HIVE_CODE_INDEX_MAX_FILE_KB` | `256` | larger files are skipped |
| `HIVE_CODE_INDEX_MAX_FILES` | `5000` | files per repository |
| `HIVE_CODE_INDEX_MAX_TOTAL_MB` | `40` | text per repository |
| `HIVE_CODE_INDEX_INTERVAL_MIN` | `15` | checking for new commits (`0` = only on demand / after a PR merge) |

## A2A: agents of other systems

Hive5 speaks the **Agent2Agent** protocol (A2A v1.0, backwards compatible with v0.3) in both directions:
**Settings → Integrations → A2A agents**:

- **Publishing Hive5 agents**: a toggle next to an agent publishes it at
  `/a2a/<organization>/<agent>` (card: `…/.well-known/agent-card.json`). The client authenticates with
  an A2A token, which an organization member creates with the **Tokens** button next to the agent. It
  opens only that agent, for at most 90 days or until its owner's password changes; the agent acts on behalf of the token's owner, and later messages in the same `contextId` continue the conversation.
  General API tokens that existed before this change keep working for A2A until they expire or are revoked;
  replace them, because they open the whole API (D157).
- **Remote agents**: an admin adds an agent by its card address (no authentication, a Bearer
  token or an API key in a header; secrets encrypted). Then:
  - in chat: `@<slug>` (suggested in autocomplete): the reply appears in a thread, further
    messages in the thread continue the conversation;
  - in a workflow: the **Agent** step → pick from the "Remote agents (A2A)" group; the result goes to the step output,
    and a request for more information (`input-required`) to "Review manually";
  - Hive5 agents can delegate tasks with the `list_remote_agents` / `delegate_to_remote_agent` tools.
- The **Test** window sends a message and shows the reply and the latest tasks (with cancellation).

## External agents through MCP

The MCP server `hive` (`POST /mcp`, streamable HTTP) gives knowledge, memory, projects and tasks to
any MCP-compatible agent. Token: **Knowledge → MCP** (or Settings → API tokens). Example for
Claude Code:

```bash
claude mcp add --transport http hive https://<host>.<tailnet>.ts.net:10000/mcp \
  --header "Authorization: Bearer <token>"
```

An API token reads and starts work, but it never decides for a person (D151): approving tools or
workflow gates, answering an agent's question and raising an agent's autonomy work only in the Hive5
app. A script that needs a person's answer asks with `hive ask` and a decision token.

## E2E test (smoke)

`scripts/e2e-smoke.ts` checks a running server through HTTP + WebSocket: login of two (three)
users, a public and a private channel with realtime messages, a thread, a DM, a task from a
thread (with a transcript), a move on the kanban, installing Code Reviewer with its dependencies,
the *Feature delivery* workflow (an agent step without a Claude account waits as `blocked` with
`payerBlocked: no_account`, D9 → manual completion → approval gate → approval), a knowledge document (search + `/mcp`), an automation,
**attachments** (upload, permissions, signed link, search by content), **semantic
search** (a document found by meaning or a correct fallback to full-text), **A2A**
(a fake v0.3 agent started by the script: test, mention in chat, publishing a Hive5 agent's
card) and the **device runner** (`hive5-core pair` + `hive5-core runner`, an agent turn and a tool
approval on the device). The **v3** part checks: a reminder (creation → firing and
notification), archiving a temporary channel after the TTL (with a time shift in the test instance's
database), following a thread with "Also send to channel", a "Who can call me" refusal, `!stop`,
the gate rules card (locked until the requirements are met; the agent's opinion does not count),
a channel from the "Incident" template with a document, a document save conflict (409) and Inbox items.
The **agent governance** part checks through the API approval rules, stop rules, autonomy levels,
"Plan first" and decision requests (decision token), and with a fake CLI on a device also real
tool calls: an "Always allow" rule from an approval, the Auto level, a stop rule that
waits for a person even with Full, and a read-only "Plan first" run. Parts that cannot
be run on a given server are listed as skipped (`N ok, M skipped, K failed`).
Without `HIVE_A2A_ALLOWED_PRIVATE_HOSTS=127.0.0.1` on the test server the remote A2A agent tests are
skipped with that hint.

```bash
# a server with ALLOW_DEV_LOGIN=1 on a FRESH database (the script's first user must be the owner)
HIVE_URL=http://127.0.0.1:3560 npm run smoke
npm run smoke -- --screenshots /tmp/hive-shots    # + UI screenshots (Playwright, system Chrome; light/dark, desktop/phone)
# device runner with real Claude Code (local login, 2 short turns):
SMOKE_CLAUDE=$(which claude) HIVE_URL=http://127.0.0.1:3571 npm run smoke
# v3: fast reminders and channel sweeping on a test instance + TTL time shift
#   (server: HIVE_CHAT_REMINDER_TICK_MS=1000 HIVE_CHAT_TTL_SWEEP_MS=1000)
SMOKE_DATABASE_URL=postgres://…/test_instance_db HIVE_URL=http://127.0.0.1:3571 npm run smoke
```

`SMOKE_DATABASE_URL` must point to the **test instance's** database (never the production one): without it
the temporary channel archiving test is skipped.

The device runner uses the binary `crates/hive5-core/target/{release,debug}/hive5-core`
(`SMOKE_HIVE5_CORE_BIN`; without it this part is skipped) and by default the fake Claude CLI
(`crates/hive5-core/tests/fake_claude.py`). `SMOKE_A2A=0` / `SMOKE_DEVICE=0` turn parts off.

## Dashboard

The start page (first navigation item, also on the phone): **"Needs your decision"**
(workflow gates, tool approvals for agents, execution requests, workflow tasks, workflow steps waiting for your account, limit or device, and, listed apart, mentions and DMs
without a reply, with "Approve/Reject/Accept/Open" right from the dashboard), **counters** (Sentry errors
with a 7-day trend, my/team tasks per status, PRs and tasks waiting for review, workflows in
progress/blocked/failed, agents working now, automations with errors, online devices),
**my Claude limits** with a shortcut to "Team limits" and **recent activity**. It updates
live (WebSocket); widgets can be turned on/off and reordered ("Customize the dashboard" in the page's "…" menu), the
project filter is remembered.

## Merging a pull request

A run, and the task it belongs to, shows its pull request: checks, reviews, the commit and what stands in the way.
An organization admin or owner who may read the run can merge it there with **Merge…**. The confirmation shows the full
commit; if the pull request changes before GitHub merges it, nothing is merged. It can also mark the open step
(for example "Deploy") as done.

- The connected GitHub token needs *Contents* and *Pull requests* read and write. Without that the card says so and the rest keeps working.
- GitHub shows the account of that token as the one who merged. Hive5 records the person on the run and in the audit log.
- Hive5 does not merge while a gate of the run is open or was not passed, or while branch protection blocks the pull request.
- Agents, automations, API tokens and MCP clients cannot merge.

## After a deploy

Hive5 can compare the errors in Sentry before and after a merged pull request is deployed. An admin turns it on in
**Settings → Projects → a project → Check after a deploy** and gives the Sentry environment and how long to watch
(1, 4 or 24 hours). It is off at first and looks only at pull requests merged after that.

The run and its task then show **Healthy**, **Regression**, **Not certain** or **Not checked**, with the numbers and links to Sentry.

- A merge is not a deploy. Hive5 waits up to 72 hours for a Sentry release that contains the merge commit **and** a deploy of it.
  In your deploy script: `sentry-cli releases set-commits <version> --auto` (or put the commit in the version) and
  `sentry-cli deploys new --release <version> -e production`.
- The error rate needs sessions (release health) from your SDK, at least 500 before and 500 after. With less it says "Not certain".
- The Sentry token needs *Project: Read*, *Organization: Read* and *Issue & Event: Read*. The repository needs its Sentry project in the project settings.
- A regression waits in "Needs you" for the person who merged. **Create a fix task** makes a task without an assignee, linked to the pull request.
  Hive5 never rolls back and never starts an agent on its own.

## Factory results

**Workflows → Results** shows, for the last 7 to 365 days, a project, a workflow and an agent: merged pull
requests, the time from start to merge, the cost per merged pull request, how many were accepted the first time, rounds of rework
and the time spent waiting for a person. Every number has its definition next to it and opens the pull requests and
runs behind it. It needs the GitHub integration (its token reads the merge time). Pull requests that
agents open themselves are found by a webhook, or when somebody opens the run or its task while they are open. Numbers start with the version that brought this page: nothing is
filled in for earlier work.

## What's new in v3

PLAN §15.1. Inbox and Channel document are preview features
(Settings → Features; the organization can turn them off), the rest works right away.

- **⌘K / Ctrl+K**: a switcher: channels, DMs, agents, tasks, workflows, knowledge documents, pages
  and module commands (e.g. "New channel from template", "Reminders"). Search ignores Polish
  diacritics ("lodz" finds "Łódź"). **⇧⌘K** new message, **Alt+↑/↓** previous/next
  unread channel, **Esc** marks the conversation as read, **⌘/** shortcut list.
- **"Remind me later"** in the message menu (20 min, 1 h, 3 h, tomorrow 9:00, next week,
  custom date) and as a note; the page *Chat → Reminders*, a notification on time, a widget on the
  dashboard and a tab in the Inbox. Only the owner sees reminders.
- **Temporary channels**: an inactivity TTL (Incident: 7 days); an "Archiving in …" counter with
  an "Extend" button, after the time the channel is archived (read-only, stays in
  search), the owner or an admin can restore it.
- **Quiet notifications**: by default only mentions, DMs, followed threads and channels set to
  "All messages"; a bell in the channel header, following/muting a thread, "Also send to
  channel", the "Channels" card in *Settings → Notifications*. Native notifications are held back while
  you work in Hive5 on another device.
- **Agent safeguards**: "Who can call me" (owner / a list of people / channel members /
  nobody), owner commands `!stop`, `!reset`, `!off` (`!on`), the cause of every
  run is recorded; runs from a webhook, an event or another person have no owner authority
  (no private memory of the owner, they write only in their own conversation and in public channels, also in the
  channel document). Watching hooks: back to work on unfinished TODOs, "reply guard",
  re-injecting the task after compaction.
- **Gate rules card**: requirements from the organization, the project and the workflow (min. approvals, roles,
  people, criteria, artifacts, CI checks, independent review) with state and source; the gate waits until
  the card is green. An agent's approval (the `workflow_gate_decide` tool or an opinion recorded by the
  owner) is only an opinion: it never replaces a person. The card is also on the task page.
- **Channel templates** (marketplace kind `channel-template`): Incident, New feature, Sprint,
  Project. "New channel from template" (the "+" menu next to Channels, ⌘K) creates a channel with a document,
  agents, pinned workflows and a TTL.
- **Channel document**: one markdown per channel (a panel next to the conversation), history with restore,
  conflict detection (`expectedRevision`), publishing to knowledge. Agents and external tools
  edit it through MCP with the `canvas_get`, `canvas_set`, `canvas_append` tools.
- **Cost and tokens per turn**: the agent's "Usage and cost" card, the run's turn table, the
  "Agent cost" widget on the dashboard.
- **Inbox**: a dashboard tab (All, Mentions, Threads, Needs decision, Agent activity,
  Reminders, Drafts, Project) with replies in the details panel and the shortcuts j/k/r/e/u/o.
- **Readable agent work log**: rows "action · object · result", collapsed reads,
  highlighted errors, a "Raw log" toggle.

New environment variables (all optional, with safe defaults):
`HIVE_CHAT_REMINDER_TICK_MS` (20000), `HIVE_CHAT_TTL_SWEEP_MS` (600000),
`HIVE_WORKFLOW_GATE_POLL_MS` (60000, 0 turns off refreshing CI checks),
`HIVE_WORKFLOW_PULL_REQUEST_CHECK_MS` (600000, 0 turns off asking GitHub whether open pull requests were merged),
`HIVE_WORKFLOW_DEPLOY_CHECK_MS` (60000, 0 turns off the checks after a deploy).

Known v3 limitations:
- Hook interventions in Hive5 Core and device runs work (CLI hooks through
  `hive5-core hook`), but they do not show up as activity rows yet: they are visible only in
  Agent SDK runs. Devices need a new hive5-core binary (older ones ignore hooks).
- We record the cost from the Claude CLI as the increase of a cumulative value; if the CLI reports cost per
  turn, later turns of multi-turn Hive5 Core runs will be understated (SDK runs are exact).
- "Drafts" in the Inbox cover only replies written in the Inbox panel (the normal chat composer
  does not save drafts on the server).
- Independent review on gates is off by default (turned on by the organization, the project or the node),
  so as not to block one-person organizations.
- Task search in ⌘K asks projects one by one (the current one or up to 8 projects): there is no
  organization-wide task search with one query yet.

## Team limits and handing off work

Settings → **Team limits**: whom you show your Claude limits to (nobody / selected people / the whole
organization), whether you accept jobs, where you run them by default and **"Automatically
accept jobs from…"** (selected people, when you have at least X% of the 5 h window free, with a turn limit).
The **/team** page shows the people who share their limits with you (5 h / 7 day windows, reset, online
devices, whether they accept jobs), requests to you and your requests.

**"Hand off…"** is on a task, an agent run (e.g. when it did not start because of an exhausted
limit: Hive5 proposes it itself), a workflow step and a conversation with an agent: you pick a person (suggestion: the one
with the most free limit), the estimated scope and turn/time limits. The executor gets a notification
and a DM, accepts (choosing the server or a device) or declines. The work runs on **their**
Claude account (the run has `executorUserId`), the result goes back to the requester; the executor sees the run,
decides on tool approvals and can stop it. Who, to whom, when and how much was used: in the audit log.

## CI

`.github/workflows/ci.yml`: lint and format:check, typecheck, UI build, `npm test` (Postgres with pgvector), a compatibility test
with the hive5-core binary, `cargo test` + clippy, uid isolation tests with the daemon as root and Hive5 Core on
Windows. Locally: `scripts/core-root-test.sh` and `scripts/core-windows-check.sh` (in a container).
