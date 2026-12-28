# apps/desktop: Hive5 desktop (Tauri 2)

The window loads the **same UI as the browser** (`apps/web`). Native features are reached only
through `apps/web/src/platform` (see docs/ARCHITECTURE.md).

| Feature | Implementation |
|---|---|
| Server URL | asked on first run (pre-filled from `VITE_HIVE_DEFAULT_SERVER_URL` at build time, e.g. `https://<host>.<tailnet>.ts.net:10000`; empty when not set), checked from Rust (`probe_server`), stored with `tauri-plugin-store` (`hive.json`); the app reloads after a change |
| Webview security | `src-tauri/src/webview_guard.rs`: the main window is built in Rust (`create: false` in the config). CSP = fail-closed base from `tauri.conf.json` + the configured server's exact origin (http(s) and ws(s)) added to `connect-src` / `img-src` / `media-src` on every HTML load. Navigation outside the app is cancelled; allowed URLs (`https:`, `mailto:`, `http:` only for loopback or the configured server) go to the system browser; no new windows. The webview has no opener permissions: links leave through the `open_external` command |
| Google login | system browser (`open_external`) → server → loopback `http://127.0.0.1:<port>/auth/callback` (Rust `start_auth_listener`) or deep link `hive5://auth` → `POST /auth/exchange` with PKCE verifier |
| Session token | OS keychain via `keyring` (`secure_get/secure_set/secure_delete`), fallback: plugin-store |
| Deep links | `tauri-plugin-deep-link`, scheme `hive5`; `tauri-plugin-single-instance` (feature `deep-link`) routes links to the running instance on Linux/Windows |
| Notifications | `tauri-plugin-notification` |
| Unread badge | `window.setBadgeCount` (JS) + tray tooltip/title (`set_unread`) |
| Tray | show / quit; closing the window hides it to the tray. On macOS the menu-bar icon is a monochrome template image (`src-tauri/icons/tray/macos-template.png`, rendered from `assets/tray-template.svg` by `scripts/tray-icon.sh`, PLQ-492) that follows the light / dark menu bar; Windows / Linux use the coloured app icon |
| Installer art (PLQ-790) | the macOS DMG background (arrow from the app to Applications, 1x and 2x in one TIFF), the Windows NSIS header / sidebar and WiX banner / dialog BMPs and the multi-size `icon.ico` (16 to 256 px) are rendered from `assets/installer/*.svg` and `src-tauri/icons/icon.png` by `scripts/installer-art.sh` (needs `rsvg-convert`, ImageMagick `magick` and macOS `tiffutil`) |
| Language (PLQ-485, D42) | the tray menu, the native confirmations, the unread tooltip, the macOS app menu and the folder picker's default title follow the app language: the web app sends its effective language (`UserSettings.locale`, 'system' resolved) with `set_locale` on load and on every change; `src-tauri/src/i18n.rs` holds the en / pl strings; English until the web app reports. Notification text comes from the web app / server; the buttons of the other native dialogs follow the OS language |
| Native confirmations (D166) | `src-tauri/src/confirm.rs`: a dialog opened from Rust, which the web app can neither skip nor answer, before a terminal is used (once per folder and app run), before a new device token pairs this computer, before an SSH host key is trusted, and before commands run on an SSH host (once per host and app run). Typing works only into a terminal opened or taken over that way |
| WebKitGTK's DMA-BUF renderer (PLQ-500) | on Linux the app sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` for itself as the first thing it does, before GTK and any thread start, unless the variable already has a value, also an empty one (`src-tauri/src/webkit_env.rs`); the renderer can show a blank or flickering window on Wayland. `WEBKIT_DISABLE_DMABUF_RENDERER=0 hive-desktop` turns the renderer on; WebKit reads every other value, also an empty one, as off |
| Updates | `tauri-plugin-updater` from Rust (`src-tauri/src/updates.rs`, commands `app_update_check` / `app_update_install`; `app_update_method` says whether this install can update itself, D198) against the configured server (D23) + `tauri-plugin-process` for relaunch; needs a signing key, see below |
| Hive5 Core (local agents, device runner) | bundled sidecar `hive5-core` (`src-tauri/src/core.rs`), see below |
| Guide on the desktop (PLQ-692, D111) | `src-tauri/src/companion.rs`: an optional second window `companion` (transparent, no frame, always on top, not in the taskbar) that loads `companion.html` from the web build. Off by default; Settings → App turns it on, picks the size and resets the position. Settings and the last position live in `<app data>/companion.json` (this computer only); a position off every screen falls back to the bottom-right corner of the main screen. The main window sends the Guide's name, avatar and an unread dot (`companion_set_look`); a click calls `companion_open_guide`, which opens or closes the small `guide-chat` window (D112): the web app at `/guide-chat` in a reduced shell, beside the companion, with the main window's capability and the same webview guard. There is no hide button; only Settings switches the companion off. macOS needs `macOSPrivateApi` for the transparent window. On Linux Wayland the compositor decides position and stacking |
| Local server through Docker (PLQ-526) | `src-tauri/src/local_server.rs`, commands `local_server_status` / `local_server_start` / `local_server_stop` / `local_server_setup_token`, web side `platform.localServer` (`apps/web/src/platform/local-server.ts`, zod-checked replies). `deploy/compose.yml` is compiled in and written to `<app data>/local-server/compose.yml` on every start; `.env` there is created once (mode 0600: random `POSTGRES_PASSWORD` / `SESSION_SECRET` / `HIVE_SETUP_TOKEN`, `HIVE_BIND=127.0.0.1`, port 3000 or the next free one) and never rewritten. Compose project `hive5-local`; `docker` (or `podman`) is looked up on PATH and in the Docker Desktop / OrbStack / Homebrew / Rancher / Podman locations (`HIVE_DOCKER_BIN` overrides) and run with a direct argv, timeouts and bounded output. Stop keeps the data; the containers restart with the engine (`restart: unless-stopped`). Real Docker check: `HIVE_LOCAL_SERVER_IT_TAG=<tag> cargo test real_docker -- --ignored --nocapture` with a server image tagged `ghcr.io/mateuszpalak/hive5-server:<tag>` |

