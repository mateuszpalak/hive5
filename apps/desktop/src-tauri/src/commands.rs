//! Every Tauri command the webview can invoke (PLQ-423).
//!
//! - One command per intent with typed arguments and results; there is no generic passthrough to
//!   the daemon. Each hive5-core method the UI uses has its own `core_*` command, and the daemon
//!   connection only sends [`crate::core::Method`]s.
//! - Every command returns `Result<_, CommandError>` (`error.rs`), a tagged union the web UI
//!   handles exhaustively.
//! - [`builder`] collects them for both the invoke handler and the TypeScript bindings
//!   (`apps/web/src/platform/bindings.ts`); the `bindings_are_up_to_date` test fails when the
//!   committed file differs from what these signatures generate. Regenerate with
//!   `npm run desktop:bindings`.
//!
//! Mobile builds have no daemon, keychain or updater: those commands answer
//! `CommandError::Unsupported` / `CoreUnavailable` (or an empty result where the UI expects one).

use tauri::{AppHandle, Manager};

use crate::error::{CommandError, CommandResult};
use crate::ipc::{
    AppUpdateInfo, ApprovalDecision, AttachMode, CoreAttachment, CoreInfo, CoreRunnerInfo, DeviceHerdrSettings, HostMetrics, LocalClaudeStatus,
    LocalCoreSession, LocalDeviceInfo, LocalHerdrStatus, LocalServerStatus, RunnerConfigureInput, SecureKey, TailscaleStatus, TerminalStartInput,
    UpdateChannel, VpsHostKey, VpsInstallArgs, VpsInstallResult, VpsProbe, VpsServerInstallArgs, VpsServerInstallResult,
};

#[cfg(desktop)]
use crate::core::{self as hive5_core, CoreManager};

#[cfg(mobile)]
const NO_CORE: &str = "Hive5 Core is not available on this device";

#[cfg(mobile)]
fn no_core<T>() -> CommandResult<T> {
    Err(CommandError::core_unavailable(NO_CORE))
}

#[cfg(mobile)]
fn unsupported<T>(what: &str) -> CommandResult<T> {
    Err(CommandError::unsupported(format!("{what} is not available on this device")))
}

// ---- keychain (session token only) --------------------------------------------------------------

#[tauri::command]
#[specta::specta]
pub fn secure_get(key: SecureKey) -> CommandResult<Option<String>> {
    #[cfg(desktop)]
    return crate::secure::get(key.as_str());
    #[cfg(mobile)]
    {
        let _ = key;
        unsupported("The keychain")
    }
}

#[tauri::command]
#[specta::specta]
pub fn secure_set(key: SecureKey, value: String) -> CommandResult<()> {
    #[cfg(desktop)]
    return crate::secure::set(key.as_str(), &value);
    #[cfg(mobile)]
    {
        let _ = (key, value);
        unsupported("The keychain")
    }
}

#[tauri::command]
#[specta::specta]
pub fn secure_delete(key: SecureKey) -> CommandResult<()> {
    #[cfg(desktop)]
    return crate::secure::delete(key.as_str());
    #[cfg(mobile)]
    {
        let _ = key;
        unsupported("The keychain")
    }
}

// ---- login, links, server ------------------------------------------------------------------------

/// Start a one-shot HTTP listener on 127.0.0.1 for the Google login redirect; returns its port.
/// The callback URL is emitted to the webview as the `auth-callback` event.
#[tauri::command]
#[specta::specta]
pub fn start_auth_listener(app: AppHandle) -> CommandResult<u16> {
    #[cfg(desktop)]
    return crate::auth_listener::start(app);
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported("Sign-in through the system browser")
    }
}

/// Open a link outside the app (system browser / mail client): `https:`, `mailto:`, and plain
/// `http:` only for loopback or the configured server (see `webview_guard::external_open_allowed`).
#[tauri::command]
#[specta::specta]
pub fn open_external(app: AppHandle, url: String) -> CommandResult<()> {
    crate::webview_guard::open_external(&app, &url)
}

