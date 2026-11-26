# apps/desktop — Hive desktop (Tauri 2)

The window loads the **same UI as the browser** (`apps/web`). Native features are reached only
through `apps/web/src/platform` (see docs/ARCHITECTURE.md).

| Feature | Implementation |
|---|---|
| Server URL | asked on first run (default `https://minipc.example.ts.net:10000`), stored with `tauri-plugin-store` (`hive.json`) |
| Google login | system browser (`tauri-plugin-opener`) → server → loopback `http://127.0.0.1:<port>/auth/callback` (Rust `start_auth_listener`) or deep link `hive://auth` → `POST /auth/exchange` with PKCE verifier |
| Session token | OS keychain via `keyring` (`secure_get/secure_set/secure_delete`), fallback: plugin-store |
| Deep links | `tauri-plugin-deep-link`, scheme `hive`; `tauri-plugin-single-instance` (feature `deep-link`) routes links to the running instance on Linux/Windows |
| Notifications | `tauri-plugin-notification` |
| Unread badge | `window.setBadgeCount` (JS) + tray tooltip/title (`set_unread`) |
| Tray | show / quit; closing the window hides it to the tray |
| Updates | `tauri-plugin-updater` (+ `tauri-plugin-process` for relaunch) — needs a signing key, see below |

## Requirements

* Rust stable (mise), Node 26.
* **Linux system libraries** (not installed on minipc yet — needs sudo):

  ```bash
  sudo apt install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
    librsvg2-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev libssl-dev libdbus-1-dev \
    build-essential curl wget file patchelf
  ```

* macOS: Xcode command line tools. Windows: WebView2 + MSVC build tools.

## Run

```bash
npm run dev:server        # API on :3560 (or point the app at the minipc server)
npm run desktop:dev       # starts Vite (:5173) and the Tauri window
npm run desktop:build     # .deb/.AppImage/.rpm on Linux, .dmg/.app on macOS, .msi/.exe on Windows
```

In `desktop:dev` the first-run screen asks for the server: use `http://127.0.0.1:3560` for a local
server (CORS allows the Vite dev origin in non-production servers) or the minipc URL (needs
`HIVE_CORS_ORIGINS`, see below).
macOS builds must be made on a Mac (`npm ci && npm run desktop:build`).

## Auto-update

- The updater public key is in `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`. The private
  key was generated with `npx tauri signer generate -w ~/.tauri/hive-updater.key` (no password) on
  the machine that set this up — store it as the GitHub secret `TAURI_SIGNING_PRIVATE_KEY` (and an
  empty `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`). Losing it means existing installs can no longer verify
  updates (generate a new pair and reinstall).
- Release builds (`.github/workflows/release.yml`) pass `--config src-tauri/tauri.release.conf.json`
  (`bundle.createUpdaterArtifacts: true`), so tauri-action uploads signed artifacts + `latest.json`.
  Local `npm run desktop:build` does not need the key.
- The app asks `GET /api/desktop/updates/{{target}}/{{arch}}/{{current_version}}` on its server; the
  server answers 204 (no update) or the Tauri manifest built from `HIVE_DESKTOP_UPDATE_MANIFEST_URL`
  (default in docker compose: the GitHub Releases `latest.json`) or `<HIVE_DATA_DIR>/desktop/latest.json`.
- Settings → Aplikacja → „Sprawdź aktualizacje” shows an error when the check fails (it never claims
  „najnowsza wersja” without an answer).

## Desktop dev against the production server

`npm run desktop:dev` loads the UI from `http://127.0.0.1:5173`. A production server only allows
that origin when it is listed explicitly: add `HIVE_CORS_ORIGINS=http://127.0.0.1:5173` to `.env`
and restart the container — or point the dev window at a local dev server (`npm run dev`,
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
