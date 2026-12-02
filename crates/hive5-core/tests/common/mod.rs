//! Integration test harness: runs the real `hive5-core daemon` binary against a fake `claude`.

#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use hive5_core::client::{Client, ClientError};
use serde_json::{json, Value};

pub const BIN: &str = env!("CARGO_BIN_EXE_hive5-core");

pub fn fake_claude() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fake_claude.py")
}

pub struct TestDaemon {
    pub dir: tempfile::TempDir,
    pub state: PathBuf,
    pub socket: PathBuf,
    pub workspace: PathBuf,
    pub fake_state: PathBuf,
    pub fake_log: PathBuf,
    child: Option<Child>,
    extra_config: Value,
    /// extra environment of the next spawn (e.g. CLAUDE_CONFIG_DIR for the §18 tests)
    pub extra_env: Vec<(String, String)>,
}

impl TestDaemon {
    pub async fn start() -> Self {
        Self::start_with(json!({})).await
    }

    /// `extra` is merged into config.json.
    pub async fn start_with(extra: Value) -> Self {
        let dir = tempfile::Builder::new().prefix("hc").tempdir_in("/tmp").unwrap();
        let state = dir.path().join("st");
        let workspace = dir.path().join("ws");
        std::fs::create_dir_all(&workspace).unwrap();
        std::fs::create_dir_all(&state).unwrap();
        let fake_state = workspace.join(".fake-claude");
        let fake_log = workspace.join("fake-claude.log");
        let mut d =
            Self { socket: state.join("run/hc.sock"), state, workspace, fake_state, fake_log, dir, child: None, extra_config: extra, extra_env: Vec::new() };
        d.write_config();
        d.spawn().await;
        d
    }

    fn write_config(&self) {
        let mut cfg = json!({
            "workspaceRoots": [self.workspace],
            "claudePath": fake_claude(),
            "agentIdleTimeoutSec": 0,
            // runner jobs would otherwise get the platform's sandbox (PLQ-554); the fake CLI keeps
            // its state outside the session's cwd. Sandbox tests set their own `isolation`.
            "isolation": {"sandbox": "none"},
            "env": {"allow": ["FAKE_CLAUDE_STATE", "FAKE_CLAUDE_LOG"], "set": {"FAKE_CLAUDE_STATE": self.fake_state, "FAKE_CLAUDE_LOG": self.fake_log}},
        });
        if let (Some(base), Some(extra)) = (cfg.as_object_mut(), self.extra_config.as_object()) {
            for (k, v) in extra {
                base.insert(k.clone(), v.clone());
            }
        }
        std::fs::write(self.state.join("config.json"), serde_json::to_vec_pretty(&cfg).unwrap()).unwrap();
    }

    pub async fn spawn(&mut self) {
        self.spawn_args(&[]).await;
    }