/// Check that an address is a Hive5 server (`GET /auth/config`) before the UI saves it; the
/// webview's CSP only reaches the server it is already configured for.
#[tauri::command]
#[specta::specta]
pub async fn probe_server(url: String) -> CommandResult<()> {
    #[cfg(desktop)]
    return crate::webview_guard::probe_server(&url).await;
    #[cfg(mobile)]
    {
        let _ = url;
        unsupported("Checking the server")
    }
}

/// Unread counter → tray tooltip/title (the dock/taskbar badge is set from JS).
#[tauri::command]
#[specta::specta]
pub fn set_unread(app: AppHandle, count: u32) -> CommandResult<()> {
    #[cfg(desktop)]
    crate::tray::set_unread(&app, count);
    #[cfg(mobile)]
    let _ = (app, count);
    Ok(())
}

/// The app language the web app resolved (`UserSettings.locale`, 'system' already resolved):
/// rebuilds the tray menu, the unread tooltip and the macOS app menu in it (`i18n.rs`, PLQ-485).
/// Sent when the web app loads and whenever the language changes; English until then.
#[tauri::command]
#[specta::specta]
pub fn set_locale(app: AppHandle, locale: crate::i18n::AppLocale) -> CommandResult<()> {
    app.state::<crate::i18n::ShellLocale>().set(locale);
    // Always rebuilt, not only on a change: the web app sends only real changes, and when a
    // rebuild fails it resends the same language, which must retry the rebuild.
    #[cfg(desktop)]
    crate::tray::apply_locale(&app).map_err(|e| CommandError::io(e.to_string()))?;
    Ok(())
}

/// The web side has painted the startup splash (or, without a splash, the app): show the main
/// window, which was kept hidden / invisible until its first frame was ready (`startup.rs`,
/// PLQ-469). Idempotent: later calls only log.
#[tauri::command]
#[specta::specta]
pub fn app_window_reveal(app: AppHandle, source: crate::startup::RevealSource) -> CommandResult<()> {
    crate::startup::reveal(&app, source.as_str());
    Ok(())
}

// ---- Hive5 Core: lifecycle and app settings -------------------------------------------------------

/// Daemon availability, connection, version and the app's core settings.
#[tauri::command]
#[specta::specta]
pub async fn core_info(app: AppHandle) -> CommandResult<CoreInfo> {
    #[cfg(desktop)]
    return Ok(app.state::<CoreManager>().info(&app).await);
    #[cfg(mobile)]
    {
        let _ = app;
        Ok(CoreInfo {
            installed: false,
            connected: false,
            socket: String::new(),
            state_dir: String::new(),
            sidecar: None,
            version: None,
            daemon_id: None,
            error: Some(NO_CORE.into()),
            settings: crate::ipc::CoreSettings::default(),
        })
    }
}

/// Connect to (or start) the local daemon.
#[tauri::command]
#[specta::specta]
pub async fn core_start(app: AppHandle) -> CommandResult<()> {
    #[cfg(desktop)]
    return app.state::<CoreManager>().ensure(&app).await.map(|_| ());
    #[cfg(mobile)]
    {
        let _ = app;
        no_core()
    }
}

/// Stop the local daemon (`drain` = let running agent turns finish; default on).
#[tauri::command]
#[specta::specta]
pub async fn core_stop(app: AppHandle, drain: Option<bool>) -> CommandResult<()> {
    #[cfg(desktop)]
    return app.state::<CoreManager>().stop(drain.unwrap_or(true)).await;
    #[cfg(mobile)]
    {
        let _ = (app, drain);
        no_core()
    }
}

/// "Keep running in the background after closing the app".
#[tauri::command]
#[specta::specta]
pub fn core_set_keep_running(app: AppHandle, keep: bool) -> CommandResult<()> {
    #[cfg(desktop)]
    {
        let mut s = hive5_core::load_settings(&app);
        s.keep_running = keep;
        hive5_core::save_settings(&app, &s)
    }
    #[cfg(mobile)]
    {
        let _ = (app, keep);
        no_core()
    }
}

