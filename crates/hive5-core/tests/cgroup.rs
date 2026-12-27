#![cfg(target_os = "linux")]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::*;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::Duration;

const MIB: u64 = 1024 * 1024;

fn limits_config() -> Value {
    json!({"isolation": {"sandbox": "none", "cgroup": {"memoryMb": 512, "cpuPercent": 50, "maxProcesses": 100}}})
}

fn scope_bus() -> Option<String> {
    let uid = nix::unistd::geteuid().as_raw();
    if uid == 0 {
        return None;
    }
    let env: std::collections::HashMap<String, String> = std::env::vars().collect();
    let bus = hive5_core::cgroup::user_bus_env(&env, uid, std::path::Path::exists)?;
    let address = bus
        .iter()
        .find(|(k, _)| k == "DBUS_SESSION_BUS_ADDRESS")
        .map(|(_, v)| v.clone())
        .or_else(|| bus.iter().find(|(k, _)| k == "XDG_RUNTIME_DIR").map(|(_, v)| format!("unix:path={v}/bus")))?;
    let ok = std::process::Command::new("systemd-run")
        .args(["--user", "--scope", "--quiet", "--collect", "--", "true"])
        .env_clear()
        .env("PATH", std::env::var("PATH").unwrap_or_default())
        .env("DBUS_SESSION_BUS_ADDRESS", &address)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    ok.then_some(address)
}

