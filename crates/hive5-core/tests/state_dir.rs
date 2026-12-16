#![cfg(unix)]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::*;
use hive5_core::error::ErrorReason;
use serde_json::{json, Value};

async fn start(c: &mut hive5_core::client::Client, kind: &str, cwd: &std::path::Path) -> Result<Value, hive5_core::client::ClientError> {
    let body = match kind {
        "agent" => json!({"kind": "agent", "cwd": cwd, "agent": {"prompt": "hi", "permissionMode": "full"}}),
        _ => json!({"kind": "terminal", "cwd": cwd, "terminal": {"command": ["/bin/sh", "-c", "sleep 5"]}}),
    };
    c.call("session.start", body).await
}

async fn refuses_folders_holding_the_state_dir(sandbox: &str) {
    let d = TestDaemon::start_with(json!({"workspaceRoots": ["/tmp"], "isolation": {"sandbox": sandbox}})).await;
    let mut c = d.client().await;
    for kind in ["agent", "terminal"] {
        for cwd in [d.dir.path(), d.state.as_path()] {
            let e = rpc_err(start(&mut c, kind, cwd).await);
            assert_eq!(e.reason, ErrorReason::InvalidParams, "{kind} in {}: {e:?}", cwd.display());
            assert!(e.message.contains("holds the Hive5 Core state directory"), "{}", e.message);
        }
    }
    let homes = d.state.join("homes").join("1234");
    std::fs::create_dir_all(&homes).unwrap();
    for kind in ["agent", "terminal"] {
        for cwd in [d.state.join("sessions"), homes.clone()] {
            let e = rpc_err(start(&mut c, kind, &cwd).await);
            assert_eq!(e.reason, ErrorReason::InvalidParams, "{kind} in {}: {e:?}", cwd.display());
            assert!(e.message.contains("lies inside the Hive5 Core state directory"), "{}", e.message);
        }
    }
    let extra = c
        .call(
            "session.start",
            json!({"kind": "terminal", "cwd": d.workspace, "terminal": {"command": ["/bin/sh", "-c", "sleep 5"]}, "isolation": {"readablePaths": [homes]}}),
        )
        .await;
    let e = rpc_err(extra);
    assert!(e.message.contains("lies inside the Hive5 Core state directory"), "{}", e.message);
    let ok = start(&mut c, "terminal", &d.workspace).await;
    assert!(ok.is_ok() || sandbox != "none", "a normal project folder still works: {ok:?}");
    if sandbox == "none" {
        start(&mut c, "agent", &d.workspace).await.unwrap();
        for folder in [d.state.join("scratch").join("a1"), d.state.join("worktrees").join("r1")] {
            std::fs::create_dir_all(&folder).unwrap();
            start(&mut c, "terminal", &folder).await.unwrap_or_else(|e| panic!("{} still starts: {e:?}", folder.display()));
        }
    }
}

#[tokio::test]
async fn sessions_cannot_start_in_a_folder_that_holds_the_state_dir() {
    refuses_folders_holding_the_state_dir("none").await;
}

#[tokio::test]
async fn sandboxed_sessions_cannot_start_in_a_folder_that_holds_the_state_dir() {
    refuses_folders_holding_the_state_dir("auto").await;
}

#[tokio::test]
async fn a_persisted_session_whose_cwd_holds_the_state_dir_cannot_relaunch() {
    let mut d = TestDaemon::start_with(json!({"workspaceRoots": ["/tmp"]})).await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"prompt": "hi", "permissionMode": "full"})).await;
    wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &sid)).await;
    drop(c);
    d.crash();
    let file = d.state.join("sessions").join(&sid).join("session.json");
    let mut saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    saved["session"]["cwd"] = json!(d.dir.path());
    std::fs::write(&file, serde_json::to_vec(&saved).unwrap()).unwrap();
    d.spawn().await;
    let mut c = d.client().await;
    let sent = c.call("session.send", json!({"sessionId": sid, "text": "again"})).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let started = d.fake_invocations().iter().filter(|e| e.get("argv").is_some()).count();
    assert_eq!(started, 1, "the session does not relaunch in a folder holding the state dir: {sent:?}");
    assert!(d.log().contains("isolation of a persisted session is not available any more"), "{}", d.log());
}