// ---- Hive5 Core: device runner ----------------------------------------------------------------------

/// Runner mode state of the local daemon (`runner.status`).
#[tauri::command]
#[specta::specta]
pub async fn core_runner_status(app: AppHandle) -> CommandResult<CoreRunnerInfo> {
    #[cfg(desktop)]
    return hive5_core::runner_status(&app, &app.state::<CoreManager>()).await;
    #[cfg(mobile)]
    {
        let _ = app;
        no_core()
    }
}

/// Start/refresh the device runner; a new device token is stored in the OS keychain first.
#[tauri::command]
#[specta::specta]
pub async fn core_runner_configure(app: AppHandle, input: RunnerConfigureInput) -> CommandResult<CoreRunnerInfo> {
    #[cfg(desktop)]
    return hive5_core::configure_runner(&app, &app.state::<CoreManager>(), input).await;
    #[cfg(mobile)]
    {
        let _ = (app, input);
        no_core()
    }
}

/// Stop sharing this device (`forget` also removes the device token from the keychain).
#[tauri::command]
#[specta::specta]
pub async fn core_runner_disable(app: AppHandle, forget: Option<bool>) -> CommandResult<CoreRunnerInfo> {
    #[cfg(desktop)]
    return hive5_core::disable_runner(&app, &app.state::<CoreManager>(), forget.unwrap_or(false)).await;
    #[cfg(mobile)]
    {
        let _ = (app, forget);
        no_core()
    }
}

/// Is a device token stored in the keychain?
#[tauri::command]
#[specta::specta]
pub fn core_runner_paired() -> CommandResult<bool> {
    #[cfg(desktop)]
    return Ok(hive5_core::has_token());
    #[cfg(mobile)]
    Ok(false)
}

// ---- Hive5 Core: herdr --------------------------------------------------------------------------------

/// herdr integration on this computer: the herdr found, counts, last error (`herdr.status`).
#[tauri::command]
#[specta::specta]
pub async fn core_herdr_status(app: AppHandle) -> CommandResult<LocalHerdrStatus> {
    #[cfg(desktop)]
    return hive5_core::herdr_status(&app, &app.state::<CoreManager>()).await;
    #[cfg(mobile)]
    {
        let _ = app;
        no_core()
    }
}

/// Local herdr opt-in, used when the server cannot store the device setting (`herdr.configure`).
#[tauri::command]
#[specta::specta]
pub async fn core_herdr_configure(app: AppHandle, settings: DeviceHerdrSettings) -> CommandResult<LocalHerdrStatus> {
    #[cfg(desktop)]
    return hive5_core::herdr_configure(&app, &app.state::<CoreManager>(), settings).await;
    #[cfg(mobile)]
    {
        let _ = (app, settings);
        no_core()
    }
}

// ---- Hive5 Core: sessions and terminals ----------------------------------------------------------------

/// Sessions of the local daemon (`session.list`; exited ones only with `includeExited`).
#[tauri::command]
#[specta::specta]
pub async fn core_session_list(app: AppHandle, include_exited: Option<bool>) -> CommandResult<Vec<LocalCoreSession>> {
    #[cfg(desktop)]
    return hive5_core::list_sessions(&app, &app.state::<CoreManager>(), include_exited.unwrap_or(false)).await;
    #[cfg(mobile)]
    {
        let _ = (app, include_exited);
        no_core()
    }
}

/// Transcript (markdown) of an agent session, or the screen of a terminal (`session.read`).
#[tauri::command]
#[specta::specta]
pub async fn core_session_transcript(app: AppHandle, session_id: String) -> CommandResult<String> {
    #[cfg(desktop)]
    return hive5_core::read_transcript(&app, &app.state::<CoreManager>(), &session_id).await;
    #[cfg(mobile)]
    {
        let _ = (app, session_id);
        no_core()
    }
}