async fn cgroup_of(pid: u64, needle: &str) -> PathBuf {
    let mut last = String::new();
    for _ in 0..200 {
        last = std::fs::read_to_string(format!("/proc/{pid}/cgroup")).unwrap_or_default();
        if let Some(rel) = last.lines().find_map(|l| l.strip_prefix("0::")).filter(|p| p.contains(needle)) {
            return PathBuf::from(format!("/sys/fs/cgroup{}", rel.trim()));
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("pid {pid} never joined a cgroup with {needle:?}: {last:?}");
}

fn read(p: &std::path::Path, file: &str) -> String {
    std::fs::read_to_string(p.join(file)).unwrap().trim().to_string()
}

fn assert_limits(cg: &std::path::Path) {
    assert_eq!(read(cg, "memory.max"), (512 * MIB).to_string());
    assert_eq!(read(cg, "cpu.max"), "50000 100000");
    assert_eq!(read(cg, "pids.max"), "100");
}

async fn wait_gone(p: &std::path::Path) {
    for _ in 0..200 {
        if !p.exists() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("cgroup {} still exists", p.display());
}

async fn environ_of(pid: u64) -> String {
    let mut environ = String::new();
    for _ in 0..200 {
        environ = String::from_utf8_lossy(&std::fs::read(format!("/proc/{pid}/environ")).unwrap_or_default()).into_owned();
        if environ.contains("HIVE5_CORE_SESSION_ID=") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    environ
}

async fn session_pid(c: &mut hive5_core::client::Client, sid: &str) -> u64 {
    for _ in 0..200 {
        let s = c.call("session.get", json!({"sessionId": sid})).await.unwrap();
        if let Some(pid) = s["session"]["pid"].as_u64() {
            return pid;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("session {sid} has no pid");
}

#[tokio::test]
async fn cgroup_off_reports_none() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let st = c.call("server.status", json!({})).await.unwrap();
    assert_eq!(st["isolation"]["cgroup"], "none");
    assert!(st["isolation"].get("cgroupReason").is_none(), "{st}");
    let r = c.call("session.start", json!({"kind": "terminal", "cwd": d.workspace, "terminal": {"command": ["/bin/sh"]}})).await.unwrap();
    assert_eq!(r["session"]["isolation"]["cgroup"], "none");
}

#[tokio::test]
async fn unavailable_backend_is_reported() {
    let mut d = TestDaemon::start().await;
    d.crash();
    d.extra_env.push(("HIVE5_CORE_CGROUP".into(), "systemd".into()));
    d.extra_env.push(("DBUS_SESSION_BUS_ADDRESS".into(), "unix:path=/nonexistent/hive5-test/bus".into()));
    d.spawn().await;
    let mut c = d.client().await;
    let st = c.call("server.status", json!({})).await.unwrap();
    assert_eq!(st["isolation"]["cgroup"], "none");
    assert!(st["isolation"]["cgroupReason"].as_str().is_some_and(|r| r.contains("systemd-run")), "{st}");
    if nix::unistd::geteuid().is_root() {
        return;
    }
    let r = c
        .call(
            "session.start",
            json!({"kind": "agent", "cwd": d.workspace, "agent": {"prompt": "Hi", "permissionMode": "full"}, "isolation": {"limits": {"memoryMb": 256}}}),
        )
        .await
        .unwrap();
    let sid = r["session"]["id"].as_str().unwrap().to_string();
    assert_eq!(r["session"]["isolation"]["cgroup"], "none");
    let page = c.call("session.read", json!({"sessionId": sid, "format": "events"})).await.unwrap();
    let text = page["events"].to_string();
    assert!(text.contains("Cgroup limits unavailable"), "{text}");
}

#[tokio::test]
async fn systemd_scope_limits_and_cleanup() {
    let Some(bus) = scope_bus() else {
        eprintln!("skipped: running as root, or systemd-run --user --scope does not work for this user (no user manager / session bus)");
        return;
    };
    let mut d = TestDaemon::start_with(limits_config()).await;
    d.crash();
    d.extra_env.push(("HIVE5_CORE_CGROUP".into(), "systemd".into()));
    d.extra_env.push(("DBUS_SESSION_BUS_ADDRESS".into(), bus));
    d.spawn().await;
    let mut c = d.client().await;
    let st = c.call("server.status", json!({})).await.unwrap();
    assert_eq!(st["isolation"]["cgroup"], "systemd_scope", "{st}");

    let r = c
        .call(
            "session.start",
            json!({"kind": "terminal", "cwd": d.workspace, "terminal": {"command": ["/bin/sh"]},
                   "isolation": {"network": {"mode": "proxy", "allow": ["allowed.test"], "includeDefaults": false}}}),
        )
        .await
        .unwrap();
    let sid = r["session"]["id"].as_str().unwrap().to_string();
    assert_eq!(r["session"]["isolation"]["cgroup"], "systemd_scope");
    let pid = session_pid(&mut c, &sid).await;
    let cg = cgroup_of(pid, &format!("hive5-{sid}-")).await;
    assert_limits(&cg);
    let mut environ = String::new();
    for _ in 0..200 {
        let is_shell = std::fs::read_link(format!("/proc/{pid}/exe")).is_ok_and(|e| e.file_name().is_some_and(|n| n.to_string_lossy().ends_with("sh")));
        environ = String::from_utf8_lossy(&std::fs::read(format!("/proc/{pid}/environ")).unwrap_or_default()).into_owned();
        if is_shell && environ.contains("HIVE5_CORE_SESSION_ID=") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(!environ.contains("DBUS_SESSION_BUS_ADDRESS=") && !environ.contains("XDG_RUNTIME_DIR="), "{environ}");
    assert!(environ.contains("HTTPS_PROXY=http://127.0.0.1:") && environ.contains("ALL_PROXY=socks5h://127.0.0.1:"), "{environ}");

    let r = c.call("session.start", json!({"kind": "agent", "cwd": d.workspace, "agent": {"prompt": "Hi", "permissionMode": "full"}})).await.unwrap();
    let aid = r["session"]["id"].as_str().unwrap().to_string();
    let apid = session_pid(&mut c, &aid).await;
    let acg = cgroup_of(apid, &format!("hive5-{aid}-")).await;
    assert_limits(&acg);

    c.call("session.kill", json!({"sessionId": sid, "remove": true})).await.unwrap();
    wait_gone(&cg).await;
    c.call("session.kill", json!({"sessionId": aid})).await.unwrap();
    wait_gone(&acg).await;
}

#[tokio::test]
async fn delegated_limits_and_cleanup() {
    if std::env::var("HIVE5_CORE_TEST_DELEGATED").as_deref() != Ok("1") {
        eprintln!("skipped: not running inside a delegated cgroup (set HIVE5_CORE_TEST_DELEGATED=1 under systemd-run -p Delegate=yes)");
        return;
    }
    let mut d = TestDaemon::start_with(limits_config()).await;
    d.crash();
    d.extra_env.push(("HIVE5_CORE_CGROUP".into(), "delegated".into()));
    d.spawn().await;
    let mut c = d.client().await;
    let st = c.call("server.status", json!({})).await.unwrap();
    assert_eq!(st["isolation"]["cgroup"], "delegated", "{st} {}", d.log());

    let r = c
        .call(
            "session.start",
            json!({"kind": "agent", "cwd": d.workspace, "agent": {"prompt": "Hi", "permissionMode": "full"},
                   "isolation": {"network": {"mode": "proxy", "allow": ["allowed.test"], "includeDefaults": false}}}),
        )
        .await
        .unwrap();
    let aid = r["session"]["id"].as_str().unwrap().to_string();
    assert_eq!(r["session"]["isolation"]["cgroup"], "delegated");
    let apid = session_pid(&mut c, &aid).await;
    let acg = cgroup_of(apid, &format!("/hive5-{aid}")).await;
    assert_limits(&acg);
    let environ = environ_of(apid).await;
    assert!(environ.contains("HTTPS_PROXY=http://127.0.0.1:"), "{environ}");

    let r = c.call("session.start", json!({"kind": "terminal", "cwd": d.workspace, "terminal": {"command": ["/bin/sh"]}})).await.unwrap();
    let tid = r["session"]["id"].as_str().unwrap().to_string();
    let tpid = session_pid(&mut c, &tid).await;
    let tcg = cgroup_of(tpid, &format!("/hive5-{tid}")).await;
    assert_limits(&tcg);

    c.call("session.kill", json!({"sessionId": aid})).await.unwrap();
    wait_gone(&acg).await;
    c.call("session.kill", json!({"sessionId": tid, "remove": true})).await.unwrap();
    wait_gone(&tcg).await;
}

#[tokio::test]
async fn systemd_scope_wraps_the_network_less_sandbox() {
    let Some(bus) = scope_bus() else {
        eprintln!("skipped: running as root, or systemd-run --user --scope does not work for this user (no user manager / session bus)");
        return;
    };
    let mut d = TestDaemon::start_with(limits_config()).await;
    d.crash();
    d.extra_env.push(("HIVE5_CORE_CGROUP".into(), "systemd".into()));
    d.extra_env.push(("DBUS_SESSION_BUS_ADDRESS".into(), bus));
    d.spawn().await;
    let mut c = d.client().await;
    let st = c.call("server.status", json!({})).await.unwrap();
    if st["isolation"]["sandbox"] != "bwrap" || !c.hello["features"].as_array().unwrap().iter().any(|f| f == "seccomp") {
        eprintln!("skipped: bwrap or the seccomp filter is unavailable here");
        return;
    }
    subscribe(&mut c, json!({"types": ["agent.turn.finished"]})).await;
    let r = c
        .call(
            "session.start",
            json!({"kind": "agent", "cwd": d.workspace, "agent": {"permissionMode": "full"},
                   "isolation": {"sandbox": "bwrap", "required": true, "network": {"mode": "proxy"}}}),
        )
        .await
        .unwrap();
    let sid = r["session"]["id"].as_str().unwrap().to_string();
    assert_eq!(r["session"]["isolation"]["cgroup"], "systemd_scope");
    assert_eq!(r["session"]["isolation"]["sandbox"], "bwrap");
    c.call("session.send", json!({"sessionId": sid, "text": "env:HTTPS_PROXY"})).await.unwrap();
    let fin = wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &sid)).await;
    assert_eq!(fin["data"]["result"], "http://127.0.0.1:3128");
    let pid = session_pid(&mut c, &sid).await;
    let cg = cgroup_of(pid, &format!("hive5-{sid}-")).await;
    assert_limits(&cg);
    c.call("session.kill", json!({"sessionId": sid})).await.unwrap();
    wait_gone(&cg).await;
}
