#![cfg(unix)]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use base64::Engine;
use common::*;
use hive5_core::error::ErrorReason;
use serde_json::json;
use std::time::Duration;

async fn output_until(c: &mut hive5_core::client::Client, attachment: &str, needle: &str) -> String {
    let mut all = String::new();
    let fut = async {
        loop {
            let n = c.next_notification().await.unwrap();
            if n["method"] == "terminal.output" && n["params"]["attachmentId"] == attachment {
                let bytes = base64::engine::general_purpose::STANDARD.decode(n["params"]["dataBase64"].as_str().unwrap()).unwrap();
                all.push_str(&String::from_utf8_lossy(&bytes));
                if all.contains(needle) {
                    return;
                }
            }
        }
    };
    tokio::time::timeout(T, fut).await.unwrap_or_else(|_| panic!("no {needle:?} in output: {all:?}"));
    all
}

async fn wait_for_prompt(c: &mut hive5_core::client::Client, sid: &str) {
    let fut = async {
        loop {
            let s = c.call("session.read", json!({"sessionId": sid, "format": "screen"})).await.unwrap();
            if s["screen"]["lines"].as_array().unwrap().iter().any(|l| !l.as_str().unwrap().is_empty()) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(T, fut).await.expect("the shell shows its prompt");
}

#[tokio::test]
async fn terminal_lifecycle() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let r =
        c.call("session.start", json!({"kind": "terminal", "cwd": d.workspace, "terminal": {"command": ["/bin/sh"], "cols": 80, "rows": 10}})).await.unwrap();
    let sid = r["session"]["id"].as_str().unwrap().to_string();
    assert_eq!(r["session"]["terminal"]["cols"], 80);
    assert_eq!(r["session"]["lifecycle"], "running");
    assert!(r["session"]["pid"].as_u64().is_some());
    let a = c.call("session.attach", json!({"sessionId": sid, "mode": "control"})).await.unwrap();
    let att = a["attachmentId"].as_str().unwrap().to_string();
    assert!(a["screen"]["lines"].is_array());
    assert_eq!(a["session"]["terminal"]["controller"], c.hello["connectionId"]);

    wait_for_prompt(&mut c, &sid).await;
    c.call("terminal.input", json!({"sessionId": sid, "data": "echo hive-$((40+2))", "keys": ["Enter"]})).await.unwrap();
    output_until(&mut c, &att, "hive-42").await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    let s = c.call("session.read", json!({"sessionId": sid, "format": "screen"})).await.unwrap();
    let lines: Vec<String> = serde_json::from_value(s["screen"]["lines"].clone()).unwrap();
    assert!(lines.iter().any(|l| l == "hive-42"), "{lines:?}");
    assert_eq!(s["screen"]["rows"], 10);
    assert!(s["screen"]["outputSeq"].as_u64().unwrap() > 0);

    let st = c.call("session.get", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(st["session"]["status"], "working");
    tokio::time::sleep(Duration::from_millis(2600)).await;
    let st = c.call("session.get", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(st["session"]["status"], "idle");

    subscribe(&mut c, json!({"sessionIds": [sid]})).await;
    c.call("session.send", json!({"sessionId": sid, "text": "printf '\\033]2;Title\\007'", "enter": true})).await.unwrap();
    let t = wait_event(&mut c, T, |e| e["type"] == "terminal.title").await;
    assert_eq!(t["data"]["title"], "Title");

    let mut c2 = d.client().await;
    let e = rpc_err(c2.call("terminal.input", json!({"sessionId": sid, "data": "x"})).await);
    assert_eq!(e.reason, ErrorReason::NotController);
    let e = rpc_err(c2.call("session.attach", json!({"sessionId": sid, "mode": "control"})).await);
    assert_eq!(e.reason, ErrorReason::NotController);
    let obs = c2.call("session.attach", json!({"sessionId": sid, "mode": "observe"})).await.unwrap();
    assert!(obs["screen"]["lines"].as_array().unwrap().iter().any(|l| l == "hive-42"));
    let a2 = c2.call("session.attach", json!({"sessionId": sid, "mode": "control", "force": true})).await.unwrap();
    let att2 = a2["attachmentId"].as_str().unwrap().to_string();
    let det = tokio::time::timeout(T, async {
        loop {
            let n = c.next_notification().await.unwrap();
            if n["method"] == "session.detached" {
                return n;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(det["params"]["reason"], "taken_over");
    assert_eq!(det["params"]["attachmentId"], att.as_str());

    c2.call("terminal.resize", json!({"sessionId": sid, "cols": 100, "rows": 20})).await.unwrap();
    let s = c2.call("session.get", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(s["session"]["terminal"]["cols"], 100);
    c2.call("terminal.input", json!({"sessionId": sid, "data": "stty size", "keys": ["Enter"]})).await.unwrap();
    output_until(&mut c2, &att2, "20 100").await;

    c2.call("terminal.input", json!({"sessionId": sid, "data": "sleep 30", "keys": ["Enter"]})).await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    c2.call("session.interrupt", json!({"sessionId": sid})).await.unwrap();
    c2.call("terminal.input", json!({"sessionId": sid, "data": "echo after-int", "keys": ["Enter"]})).await.unwrap();
    output_until(&mut c2, &att2, "after-int").await;
    c2.call("terminal.input", json!({"sessionId": sid, "data": "exit 0", "keys": ["Enter"]})).await.unwrap();
    let ex = wait_event(&mut c, T, |e| e["type"] == "session.exited").await;
    assert_eq!(ex["data"]["exitCode"], 0);
    let st = wait_event(&mut c, T, |e| e["type"] == "session.status" && e["data"]["status"] == "done").await;
    assert_eq!(st["data"]["lifecycle"], "exited");
    let e = rpc_err(c.call("terminal.input", json!({"sessionId": sid, "data": "x"})).await);
    assert_eq!(e.reason, ErrorReason::SessionExited);
    let s = c.call("session.read", json!({"sessionId": sid, "format": "screen"})).await.unwrap();
    assert!(s["screen"]["lines"].as_array().unwrap().iter().any(|l| l.as_str().unwrap().ends_with("after-int")), "{s}");
    assert!(d.state.join("sessions").join(&sid).join("screen.txt").exists());
}

#[tokio::test]
async fn terminal_exit_code_kill_and_restart() {
    let mut d = TestDaemon::start().await;
    let (failing, alive) = {
        let mut c = d.client().await;
        subscribe(&mut c, json!({})).await;
        let r =
            c.call("session.start", json!({"kind": "terminal", "cwd": d.workspace, "terminal": {"command": ["sh", "-c", "echo bye; exit 7"]}})).await.unwrap();
        let failing = r["session"]["id"].as_str().unwrap().to_string();
        let ex = wait_event(&mut c, T, |e| is(e, "session.exited", &failing)).await;
        assert_eq!(ex["data"]["exitCode"], 7);
        let st = wait_event(&mut c, T, |e| is(e, "session.status", &failing) && e["data"]["lifecycle"] == "exited").await;
        let _ = st;
        let g = c.call("session.get", json!({"sessionId": failing})).await.unwrap();
        assert_eq!(g["session"]["status"], "error");
        assert_eq!(g["session"]["terminal"]["exitCode"], 7);

        let r = c.call("session.start", json!({"kind": "terminal", "cwd": d.workspace, "name": "long"})).await.unwrap();
        let alive = r["session"]["id"].as_str().unwrap().to_string();
        let r = c.call("session.start", json!({"kind": "terminal", "cwd": d.workspace, "terminal": {"command": ["sleep", "60"]}})).await.unwrap();
        let killed = r["session"]["id"].as_str().unwrap().to_string();
        c.call("session.kill", json!({"sessionId": killed})).await.unwrap();
        let ex = wait_event(&mut c, T, |e| is(e, "session.exited", &killed)).await;
        assert_eq!(ex["data"]["reason"], "killed");
        (failing, alive)
    };
    d.crash();
    d.spawn().await;
    let mut c = d.client().await;
    let g = c.call("session.get", json!({"sessionId": alive})).await.unwrap();
    assert_eq!(g["session"]["lifecycle"], "exited");
    assert_eq!(g["session"]["statusReason"], "daemon_restart");
    let g = c.call("session.get", json!({"sessionId": failing})).await.unwrap();
    assert_eq!(g["session"]["terminal"]["exitCode"], 7);
    let s = c.call("session.read", json!({"sessionId": failing, "format": "screen"})).await.unwrap();
    assert!(s["screen"]["lines"].as_array().unwrap().iter().any(|l| l == "bye"), "{s}");
}

#[tokio::test]
async fn only_taking_control_clears_an_input_overrun() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let command = ["/bin/sh", "-c", "stty raw -echo; sleep 30"];
    let r = c.call("session.start", json!({"kind": "terminal", "cwd": d.workspace, "terminal": {"command": command, "cols": 80, "rows": 10}})).await.unwrap();
    let sid = r["session"]["id"].as_str().unwrap().to_string();
    c.call("session.attach", json!({"sessionId": sid, "mode": "control"})).await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    let chunk = base64::engine::general_purpose::STANDARD.encode(vec![b'x'; 5 * 1024 * 1024]);
    c.call("terminal.input", json!({"sessionId": sid, "dataBase64": chunk})).await.unwrap();
    let e = rpc_err(c.call("terminal.input", json!({"sessionId": sid, "dataBase64": chunk})).await);
    assert_eq!(e.reason, ErrorReason::QueueFull);
    let e = rpc_err(c.call("terminal.input", json!({"sessionId": sid, "data": "y"})).await);
    assert_eq!(e.reason, ErrorReason::QueueFull, "nothing after a refused input gets in");
    let mut c2 = d.client().await;
    c2.call("session.attach", json!({"sessionId": sid, "mode": "observe"})).await.unwrap();
    let e = rpc_err(c.call("terminal.input", json!({"sessionId": sid, "data": "y"})).await);
    assert_eq!(e.reason, ErrorReason::QueueFull, "an observer does not clear the overrun");
    c.call("session.attach", json!({"sessionId": sid, "mode": "control"})).await.unwrap();
    c.call("terminal.input", json!({"sessionId": sid, "data": "y"})).await.unwrap();
    c.call("session.kill", json!({"sessionId": sid, "signal": "KILL", "remove": true})).await.unwrap();
}

#[tokio::test]
async fn a_control_attach_from_a_closed_connection_leaves_no_controller() {
    use hive5_core::daemon::{Daemon, DaemonOptions};
    use hive5_core::rpc::conn::{AttachMode, ConnHandle};
    let dir = tempfile::Builder::new().prefix("hc").tempdir_in("/tmp").unwrap();
    let workspace = dir.path().join("ws");
    std::fs::create_dir_all(&workspace).unwrap();
    let paths = hive5_core::paths::Paths::resolve(Some(&dir.path().join("st")), Some(&dir.path().join("st/run/hc.sock")));
    let config: hive5_core::config::Config = serde_json::from_value(json!({"workspaceRoots": [workspace], "isolation": {"sandbox": "none"}})).unwrap();
    let d = Daemon::new(DaemonOptions { paths, config, self_exe: std::env::current_exe().unwrap(), runner: false }).unwrap();
    let params = serde_json::from_value(json!({"kind": "terminal", "cwd": workspace, "terminal": {"command": ["/bin/sh", "-c", "sleep 30"]}})).unwrap();
    let (session, _) = d.start_session(params).await.unwrap();
    let (conn, _rx) = ConnHandle::new("c-closed".into(), None);
    conn.close();
    d.connection_closed(&conn);
    d.attach(&conn, &session.id, AttachMode::Control, false).unwrap();
    let s = d.get(&session.id).unwrap().snapshot();
    assert!(s.terminal.unwrap().controller.is_none(), "a dead connection does not keep control");
    let (other, _rx2) = ConnHandle::new("c-live".into(), None);
    d.attach(&other, &session.id, AttachMode::Control, false).expect("another client can take control");
    d.kill(&session.id, hive5_core::signal::StopSignal::Kill, true).await.unwrap();
}