## Hive5 Core sidecar (PLAN §4b, docs/HIVE5-CORE.md §12)

- The daemon `crates/hive5-core` is bundled as `bundle.externalBin` from a **separate merge config**
  `src-tauri/tauri.sidecar.conf.json`; binaries are named by target triple:
  `src-tauri/binaries/hive5-core-<triple>[.exe]` (git-ignored). `npm run desktop:dev|desktop:build`
  go through `scripts/tauri.ts`, which builds the sidecar with cargo when it is missing/stale and adds
  `--config src-tauri/tauri.sidecar.conf.json` (`HIVE_DESKTOP_SIDECAR=0` skips it). Plain
  `cargo check` / `cargo test` of `src-tauri` never needs the binary. CI builds it per target before
  `tauri-action` (`.github/workflows/release.yml`) and also attaches `hive5-core-<triple>.tar.gz|zip`.
- On start the app reuses a running daemon (same or newer version) or spawns `hive5-core daemon
  --runner` (it detaches and keeps running after the app quits unless "Keep running in the background after closing
  the app" is off → `server.stop {drain}` on quit). PATH for the daemon includes `~/.local/bin`,
  `/opt/homebrew/bin` … so GUI launches find `claude`. Folders that agent sessions can write
  (`~/.claude`, so the old `~/.claude/local` install too, `~/.config/claude`, `~/.codex`, the temp
  folders, the daemon state dir, the daemon's `workspaceRoots` (all of `HOME` when none are set, except the program folders
  `~/.local/bin`, `~/.local/share` and `~/bin`, which every sandbox keeps read-only, D125)
  and the runner's mapped projects, repos and clone root) are left out of that PATH, as are relative
  entries. A `claude` or `hive5-core` found on PATH is run only when every hop of it (links
  followed one at a time) stays outside those folders, belongs to the user or root and passes no
  world-writable folder that is not sticky (PLQ-761). The link itself is what runs. A binary in
  such a folder works only when named explicitly (`HIVE_CLAUDE_BIN`, `HIVE5_CORE_BIN`).
- Tauri commands (`src/commands.rs`, PLQ-423) are typed with `tauri-specta`: one command per
  intent (`core_info`, `core_start`, `core_stop`, one `core_session_*` / `core_terminal_*` /
  `core_herdr_*` command per daemon method the UI uses, no generic daemon passthrough),
  `core_runner_configure` / `core_runner_disable` / `core_runner_status` / `core_runner_paired`
  (device token in the OS keychain, key `runner.deviceToken`), `core_set_keep_running`,
  `claude_status` (`claude auth status --json`), `pick_folder`, `check_repo_path`, `device_info`,
  plus the keychain, login, link, server-probe, host-metrics and update commands. Arguments and
  results are the types in `src/ipc.rs`; every command fails with the tagged `CommandError`
  (`src/error.rs`). Events: `core://event`, `core://terminal-output`, `core://state`. The web UI
  uses them only via `platform` (`apps/web/src/platform/`).
- **Command permissions (PLQ-692)**: every app command needs a grant. `build.rs` reads the
  command list from `src/commands/mod.rs` for the app ACL manifest; `permissions/main-window.toml`
  grants every command except three to the main window and `permissions/companion-window.toml`
  grants only `companion_look` / `companion_open_guide` to the companion window
  (`capabilities/companion.json`, no keychain, Core, store or opener). A new command goes into one
  of the two sets; `cargo test` fails otherwise. `permissions/autogenerated/` is written by the
  build and not committed.
- **TypeScript bindings**: `apps/web/src/platform/bindings.ts` is generated from the command
  signatures and committed. After changing a command or an `ipc.rs` type run
  `npm run desktop:bindings`; `cargo test` (and CI) fails while the file is stale.
- Settings → Devices → **This device**: "Pair this device" (the app requests a pairing,
  you confirm the code in the app, the token goes to the keychain and the daemon), "Share this
  device", local Claude Code login, project → local repository mapping, background mode.

## Requirements

* Rust stable (mise), Node 26.
* **Linux system libraries** (needs sudo to install):

  ```bash
  sudo apt install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
    librsvg2-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev libssl-dev libdbus-1-dev \
    build-essential curl wget file patchelf
  ```

* macOS: Xcode command line tools. Windows: WebView2 + MSVC build tools.

## Run

```bash
npm run dev:server        # API on :3560 (or point the app at a running Hive5 server)
npm run desktop:dev       # starts Vite (:5173) and the Tauri window
npm run desktop:build     # .deb/.AppImage/.rpm on Linux, .dmg/.app on macOS, .msi/.exe on Windows (with the hive5-core sidecar)
```

In `desktop:dev` the first-run screen asks for the server: use `http://127.0.0.1:3560` for a local
server (CORS allows the Vite dev origin in non-production servers) or a production server URL (needs
`HIVE_CORS_ORIGINS`, see below).
macOS builds must be made on a Mac (`npm ci && npm run desktop:build`).

## Arch Linux / Omarchy package (PLQ-499)

A native pacman package (`hive5-<version>-<rel>-x86_64.pkg.tar.zst`) is made from the Linux `.deb`
(nothing is compiled on the Arch machine). The files are in `packaging/arch/`: `PKGBUILD`, the
launcher `hive-desktop.sh`, `hive5.install`, `build.sh` and `test.sh`.

Build it on any Linux host with Docker (e.g. Ubuntu):

```bash
npm run desktop:build -- --bundles deb   # Hive5_<version>_amd64.deb with the hive5-core sidecar
npm run desktop:arch                      # = packaging/arch/build.sh [path/to/.deb] [--no-test]
# without docker group membership: sg docker -c 'npm run desktop:arch'
```

`build.sh` runs `makepkg` as a non-root user in an `archlinux` container, then `namcap`, writes the
package and its `.sha256` to `apps/desktop/src-tauri/target/release/bundle/arch/` (`HIVE5_ARCH_OUT`
changes it) and runs `test.sh` in a fresh container: `pacman -U`, file list, `ldd` (no missing
libraries), `desktop-file-validate`, the `hive5://` handler, the DMA-BUF variable as the web process
gets it (launcher and deep-link start), a short launch under Xvfb and `pacman -R`. Release builds attach the package too (`release.yml`, linux-x64).

Install on Arch / Omarchy (the runtime dependencies come from the official repositories):

```bash
sha256sum -c hive5-*.pkg.tar.zst.sha256
sudo pacman -U hive5-*.pkg.tar.zst
hive-desktop             # or "Hive5" in the app launcher
sudo pacman -R hive5     # uninstall
rm -f ~/.local/share/applications/hive-desktop-handler.desktop   # per-user hive5:// handler the app wrote
```

What the package contains:

- `/usr/bin/hive-desktop`: a launcher that runs `/usr/lib/hive5/hive-desktop` and changes nothing in
  the environment; the app itself handles `WEBKIT_DISABLE_DMABUF_RENDERER` (table above).
- `/usr/lib/hive5/package-manager`: the word `pacman`. The app reads it and offers no in-app update.
- `/usr/lib/hive5/hive5-core` (the sidecar, next to the app) and the symlink `/usr/bin/hive5-core`.
- `Hive5.desktop` with `MimeType=x-scheme-handler/hive5` and the icons in the hicolor theme.
- `/usr/share/licenses/hive5/NOTICE` (Apache-2.0 itself is in the `licenses` package).

Notes:

- **Tray**: the tray icon needs a StatusNotifier host. On Omarchy / Hyprland that is Waybar's
  `tray` module. Without a host, closing the window still hides the app; start `hive-desktop`
  again to bring the window back (single instance).
- **Deep links that start the app**: on its first start the app registers a per-user `hive5://`
  handler (`~/.local/share/applications/hive-desktop-handler.desktop`) that runs
  `/usr/lib/hive5/hive-desktop` directly, without the launcher; both starts behave the same. Links
  that arrive while the app runs go to the running instance.
- **Keychain**: the session token goes to the Secret Service (`gnome-keyring`, KWallet or
  KeePassXC); without one the app falls back to its plugin store.
- **Updates**: the in-app updater cannot update a pacman install, so Settings → App shows how to
  update instead of the check and the channel, and the app refuses the update commands (D198). Run
  the install command from hive5.run again or install a newer package with `sudo pacman -U`.

## Release workflow (`.github/workflows/release.yml`)

- A tag `v*` (`git tag v0.1.0 && git push origin v0.1.0`) builds the app for macOS (Apple Silicon and
  Intel), Windows and Linux, each with the hive5-core sidecar, and attaches the bundles, the plain
  hive5-core binaries, the Arch package and `SHA256SUMS.txt` to a **draft** GitHub Release that is
  published by hand. A red run means: do not publish the draft.
- Four stages (D168): `desktop-build` compiles everything without secrets and without write access
  (for macOS only the binaries); `desktop-sign` runs `tauri bundle` for macOS (Developer ID,
  notarization, updater signature) and `tauri signer sign` for the Linux and Windows files, with only
  the Tauri CLI installed, no dependency scripts and no caches; `release-draft` writes `latest.json`
  (`scripts/desktop-release-manifest.ts`) and `SHA256SUMS.txt` and creates the draft. A
  `workflow_dispatch` run stops after `desktop-build`: use it to test the build.
- Gates: the tag must equal the one app version (D77: `apps/desktop/package.json`,
  `tauri.conf.json`, `Cargo.toml`, `apps/web/package.json`); with the Apple secrets the macOS app
  must pass `codesign --verify` (and Gatekeeper / stapler when notarized).
- Secrets: `TAURI_SIGNING_PRIVATE_KEY` (+ empty `..._PASSWORD`), optional `APPLE_CERTIFICATE`,
  `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`,
  `APPLE_TEAM_ID` (signing and notarization). Optional variable `HIVE_UPDATER_ENDPOINT` (see below).
- The `server-image` jobs build `apps/server/Dockerfile` natively on amd64 and arm64 and push one
  multi-arch `ghcr.io/mateuszpalak/hive5-server:<version>` (and `:latest` for a stable tag); only
  they get `packages: write`. Each platform's build is checked for Anthropic's proprietary packages
  before the push (D178, `scripts/check-server-image.ts`). The per-platform images are pushed by digest, without a tag; the tags
  are written by the `server-image-manifest` job. The static runner binaries behind https://hive5.run/runner.sh come
  from `packaging/core/release.sh`, not from this workflow.

### Release gate (D167): settings the owner applies once

The `desktop-sign` jobs (signing secrets) and the `server-image-manifest` job (`:<version>` and `:latest`)
run in the GitHub environment `release`. **The environment protects nothing until the settings below
exist**: GitHub creates a referenced environment by itself, without a reviewer and without secrets of
its own, and the jobs then start right away. Do the steps in this order.

1. **Environment.** Settings → Environments → New environment (or open it if a run already created
   it), name `release`:
   - Required reviewers: on, `mateuszpalak`. "Prevent self-review": **off** while there is one
     maintainer, otherwise nobody can approve.
   - "Allow administrators to bypass configured protection rules": **off**.
   - Deployment branches and tags: "Selected branches and tags", one **tag** rule `v*`, no branch.
2. **Secrets.** Add the signing secrets to that environment (Environment secrets):
   `TAURI_SIGNING_PRIVATE_KEY`, `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`,
   `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` (and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` when the key has one). GitHub never shows a stored value, so
   take them from the originals. Then **delete the repository secrets with the same names**
   (Settings → Secrets and variables → Actions): while they exist, a workflow on any branch can read
   them without the environment.
3. **Tag rulesets.** Settings → Rules → Rulesets → New tag ruleset, both Active, target `v*`:
   - `release tags: create`: "Restrict creations", bypass list: Repository admin.
   - `release tags: immutable`: "Restrict updates", "Restrict deletions" and "Block force pushes",
     empty bypass list. A failed release then needs a new version, not a moved tag.
4. **`main`.** Settings → Branches → rule for `main`: "Require a pull request before merging" (with
   one maintainer keep 0 approvals: nobody can approve their own pull request), "Require status
   checks to pass" with the jobs of `ci.yml`, and "Do not allow bypassing the above settings".
5. **Image package.** Package `hive5-server` → Package settings → Manage Actions access: only this
   repository.

Check the result with `gh api repos/mateuszpalak/hive5/environments/release` (it lists
`required_reviewers` and `can_admins_bypass: false`), `gh api repos/mateuszpalak/hive5/rulesets` and
`gh secret list` (no signing secret left at the repository level). On the next `v*` tag the run must
stop at "Waiting for review" before the `desktop-sign` jobs and again before `server image manifest`.
Compare the tag's commit with `main` before you approve.

What the gate does not stop: the workflow's own `GITHUB_TOKEN` can ask for `packages: write` in any
job, so somebody who can push a changed workflow to a branch can still write to the package without
the environment. Whoever holds an administrator token can change all of these settings. Self-hosters
who don't want to follow `:latest` pin `HIVE_IMAGE_TAG` (`docs/SELF-HOSTING.md`).

## Auto-update

- The updater public key is in `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`. The private
  key was generated with `npx tauri signer generate -w ~/.tauri/hive-updater.key` (no password) on
  the machine that set this up; store it as the GitHub secret `TAURI_SIGNING_PRIVATE_KEY` (and an
  empty `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`). Losing it means existing installs can no longer verify
  updates (generate a new pair and reinstall).
- Release builds (`.github/workflows/release.yml`) pass `--config src-tauri/tauri.release.conf.json`
  (`bundle.createUpdaterArtifacts: true`) when they bundle the macOS app, sign the other files with
  `tauri signer sign`, and publish them with `latest.json`.
  Local `npm run desktop:build` does not need the key.
- The app asks `GET /api/desktop/updates/{{target}}/{{arch}}/{{current_version}}` on the server it is
  configured for (endpoint built at runtime in `updates.rs`; a build-time `plugins.updater.endpoints`,
  e.g. from the `HIVE_UPDATER_ENDPOINT` repository variable, wins, D23); the
  server answers 204 (no update) or the Tauri manifest built from `HIVE_DESKTOP_UPDATE_MANIFEST_URL`
  (default in docker compose: the GitHub Releases `latest.json`) or `<HIVE_DATA_DIR>/desktop/latest.json`.
- `requireSignedVersion` is on: the version a manifest announces must equal the version inside the
  signature of the package, so a server cannot offer an older signed package as a new version. The
  Tauri CLI writes that version when it signs; all packages from 0.1.0 on have it. A package signed
  without it is refused.
- Settings → App → "Check for updates" shows an error when the check fails (it never claims
  "latest version" without an answer).
- **Update channel** (PLQ-436): Settings → App → "Update channel: Stable / Preview" (per
  device, `localStorage` `hive.update.channel`). `app_update_check` takes `channel` (closed enum
  `stable | preview`); preview adds `?channel=preview` to the server endpoint. The server then also
  reads the preview manifest (`HIVE_DESKTOP_UPDATE_PREVIEW_MANIFEST_URL`, else `latest-preview.json`
  next to `HIVE_DESKTOP_UPDATE_MANIFEST_URL`, plus `<HIVE_DATA_DIR>/desktop/latest-preview.json`)
  and serves whichever of preview / stable is newer (no preview manifest = stable updates). A
  build-time endpoint has no channel. Note: GitHub's `releases/latest/…` never points at a
  pre-release, so publish `latest-preview.json` as an asset of the latest stable release or set the
  preview URL explicitly.

## Desktop dev against the production server

`npm run desktop:dev` loads the UI from `http://127.0.0.1:5173`. A production server only allows
that origin when it is listed explicitly: add `HIVE_CORS_ORIGINS=http://127.0.0.1:5173` to `.env`
and restart the container, or point the dev window at a local dev server (`npm run dev`,
`http://127.0.0.1:3560`), which allows the Vite origin automatically.

## Mobile (future)

The crate is already a library (`staticlib`/`cdylib`, `#[tauri::mobile_entry_point]`), desktop-only
plugins are behind `cfg(desktop)` and the web UI is responsive. When ready:

```bash
cd apps/desktop
npx tauri android init     # needs Android SDK/NDK, JDK 17
npx tauri ios init         # macOS + Xcode
npx tauri android dev      # TAURI_DEV_HOST is honoured by apps/web/vite.config.ts
```

Then add `plugins.deep-link.mobile` entries (e.g. `{ "scheme": ["hive"], "appLink": false }` or an
https App Link for your domain) and a `capabilities/mobile.json` if mobile-only permissions are needed.
The keychain commands return an error on mobile, so the token falls back to plugin-store (move to a
mobile secure-storage plugin before release).
