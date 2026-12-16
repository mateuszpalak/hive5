#![cfg(unix)]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::*;
use hive5_core::error::ErrorReason;
use serde_json::json;
use std::os::unix::fs::{MetadataExt, PermissionsExt};

fn is_root() -> bool {
    nix::unistd::geteuid().is_root()
}

async fn root_daemon() -> (TestDaemon, std::path::PathBuf) {
    let d0 = tempfile::Builder::new().prefix("hcu").tempdir_in("/tmp").unwrap();
    let users = d0.path().join("users");
    std::fs::create_dir_all(users.join("u1/claude")).unwrap();
    std::fs::set_permissions(d0.path(), std::fs::Permissions::from_mode(0o711)).unwrap();
    std::fs::set_permissions(&users, std::fs::Permissions::from_mode(0o711)).unwrap();
    std::fs::set_permissions(users.join("u1"), std::fs::Permissions::from_mode(0o711)).unwrap();
    let users_keep = users.clone();
    std::mem::forget(d0);
    let d = TestDaemon::start_with(json!({
        "isolation": {"runAs": {"enabled": true, "uidRange": [42000, 42010], "sharedGid": 0, "configRoots": [users]}, "sandbox": "none"},
    }))
    .await;
    std::fs::set_permissions(d.dir.path(), std::fs::Permissions::from_mode(0o711)).unwrap();
    (d, users_keep)
}

#[tokio::test]
async fn run_as_session_reaches_its_files_and_approvals() {
    if !is_root() {
        eprintln!("skipped: needs root (scripts/core-root-test.sh)");
        return;
    }
    let (d, users) = root_daemon().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let cfg_dir = users.join("u1/claude");
    let long_prompt = "System instruction. ".repeat(4000);
    let r = c
        .call(
            "session.start",
            json!({"kind": "agent", "cwd": d.workspace, "isolation": {"runAsKey": "user:u1"},
                   "agent": {"prompt": "tool:Bash:ls", "permissionMode": "ask_first", "claudeConfigDir": cfg_dir, "systemPrompt": long_prompt}}),
        )
        .await
        .unwrap();
    let sid = r["session"]["id"].as_str().unwrap().to_string();
    let uid = u32::try_from(r["session"]["isolation"]["uid"].as_u64().expect("dropped uid")).expect("uid fits in u32");
    assert!((42000..=42010).contains(&uid));

    let req = wait_event(&mut c, T, |e| is(e, "approval.requested", &sid)).await;
    c.call("session.approve", json!({"sessionId": sid, "requestId": req["data"]["approval"]["requestId"], "decision": "allow"})).await.unwrap();
    let fin = wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &sid)).await;
    assert_eq!(fin["data"]["status"], "succeeded", "{}", d.log());
    assert_eq!(fin["data"]["result"], "allowed");

    let sdir = d.state.join("sessions").join(&sid);
    let m = std::fs::metadata(&sdir).unwrap();
    assert_eq!((m.uid(), m.mode() & 0o777), (0, 0o700));
    let m = std::fs::metadata(sdir.join("session.json")).unwrap();
    assert_eq!((m.uid(), m.mode() & 0o777), (0, 0o600));
    let x = d.state.join("srun").join(&sid);
    let m = std::fs::metadata(&x).unwrap();
    assert_eq!((m.uid(), m.gid(), m.mode() & 0o777), (0, uid, 0o750));
    let m = std::fs::metadata(x.join("mcp.json")).unwrap();
    assert_eq!((m.uid(), m.mode() & 0o777), (0, 0o640));
    assert!(x.join("prompt.txt").exists());
    assert_eq!(std::fs::metadata(d.state.join("homes").join(uid.to_string())).unwrap().uid(), uid);
    assert_eq!(std::fs::metadata(&cfg_dir).unwrap().uid(), uid);
    let inv = d.fake_invocations();
    assert_eq!(inv[0]["uid"].as_u64(), Some(u64::from(uid)), "{inv:?}");

    let cred = cfg_dir.join(".credentials.json");
    std::fs::write(&cred, "{}").unwrap();
    std::fs::set_permissions(&cred, std::fs::Permissions::from_mode(0o600)).unwrap();
    nix::unistd::chown(&cred, Some(nix::unistd::Uid::from_raw(uid)), None).unwrap();
    c.call("session.send", json!({"sessionId": sid, "text": "second"})).await.unwrap();
    wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &sid)).await;
    assert_eq!(std::fs::metadata(&cred).unwrap().mode() & 0o777, 0o660);
}

