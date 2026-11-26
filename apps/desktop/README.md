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
server (CORS allows the Vite dev origin in non-production servers) or the minipc URL.
macOS builds must be made on a Mac (`npm ci && npm run desktop:build`).

## Auto-update (configured, disabled until a key exists)

1. `npx tauri signer generate -w ~/.tauri/hive.key` (keep the private key secret).
2. Put the public key into `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`, set
   `bundle.createUpdaterArtifacts: true`.
3. Build with `TAURI_SIGNING_PRIVATE_KEY` (+ `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) in the env.
4. Serve the update JSON at the endpoint in `tauri.conf.json`
   (`/api/desktop/updates/{{target}}/{{arch}}/{{current_version}}` — to be implemented on the server).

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