/// A person's answer to a tool approval of a local session (`session.approve`, decided by the
/// desktop user).
#[tauri::command]
#[specta::specta]
pub async fn core_session_approve(app: AppHandle, session_id: String, request_id: String, decision: ApprovalDecision) -> CommandResult<LocalCoreSession> {
    #[cfg(desktop)]
    return hive5_core::approve(&app, &app.state::<CoreManager>(), &session_id, &request_id, decision).await;
    #[cfg(mobile)]
    {
        let _ = (app, session_id, request_id, decision);
        no_core()
    }
}

/// Live attachment (`session.attach`): `observe` only watches, `control` may type; `force` takes
/// control over from whoever has it (they get `core://detached`).
#[tauri::command]
#[specta::specta]
pub async fn core_session_attach(app: AppHandle, session_id: String, mode: AttachMode, force: bool) -> CommandResult<CoreAttachment> {
    #[cfg(desktop)]
    return hive5_core::attach(&app, &app.state::<CoreManager>(), &session_id, mode, force).await;
    #[cfg(mobile)]
    {
        let _ = (app, session_id, mode, force);
        no_core()
    }
}

/// End an attachment (`session.detach`).
#[tauri::command]
#[specta::specta]
pub async fn core_session_detach(app: AppHandle, attachment_id: String) -> CommandResult<()> {
    #[cfg(desktop)]
    return hive5_core::detach(&app, &app.state::<CoreManager>(), &attachment_id).await;
    #[cfg(mobile)]
    {
        let _ = (app, attachment_id);
        no_core()
    }
}

/// New terminal (default shell) in a mapped local project directory (`session.start`).
#[tauri::command]
#[specta::specta]
pub async fn core_terminal_start(app: AppHandle, input: TerminalStartInput) -> CommandResult<LocalCoreSession> {
    #[cfg(desktop)]
    return hive5_core::start_terminal(&app, &app.state::<CoreManager>(), input).await;
    #[cfg(mobile)]
    {
        let _ = (app, input);
        no_core()
    }
}

/// Keystrokes for a terminal (`terminal.input`; only the controller may type).
#[tauri::command]
#[specta::specta]
pub async fn core_terminal_input(app: AppHandle, session_id: String, data: String) -> CommandResult<()> {
    #[cfg(desktop)]
    return hive5_core::terminal_input(&app, &app.state::<CoreManager>(), &session_id, &data).await;
    #[cfg(mobile)]
    {
        let _ = (app, session_id, data);
        no_core()
    }
}

/// Resize a terminal's PTY (`terminal.resize`).
#[tauri::command]
#[specta::specta]
pub async fn core_terminal_resize(app: AppHandle, session_id: String, cols: u16, rows: u16) -> CommandResult<()> {
    #[cfg(desktop)]
    return hive5_core::terminal_resize(&app, &app.state::<CoreManager>(), &session_id, cols, rows).await;
    #[cfg(mobile)]
    {
        let _ = (app, session_id, cols, rows);
        no_core()
    }
}

// ---- this computer ----------------------------------------------------------------------------------

/// Local Claude Code login of this computer (`claude auth status --json`).
#[tauri::command]
#[specta::specta]
pub async fn claude_status() -> CommandResult<LocalClaudeStatus> {
    #[cfg(desktop)]
    return Ok(hive5_core::claude_status().await);
    #[cfg(mobile)]
    Ok(LocalClaudeStatus { error: Some(NO_CORE.into()), ..Default::default() })
}

/// "Log in to Claude" on this computer (PLQ-587): runs the fixed argv `claude auth login` of the
/// local Claude Code CLI (found like `claude_status`), which opens the system browser. Resolves
/// when the CLI exits (5 minutes at most) with the fresh `claude auth status`, after asking a
/// running Hive5 Core to report the login to the server (`providers.report`). The webview passes
/// no argument: this is not a shell channel.
#[tauri::command]
#[specta::specta]
pub async fn claude_login(app: AppHandle) -> CommandResult<LocalClaudeStatus> {
    #[cfg(desktop)]
    {
        hive5_core::claude_login().await?;
        hive5_core::report_providers(&app.state::<CoreManager>()).await;
        Ok(hive5_core::claude_status().await)
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err(CommandError::unsupported(NO_CORE))
    }
}

