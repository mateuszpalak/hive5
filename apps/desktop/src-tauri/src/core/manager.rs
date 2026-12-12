use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;

use super::{
    augmented_path, claude_path, configure_runner, connect, default_socket_path, default_state_dir, has_token, load_settings, parse_version, sidecar_path,
    Conn, Method,
};
use crate::error::{CommandError, CommandResult};
use crate::ipc::{CoreInfo, RunnerConfigureInput};

#[derive(Default)]
pub struct CoreManager {
    conn: Mutex<Option<Arc<Conn>>>,
    last_error: Mutex<Option<String>>,
    starting: Mutex<()>,
}

impl CoreManager {
    async fn current(&self) -> Option<Arc<Conn>> {
        let guard = self.conn.lock().await;
        guard.as_ref().filter(|c| c.alive.load(Ordering::SeqCst)).cloned()
    }

    pub async fn info(&self, app: &AppHandle) -> CoreInfo {
        let conn = self.current().await;
        CoreInfo {
            installed: sidecar_path().is_some(),
            connected: conn.is_some(),
            socket: default_socket_path().to_string_lossy().into_owned(),
            state_dir: default_state_dir().to_string_lossy().into_owned(),
            sidecar: sidecar_path().map(|p| p.to_string_lossy().into_owned()),
            version: conn.as_ref().and_then(|c| c.hello.get("version").and_then(Value::as_str).map(String::from)),
            daemon_id: conn.as_ref().and_then(|c| c.hello.get("daemonId").and_then(Value::as_str).map(String::from)),
            capabilities: conn
                .as_ref()
                .and_then(|c| c.hello.get("capabilities").and_then(Value::as_array))
                .map(|caps| caps.iter().filter_map(Value::as_str).map(String::from).collect())
                .unwrap_or_default(),
            error: self.last_error.lock().await.clone(),
            settings: load_settings(app),
        }
    }

    pub async fn ensure(&self, app: &AppHandle) -> CommandResult<Arc<Conn>> {
        if let Some(c) = self.current().await {
            return Ok(c);
        }
        let _starting = self.starting.lock().await;
        if let Some(c) = self.current().await {
            return Ok(c);
        }
        let socket = default_socket_path();
        let bundled = sidecar_path();
        let bundled_version = bundled.as_deref().and_then(binary_version);
        let result = async {
            if let Ok(conn) = connect(app, &socket).await {
                let running = conn.hello.get("version").and_then(Value::as_str).and_then(parse_version);
                match (running, bundled_version) {
                    (Some(r), Some(b)) if r < b => {
                        log::info!("hive5-core {r:?} is older than the bundled {b:?}, upgrading");
                        let _ = conn.call(Method::ServerStop, json!({"drain": true, "timeoutSec": 60})).await;
                        tokio::time::sleep(Duration::from_millis(500)).await;
                    }
                    _ => return Ok(conn),
                }
            }
            let bin = bundled.clone().ok_or("The app has no hive5-core program: install the current version of Hive5")?;
            spawn_daemon(&bin)?;
            let mut last = String::new();
            for _ in 0..50 {
                tokio::time::sleep(Duration::from_millis(200)).await;
                match connect(app, &socket).await {
                    Ok(c) => return Ok(c),
                    Err(e) => last = e,
                }
            }
            Err(format!("Hive5 Core did not start ({last})"))
        }
        .await;
        match result {
            Ok(conn) => {
                let conn = Arc::new(conn);
                *self.conn.lock().await = Some(conn.clone());
                *self.last_error.lock().await = None;
                let _ = app.emit("core://state", json!({"connected": true}));
                Ok(conn)
            }
            Err(e) => {
                *self.last_error.lock().await = Some(e.clone());
                Err(CommandError::core_unavailable(e))
            }
        }
    }

    pub(super) async fn call(&self, app: &AppHandle, method: Method, params: Value) -> CommandResult<Value> {
        let conn = self.ensure(app).await?;
        conn.call(method, params).await
    }

    pub async fn stop(&self, drain: bool) -> CommandResult<()> {
        let Some(conn) = self.current().await else { return Ok(()) };
        conn.call(Method::ServerStop, json!({"drain": drain, "timeoutSec": 60})).await?;
        *self.conn.lock().await = None;
        Ok(())
    }

    pub async fn disconnect(&self) {
        *self.conn.lock().await = None;
    }
}

fn binary_version(bin: &Path) -> Option<(u64, u64, u64)> {
    let out = std::process::Command::new(bin).arg("--version").output().ok()?;
    parse_version(&String::from_utf8_lossy(&out.stdout))
}

fn spawn_daemon(bin: &Path) -> Result<(), String> {
    let mut cmd = std::process::Command::new(bin);
    cmd.args(["daemon", "--runner"])
        .env("PATH", augmented_path())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    if let Some(claude) = claude_path() {
        cmd.env("HIVE5_CORE_CLAUDE_PATH", claude);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("Could not start hive5-core: {e}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub async fn report_providers(mgr: &CoreManager) {
    if let Some(conn) = mgr.current().await {
        if let Err(e) = conn.call(Method::ProvidersReport, Value::Null).await {
            log::debug!("providers.report: {}", e.message());
        }
    }
}

pub async fn on_app_start(app: AppHandle) {
    let mgr = app.state::<CoreManager>();
    if sidecar_path().is_none() && connect(&app, &default_socket_path()).await.is_err() {
        return;
    }
    if let Err(e) = mgr.ensure(&app).await {
        log::warn!("hive5-core unavailable: {e}");
        return;
    }
    let s = load_settings(&app);
    if let (true, Some(server)) = (s.share_device, s.server.clone()) {
        if has_token() {
            let input = RunnerConfigureInput { server, device_token: None, projects: None, repos: None, enable: Some(true), max_concurrent_runs: None };
            if let Err(e) = configure_runner(&app, &mgr, input).await {
                log::warn!("starting the device runner failed: {e}");
            }
        }
    }
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let mgr = app.state::<CoreManager>();
            if mgr.current().await.is_none() {
                let _ = mgr.ensure(&app).await;
            }
        }
    });
}

pub async fn on_app_exit(app: &AppHandle) {
    let s = load_settings(app);
    let mgr = app.state::<CoreManager>();
    if !s.keep_running {
        if let Err(e) = mgr.stop(true).await {
            log::warn!("stopping hive5-core failed: {e}");
        }
    }
    mgr.disconnect().await;
}