#[tokio::test]
async fn root_daemon_refuses_root_sessions_and_foreign_dirs() {
    if !is_root() {
        eprintln!("skipped: needs root (scripts/core-root-test.sh)");
        return;
    }
    let (d, _users) = root_daemon().await;
    let mut c = d.client().await;
    let e = rpc_err(c.call("session.start", json!({"kind": "agent", "cwd": d.workspace, "agent": {"permissionMode": "full"}})).await);
    assert_eq!(e.reason, ErrorReason::IsolationRequired);
    let e = rpc_err(c.call("session.start", json!({"kind": "terminal", "cwd": d.workspace, "isolation": {"runAsKey": "user:u1"}})).await);
    assert_eq!(e.reason, ErrorReason::IsolationRequired);
    let e = rpc_err(
        c.call("session.start", json!({"kind": "agent", "cwd": d.workspace, "isolation": {"runAsKey": "user:u1"}, "agent": {"claudeConfigDir": "/etc"}})).await,
    );
    assert_eq!(e.reason, ErrorReason::ConfigDirForbidden);
    assert_eq!(std::fs::metadata("/etc").unwrap().uid(), 0);
    let e = rpc_err(
        c.call("session.start", json!({"kind": "agent", "cwd": d.workspace, "env": {"PATH": "/tmp/evil"}, "isolation": {"runAsKey": "user:u1"}, "agent": {}}))
            .await,
    );
    assert_eq!(e.reason, ErrorReason::InvalidEnv);
}

#[tokio::test]
async fn tampered_session_state_is_not_trusted_after_restart() {
    if !is_root() {
        eprintln!("skipped: needs root (scripts/core-root-test.sh)");
        return;
    }
    let (mut d, users) = root_daemon().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let r = c
        .call(
            "session.start",
            json!({"kind": "agent", "cwd": d.workspace, "isolation": {"runAsKey": "user:u1"},
                   "agent": {"prompt": "Hi", "permissionMode": "full", "claudeConfigDir": users.join("u1/claude")}}),
        )
        .await
        .unwrap();
    let sid = r["session"]["id"].as_str().unwrap().to_string();
    let uid = r["session"]["isolation"]["uid"].as_u64().unwrap();
    wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &sid)).await;
    drop(c);
    d.crash();
    let path = d.state.join("sessions").join(&sid).join("session.json");
    let mut file: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    file["private"]["plan"]["uid"] = serde_json::Value::Null;
    file["private"]["plan"]["gid"] = serde_json::Value::Null;
    std::fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
    d.spawn().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    c.call("session.send", json!({"sessionId": sid, "text": "second"})).await.unwrap();
    let fin = wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &sid)).await;
    assert_eq!(fin["data"]["status"], "succeeded", "{}", d.log());
    let inv = d.fake_invocations();
    assert!(inv.iter().all(|i| i["uid"].as_u64() == Some(uid)), "{inv:?}");
}

#[tokio::test]
async fn run_as_sessions_cannot_start_in_a_folder_that_holds_the_state_dir() {
    if !is_root() {
        eprintln!("skipped: needs root (scripts/core-root-test.sh)");
        return;
    }
    let d = TestDaemon::start_with(json!({
        "workspaceRoots": ["/tmp"],
        "isolation": {"runAs": {"enabled": true, "uidRange": [42000, 42010], "sharedGid": 0}, "sandbox": "none"},
    }))
    .await;
    let mut c = d.client().await;
    let owner = std::fs::metadata(d.dir.path()).unwrap().uid();
    let e = rpc_err(
        c.call(
            "session.start",
            json!({"kind": "agent", "cwd": d.dir.path(), "isolation": {"runAsKey": "user:u1"}, "agent": {"prompt": "hi", "permissionMode": "full"}}),
        )
        .await,
    );
    assert_eq!(e.reason, ErrorReason::InvalidParams, "{e:?}");
    assert_eq!(std::fs::metadata(d.dir.path()).unwrap().uid(), owner, "the folder holding the state dir is not handed over");
    assert_eq!(std::fs::metadata(&d.state).unwrap().uid(), 0, "the state dir stays the daemon's");
}