/// Stop a running `claude_login`; false when none runs.
#[tauri::command]
#[specta::specta]
pub fn claude_login_cancel() -> CommandResult<bool> {
    #[cfg(desktop)]
    return Ok(hive5_core::claude_login_cancel());
    #[cfg(mobile)]
    Ok(false)
}

/// Folder picker (project → local repository). Returns null when cancelled.
#[tauri::command]
#[specta::specta]
pub async fn pick_folder(app: AppHandle, title: Option<String>) -> CommandResult<Option<String>> {
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;
        let (tx, rx) = tokio::sync::oneshot::channel();
        // the web app passes a title in its language; without one, the shell's own default
        let title = title.unwrap_or_else(|| app.state::<crate::i18n::ShellLocale>().strings().pick_folder.to_owned());
        let dialog = app.dialog().file().set_title(title);
        dialog.pick_folder(move |folder| {
            let _ = tx.send(folder.and_then(|f| f.into_path().ok()).map(|p| p.to_string_lossy().into_owned()));
        });
        rx.await.map_err(|e| CommandError::io(e.to_string()))
    }
    #[cfg(mobile)]
    {
        let _ = (app, title);
        unsupported("Picking a folder")
    }
}

/// Check that a path is a local git repository (project mapping).
#[tauri::command]
#[specta::specta]
pub fn check_repo_path(path: String) -> CommandResult<()> {
    #[cfg(desktop)]
    return hive5_core::validate_repo_path(&path);
    #[cfg(mobile)]
    {
        let _ = path;
        no_core()
    }
}

/// CPU, RAM and battery of this computer for the status bar (polled while the window is visible).
#[tauri::command]
#[specta::specta]
pub async fn host_metrics() -> CommandResult<HostMetrics> {
    #[cfg(desktop)]
    return crate::host_metrics::read().await;
    #[cfg(mobile)]
    unsupported("Computer load")
}

/// Name and OS of this computer (prefills the device name when pairing).
#[tauri::command]
#[specta::specta]
pub fn device_info() -> CommandResult<LocalDeviceInfo> {
    Ok(LocalDeviceInfo { hostname: hostname(), os: std::env::consts::OS.into(), arch: std::env::consts::ARCH.into() })
}

fn hostname() -> Option<String> {
    let clean = |s: String| Some(s.trim().to_string()).filter(|s| !s.is_empty());
    #[cfg(target_os = "macos")]
    if let Ok(out) = std::process::Command::new("scutil").args(["--get", "ComputerName"]).output() {
        if let Some(n) = clean(String::from_utf8_lossy(&out.stdout).into_owned()) {
            return Some(n);
        }
    }
    if let Some(n) = std::env::var("COMPUTERNAME").ok().and_then(clean) {
        return Some(n);
    }
    if let Some(n) = std::fs::read_to_string("/etc/hostname").ok().and_then(clean) {
        return Some(n);
    }
    std::process::Command::new("hostname").output().ok().and_then(|o| clean(String::from_utf8_lossy(&o.stdout).into_owned()))
}

// ---- local Hive5 server through Docker (PLQ-526) ---------------------------------------------------

/// State of the Hive5 server this app runs on this computer through Docker (`local_server.rs`).
#[tauri::command]
#[specta::specta]
pub async fn local_server_status(app: AppHandle) -> CommandResult<LocalServerStatus> {
    #[cfg(desktop)]
    {
        let dir = crate::local_server::app_dir(&app)?;
        Ok(crate::local_server::status(&app.state::<crate::local_server::LocalServerManager>(), &dir).await)
    }
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported("A local server")
    }
}

