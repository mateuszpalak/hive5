#![cfg(unix)] // daemon end-to-end tests use unix sockets and a POSIX fake CLI
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)] // test helpers outside #[test] fns
//! Root daemon with per-session uids (docker: `docker/hive-entrypoint.sh`). Runs only as root —
//! `scripts/core-root-test.sh` executes it in a container; elsewhere every test is a no-op.

mod common;

use common::*;
use hive5_core::error::ErrorReason;
use serde_json::json;
use std::os::unix::fs::{MetadataExt, PermissionsExt};

fn is_root() -> bool {
    nix::unistd::geteuid().is_root()
}

/// Root daemon config: run-as on, config dir confined to `<tmp>/users`.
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
    // the session uid must reach the workspace, the fake CLI and the hive5-core binary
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
    let long_prompt = "Instrukcja systemowa. ".repeat(4000);
    let r = c
        .call(
            "session.start",
            json!({"kind": "agent", "cwd": d.workspace, "isolation": {"runAsKey": "user:u1"},
                   "agent": {"prompt": "tool:Bash:ls", "permissionMode": "ask_first", "claudeConfigDir": cfg_dir, "systemPrompt": long_prompt}}),
        )
        .await
        .unwrap();
    let sid = r["session"]["id"].as_str().unwrap().to_string();
    let uid = r["session"]["isolation"]["uid"].as_u64().expect("dropped uid") as u32;
    assert!((42000..=42010).contains(&uid));

    // the permission tool works: the fake CLI (running as the uid) reached mcp.json + the socket
    let req = wait_event(&mut c, T, |e| is(e, "approval.requested", &sid)).await;
    c.call("session.approve", json!({"sessionId": sid, "requestId": req["data"]["approval"]["requestId"], "decision": "allow"})).await.unwrap();
    let fin = wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &sid)).await;
    assert_eq!(fin["data"]["status"], "succeeded", "{}", d.log());
    assert_eq!(fin["data"]["result"], "allowed");

    // session.json stays daemon-only, the exchange dir is root-owned and only group-readable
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
    // the uid's HOME and the config dir were handed over
    assert_eq!(std::fs::metadata(d.state.join("homes").join(uid.to_string())).unwrap().uid(), uid);
    assert_eq!(std::fs::metadata(&cfg_dir).unwrap().uid(), uid);
    let inv = d.fake_invocations();
    assert_eq!(inv[0]["uid"].as_u64(), Some(uid as u64), "{inv:?}");

    // a token refresh by the CLI leaves .credentials.json 0600: the next turn end re-shares it
    let cred = cfg_dir.join(".credentials.json");
    std::fs::write(&cred, "{}").unwrap();
    std::fs::set_permissions(&cred, std::fs::Permissions::from_mode(0o600)).unwrap();
    nix::unistd::chown(&cred, Some(nix::unistd::Uid::from_raw(uid)), None).unwrap();
    c.call("session.send", json!({"sessionId": sid, "text": "druga"})).await.unwrap();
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
    // no runAsKey → would run as root
    let e = rpc_err(c.call("session.start", json!({"kind": "agent", "cwd": d.workspace, "agent": {"permissionMode": "full"}})).await);
    assert_eq!(e.reason, ErrorReason::IsolationRequired);
    // terminals cannot drop the uid
    let e = rpc_err(c.call("session.start", json!({"kind": "terminal", "cwd": d.workspace, "isolation": {"runAsKey": "user:u1"}})).await);
    assert_eq!(e.reason, ErrorReason::IsolationRequired);
    // claudeConfigDir outside the configured roots is never handed over
    let e = rpc_err(
        c.call("session.start", json!({"kind": "agent", "cwd": d.workspace, "isolation": {"runAsKey": "user:u1"}, "agent": {"claudeConfigDir": "/etc"}})).await,
    );
    assert_eq!(e.reason, ErrorReason::ConfigDirForbidden);
    assert_eq!(std::fs::metadata("/etc").unwrap().uid(), 0);
    // the client cannot choose the executed binary through PATH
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
                   "agent": {"prompt": "Cześć", "permissionMode": "full", "claudeConfigDir": users.join("u1/claude")}}),
        )
        .await
        .unwrap();
    let sid = r["session"]["id"].as_str().unwrap().to_string();
    let uid = r["session"]["isolation"]["uid"].as_u64().unwrap();
    wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &sid)).await;
    drop(c);
    d.crash();
    // a forged session.json with `plan.uid: null` (as a session uid could have planted it)
    let path = d.state.join("sessions").join(&sid).join("session.json");
    let mut file: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    file["private"]["plan"]["uid"] = serde_json::Value::Null;
    file["private"]["plan"]["gid"] = serde_json::Value::Null;
    std::fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
    d.spawn().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    // the plan is recomputed from the run-as key: the next turn still runs as the uid
    c.call("session.send", json!({"sessionId": sid, "text": "druga"})).await.unwrap();
    let fin = wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &sid)).await;
    assert_eq!(fin["data"]["status"], "succeeded", "{}", d.log());
    let inv = d.fake_invocations();
    assert!(inv.iter().all(|i| i["uid"].as_u64() == Some(uid)), "{inv:?}");
}