    pub async fn spawn_args(&mut self, extra: &[&str]) {
        let log = std::fs::OpenOptions::new().create(true).append(true).open(self.dir.path().join("daemon.log")).unwrap();
        let mut cmd = Command::new(BIN);
        cmd.args(["daemon", "--foreground", "--state-dir"])
            .arg(&self.state)
            .arg("--socket")
            .arg(&self.socket)
            .args(extra)
            .env_remove("HIVE5_CORE_CLAUDE_PATH")
            .env_remove("HIVE5_CORE_SOCKET")
            .env_remove("HIVE5_CORE_STATE_DIR")
            .env_remove("HIVE5_CORE_CONFIG")
            // no cgroup limits unless a test asks for them (extra_env HIVE5_CORE_CGROUP)
            .env("HIVE5_CORE_CGROUP", "off")
            .envs(self.extra_env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
            // herdr discovery stays inside the test dir (never the developer's own herdr)
            .env("XDG_CONFIG_HOME", self.dir.path().join("xdg"))
            .env("XDG_STATE_HOME", self.dir.path().join("st"))
            .env_remove("XDG_RUNTIME_DIR")
            .env_remove("HERDR_SOCKET_PATH")
            .env_remove("HERDR_ENV")
            .env_remove("HC_SOCKET")
            .env_remove("HC_TERMINAL_SOCKET")
            .env_remove("HC_TERMINAL_ID")
            .env_remove("HC_SESSION")
            .env("HIVE5_CORE_LOG", "debug")
            .stdin(Stdio::null())
            .stdout(log.try_clone().unwrap())
            .stderr(log);
        self.child = Some(cmd.spawn().unwrap());
        for _ in 0..200 {
            if let Ok(c) = Client::connect(&self.socket, "test").await {
                drop(c);
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("daemon did not start: {}", self.log());
    }

    pub fn log(&self) -> String {
        std::fs::read_to_string(self.dir.path().join("daemon.log")).unwrap_or_default()
    }

    pub async fn client(&self) -> Client {
        Client::connect(&self.socket, "test").await.unwrap()
    }

    /// SIGKILL the daemon (crash).
    pub fn crash(&mut self) {
        if let Some(mut c) = self.child.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }

    /// Wait for the daemon process to exit.
    pub async fn wait_exit(&mut self, timeout: Duration) -> Option<i32> {
        let deadline = std::time::Instant::now() + timeout;
        while std::time::Instant::now() < deadline {
            if let Some(c) = self.child.as_mut() {
                if let Ok(Some(st)) = c.try_wait() {
                    self.child = None;
                    return st.code();
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        None
    }

    pub fn fake_invocations(&self) -> Vec<Value> {
        std::fs::read_to_string(&self.fake_log).unwrap_or_default().lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
    }

    pub fn path(&self, p: &str) -> PathBuf {
        self.workspace.join(p)
    }
}

impl Drop for TestDaemon {
    fn drop(&mut self) {
        if let Some(mut c) = self.child.take() {
            #[cfg(unix)]
            let _ = nix::sys::signal::kill(nix::unistd::Pid::from_raw(c.id() as i32), nix::sys::signal::Signal::SIGTERM);
            for _ in 0..100 {
                if let Ok(Some(_)) = c.try_wait() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

/// Subscribe to everything (optionally from a seq) and return the subscription id.
pub async fn subscribe(c: &mut Client, params: Value) -> String {
    let r = c.call("events.subscribe", params).await.unwrap();
    r["subscriptionId"].as_str().unwrap().to_string()
}

/// Wait for an `event` notification matching `pred`.
pub async fn wait_event(c: &mut Client, timeout: Duration, mut pred: impl FnMut(&Value) -> bool) -> Value {
    let fut = async {
        loop {
            let n = c.next_notification().await.expect("connection open");
            if n["method"] == "event" && pred(&n["params"]["event"]) {
                return n["params"]["event"].clone();
            }
        }
    };
    tokio::time::timeout(timeout, fut).await.expect("event within timeout")
}

/// Collect events until `pred` matches (inclusive).
pub async fn collect_until(c: &mut Client, timeout: Duration, mut pred: impl FnMut(&Value) -> bool) -> Vec<Value> {
    let mut out = Vec::new();
    let fut = async {
        loop {
            let n = c.next_notification().await.expect("connection open");
            if n["method"] == "event" {
                let ev = n["params"]["event"].clone();
                let done = pred(&ev);
                out.push(ev);
                if done {
                    return;
                }
            }
        }
    };
    tokio::time::timeout(timeout, fut).await.expect("events within timeout");
    out
}

pub fn is(ev: &Value, kind: &str, sid: &str) -> bool {
    ev["type"] == kind && ev["sessionId"] == sid
}

pub fn rpc_err(r: Result<Value, ClientError>) -> hive5_core::error::RpcError {
    match r {
        Err(ClientError::Rpc(e)) => e,
        other => panic!("expected an RPC error, got {other:?}"),
    }
}

pub async fn start_agent(c: &mut Client, d: &TestDaemon, agent: Value) -> String {
    let r = c.call("session.start", json!({"kind": "agent", "cwd": d.workspace, "agent": agent})).await.unwrap();
    r["session"]["id"].as_str().unwrap().to_string()
}

pub fn exists(p: &Path) -> bool {
    p.exists()
}

pub const T: Duration = Duration::from_secs(15);