/// Start the local server: compose file and (first time) `.env` with fresh secrets and a free
/// port, `docker compose pull` / `up -d`, then wait for its healthcheck. Returns the status after
/// that (`running`, or `starting` / `unhealthy` when the healthcheck did not pass in time; a
/// missing or stopped Docker is a status too).
#[tauri::command]
#[specta::specta]
pub async fn local_server_start(app: AppHandle) -> CommandResult<LocalServerStatus> {
    #[cfg(desktop)]
    {
        let dir = crate::local_server::app_dir(&app)?;
        crate::local_server::start(&app.state::<crate::local_server::LocalServerManager>(), &dir).await
    }
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported("A local server")
    }
}

/// Stop the local server's containers (`docker compose stop`); its data is kept.
#[tauri::command]
#[specta::specta]
pub async fn local_server_stop(app: AppHandle) -> CommandResult<LocalServerStatus> {
    #[cfg(desktop)]
    {
        let dir = crate::local_server::app_dir(&app)?;
        crate::local_server::stop(&app.state::<crate::local_server::LocalServerManager>(), &dir).await
    }
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported("A local server")
    }
}

/// The local server's one-time setup token, only while it has no users yet (`GET /api/setup`
/// says `needsSetup`); null otherwise. For the first-run wizard (PLQ-527); never logged.
#[tauri::command]
#[specta::specta]
pub async fn local_server_setup_token(app: AppHandle) -> CommandResult<Option<String>> {
    #[cfg(desktop)]
    {
        let dir = crate::local_server::app_dir(&app)?;
        crate::local_server::setup_token(&dir).await
    }
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported("A local server")
    }
}

// ---- runner on a VPS over SSH, local Tailscale (PLQ-533) ---------------------------------------------

/// The local Tailscale client's view of the tailnet (`tailscale status --json`). A missing CLI is
/// `installed: false`, a stopped daemon `running: false`: neither is an error.
#[tauri::command]
#[specta::specta]
pub async fn tailscale_status() -> CommandResult<TailscaleStatus> {
    #[cfg(desktop)]
    return Ok(crate::tailscale::status().await);
    #[cfg(mobile)]
    {
        unsupported("Tailscale")
    }
}

/// Scan the host keys of `host` (`[user@]host[:port]`), say whether one is trusted (the app's
/// known_hosts, or the user's `~/.ssh/known_hosts`) and, for a trusted host, whether key login works.
#[tauri::command]
#[specta::specta]
pub async fn vps_probe(app: AppHandle, host: String) -> CommandResult<VpsProbe> {
    #[cfg(desktop)]
    {
        let known_hosts = crate::vps::known_hosts_path(&app)?;
        crate::vps::probe(&host, &known_hosts).await
    }
    #[cfg(mobile)]
    {
        let _ = (app, host);
        unsupported("Installing a runner over SSH")
    }
}

/// Trust the host key with the `fingerprint` (`SHA256:...`) the user confirmed: the keys are
/// scanned again and only the matching one is written to the app's known_hosts.
#[tauri::command]
#[specta::specta]
pub async fn vps_trust_host(app: AppHandle, host: String, fingerprint: String) -> CommandResult<VpsHostKey> {
    #[cfg(desktop)]
    {
        let known_hosts = crate::vps::known_hosts_path(&app)?;
        crate::vps::trust_host(&host, &fingerprint, &known_hosts).await
    }
    #[cfg(mobile)]
    {
        let _ = (app, host, fingerprint);
        unsupported("Installing a runner over SSH")
    }
}

/// Install the Hive5 runner on `host` over ssh with the server's install `args`. Progress goes to
/// the `vps://install` event (tagged with `install_id`); `vps_install_cancel` stops it. Resolves
/// when the installer finished; failures are `CommandError::Vps` with a closed `code`.
#[tauri::command]
#[specta::specta]
pub async fn vps_install_runner(app: AppHandle, host: String, install_id: String, args: VpsInstallArgs) -> CommandResult<VpsInstallResult> {
    #[cfg(desktop)]
    {
        use tauri::Emitter;
        let known_hosts = crate::vps::known_hosts_path(&app)?;
        let emitter = app.clone();
        let emit = move |event: crate::vps::InstallEvent| {
            let _ = emitter.emit(crate::vps::INSTALL_EVENT, event);
        };
        crate::vps::install_runner(&app.state::<crate::vps::VpsManager>(), &host, &install_id, args, &known_hosts, &emit).await
    }
    #[cfg(mobile)]
    {
        let _ = (app, host, install_id, args);
        unsupported("Installing a runner over SSH")
    }
}

/// Cancel the running install `install_id` (kills the local ssh); false when it is not running.
#[tauri::command]
#[specta::specta]
pub fn vps_install_cancel(app: AppHandle, install_id: String) -> CommandResult<bool> {
    #[cfg(desktop)]
    return Ok(app.state::<crate::vps::VpsManager>().cancel(&install_id));
    #[cfg(mobile)]
    {
        let _ = (app, install_id);
        Ok(false)
    }
}

/// Read the one-time setup token of the Hive5 server on `host` over ssh (PLQ-585): its host key
/// must be trusted already (`vps_probe` / `vps_trust_host`). Runs the fixed `server.sh
/// --print-setup-token` (the copy bundled with the app, sent on stdin), optionally `--dir` an install
/// directory. Resolves with the token only while the server still needs its first admin; the token
/// is for the first-admin form only (never shown, copied or logged). Failures are
/// `CommandError::Vps` (`alreadySetUp`, `noHive5Server`, `severalServers`, `sudoPasswordRequired`, ...).
#[tauri::command]
#[specta::specta]
pub async fn vps_read_setup_token(app: AppHandle, host: String, dir: Option<String>) -> CommandResult<String> {
    #[cfg(desktop)]
    {
        let known_hosts = crate::vps::known_hosts_path(&app)?;
        crate::setup_token_ssh::read_setup_token(&host, dir, &known_hosts).await
    }
    #[cfg(mobile)]
    {
        let _ = (app, host, dir);
        unsupported("Reading the setup token over SSH")
    }
}

/// Install the Hive5 server on `host` over ssh (PLQ-588, D64): its host key must be trusted
/// already (`vps_probe` / `vps_trust_host`). Runs the bundled `server.sh` with the bundled
/// `compose.yml` (sent over ssh, nothing downloaded from hive5.run) and publishes the server at
/// `args.publicUrl`, or on the tailnet with `tailscale serve` when there is none. Progress goes to
/// the `vps://install` event like a runner install (`vps_install_cancel` stops it). Resolves with
/// the address the app connects to; the setup token stays on the host (read it with
/// `vps_read_setup_token`). Failures are `CommandError::Vps` (`sudoPasswordRequired`,
/// `dockerMissing`, `tailscaleHttpsDisabled`, ...).
#[tauri::command]
#[specta::specta]
pub async fn vps_install_server(app: AppHandle, host: String, install_id: String, args: VpsServerInstallArgs) -> CommandResult<VpsServerInstallResult> {
    #[cfg(desktop)]
    {
        use tauri::Emitter;
        let known_hosts = crate::vps::known_hosts_path(&app)?;
        let emitter = app.clone();
        let emit = move |event: crate::vps::InstallEvent| {
            let _ = emitter.emit(crate::vps::INSTALL_EVENT, event);
        };
        crate::server_ssh::install_server(&app.state::<crate::vps::VpsManager>(), &host, &install_id, args, &known_hosts, &emit).await
    }
    #[cfg(mobile)]
    {
        let _ = (app, host, install_id, args);
        unsupported("Installing the server over SSH")
    }
}

// ---- app updates (D23) --------------------------------------------------------------------------------

/// Check for an app update through the configured Hive5 server (or the build-time endpoint).
/// Returns null when the app is up to date. `channel` (PLQ-436): `stable` (default) or `preview`.
#[tauri::command]
#[specta::specta]
pub async fn app_update_check(app: AppHandle, server_url: String, channel: Option<UpdateChannel>) -> CommandResult<Option<AppUpdateInfo>> {
    #[cfg(desktop)]
    return crate::updates::check(&app, &server_url, channel.unwrap_or_default()).await;
    #[cfg(mobile)]
    {
        let _ = (app, server_url, channel);
        Ok(None)
    }
}

/// Download and install the update found by the last `app_update_check` (signature-verified).
#[tauri::command]
#[specta::specta]
pub async fn app_update_install(app: AppHandle) -> CommandResult<()> {
    #[cfg(desktop)]
    return crate::updates::install(&app).await;
    #[cfg(mobile)]
    {
        let _ = app;
        unsupported("Updating the app")
    }
}

// ---- registration and bindings ------------------------------------------------------------------------

/// All commands, for the invoke handler and the TypeScript bindings. A command missing here is
/// neither callable nor typed.
pub fn builder() -> tauri_specta::Builder<tauri::Wry> {
    tauri_specta::Builder::<tauri::Wry>::new()
        .commands(tauri_specta::collect_commands![
            secure_get,
            secure_set,
            secure_delete,
            start_auth_listener,
            open_external,
            probe_server,
            set_unread,
            set_locale,
            app_window_reveal,
            core_info,
            core_start,
            core_stop,
            core_set_keep_running,
            core_runner_status,
            core_runner_configure,
            core_runner_disable,
            core_runner_paired,
            core_herdr_status,
            core_herdr_configure,
            core_session_list,
            core_session_transcript,
            core_session_approve,
            core_session_attach,
            core_session_detach,
            core_terminal_start,
            core_terminal_input,
            core_terminal_resize,
            claude_status,
            claude_login,
            claude_login_cancel,
            pick_folder,
            check_repo_path,
            host_metrics,
            device_info,
            local_server_status,
            local_server_start,
            local_server_stop,
            local_server_setup_token,
            tailscale_status,
            vps_probe,
            vps_trust_host,
            vps_install_runner,
            vps_install_cancel,
            vps_read_setup_token,
            vps_install_server,
            app_update_check,
            app_update_install,
        ])
        // commands resolve to `{ status: "ok", data } | { status: "error", error: CommandError }`;
        // the platform layer (apps/web/src/platform/commands.ts) unwraps them. Serde phases stay
        // on: results are typed `<Type>_Serialize` (what Rust sends), arguments
        // `<Type>_Deserialize` (what Rust accepts, optional fields included).
        .error_handling(tauri_specta::ErrorHandlingMode::Result)
}

/// Where the generated bindings are committed, relative to this crate.
#[cfg(test)]
const BINDINGS: &str = "../../web/src/platform/bindings.ts";

#[cfg(test)]
const BINDINGS_HEADER: &str = "// Generated by apps/desktop/src-tauri (tauri-specta) from the Tauri command signatures. Do not edit.
// Regenerate: npm run desktop:bindings. `cargo test` in apps/desktop/src-tauri fails when this file is stale.
/* eslint-disable */";

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    fn export_to(path: &Path) {
        builder().export(specta_typescript::Typescript::default().header(BINDINGS_HEADER), path).unwrap();
    }

    /// `UPDATE_BINDINGS=1 cargo test bindings` rewrites the committed file; otherwise any
    /// difference between the commands and the file fails the test.
    #[test]
    fn bindings_are_up_to_date() {
        let committed = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(BINDINGS);
        if std::env::var_os("UPDATE_BINDINGS").is_some() {
            export_to(&committed);
            return;
        }
        let fresh = std::env::temp_dir().join(format!("hive-desktop-bindings-{}.ts", std::process::id()));
        export_to(&fresh);
        let generated = std::fs::read_to_string(&fresh).unwrap();
        let _ = std::fs::remove_file(&fresh);
        let current = std::fs::read_to_string(&committed).unwrap_or_default();
        assert!(generated == current, "apps/web/src/platform/bindings.ts is stale: run `npm run desktop:bindings` and commit the result");
    }
}
