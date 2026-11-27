#![cfg(unix)] // daemon end-to-end tests use unix sockets and a POSIX fake CLI
#![allow(clippy::result_large_err)]
//! herdr integration (docs/HIVE-CORE.md §17) against a fake herdr: a unix socket speaking
//! herdr's NDJSON API and a fake `herdr` binary that records `pane report-agent` calls.

mod common;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::*;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

type Calls = Arc<Mutex<Vec<(String, Value)>>>;

/// Fake herdr server at `<dir>/xdg/herdr/herdr.sock` (where the test daemon looks).
fn fake_herdr(d: &TestDaemon) -> Calls {
    let dir = d.dir.path().join("xdg/herdr");
    std::fs::create_dir_all(&dir).unwrap();
    let listener = tokio::net::UnixListener::bind(dir.join("herdr.sock")).unwrap();
    let calls: Calls = Arc::default();
    let c2 = calls.clone();
    tokio::spawn(async move {
        loop {
            let Ok((s, _)) = listener.accept().await else { break };
            let calls = c2.clone();
            tokio::spawn(async move {
                let (r, mut w) = s.into_split();
                let mut lines = BufReader::new(r).lines();
                while let Ok(Some(l)) = lines.next_line().await {
                    let req: Value = serde_json::from_str(&l).unwrap();
                    let method = req["method"].as_str().unwrap_or("").to_string();
                    calls.lock().unwrap().push((method.clone(), req["params"].clone()));
                    let result = match method.as_str() {
                        "agent.list" => json!({"type": "agent_list", "agents": [
                            {"pane_id": "w1:p1", "terminal_id": "t1", "workspace_id": "w1", "tab_id": "w1:t1", "focused": true,
                             "agent_status": "working", "agent": "claude", "terminal_title_stripped": "refaktor logowania", "cwd": "/repo", "revision": 1},
                        ]}),
                        "workspace.list" => json!({"type": "workspace_list", "workspaces": []}),
                        "workspace.create" => {
                            json!({"type": "workspace_created", "workspace": {"workspace_id": "w2", "active_tab_id": "w2:t1", "label": "Hive5"}})
                        }
                        "layout.apply" => json!({"type": "layout_apply", "layout": {}}),
                        "pane.read" => json!({"type": "pane_read", "read": {"pane_id": req["params"]["pane_id"], "text": "> claude\nGotowe."}}),
                        _ => Value::Null,
                    };
                    let resp = json!({"id": req["id"], "result": result});
                    let _ = w.write_all(format!("{resp}\n").as_bytes()).await;
                }
            });
        }
    });
    calls
}

async fn wait_for<T>(mut f: impl FnMut() -> Option<T>) -> T {
    for _ in 0..300 {
        if let Some(v) = f() {
            return v;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("condition not met in time");
}

async fn start_terminal(c: &mut hive_core::client::Client, d: &TestDaemon, name: &str) -> String {
    let r = c.call("session.start", json!({"kind": "terminal", "cwd": d.workspace, "name": name, "terminal": {"command": ["/bin/sh"]}})).await.unwrap();
    r["session"]["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn off_by_default_and_silent_without_herdr() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let st = c.call("herdr.status", json!({})).await.unwrap();
    assert_eq!(st["herdr"]["settings"], json!({"export": false, "import": false}));
    assert_eq!(st["herdr"]["available"], false);
    // turned on, but no herdr on this machine: no sessions, a readable reason
    c.call("herdr.configure", json!({"export": true, "import": true})).await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    let s = c.call("herdr.sessions", json!({})).await.unwrap();
    assert_eq!(s["available"], false);
    assert_eq!(s["sessions"], json!([]));
    let st = c.call("herdr.status", json!({})).await.unwrap();
    assert!(st["herdr"]["lastError"].as_str().unwrap().contains("herdr"), "{st}");
    let r = rpc_err(c.call("herdr.read", json!({"sessionId": "herdr:default:w1:p1"})).await);
    assert_eq!(r.reason, "herdr_unavailable");
}

#[tokio::test]
async fn exports_sessions_and_imports_herdr_agents() {
    let d = TestDaemon::start().await;
    let calls = fake_herdr(&d);
    let mut c = d.client().await;
    // the device setting (runner.json); config.json `herdr` would enable it locally instead
    c.call("herdr.configure", json!({"export": true, "import": true})).await.unwrap();
    let sid = start_terminal(&mut c, &d, "Agent Ali").await;

    // export: one tab in a new „Hive5" workspace, replacing its shell tab, running hive-core attach
    let apply = wait_for(|| calls.lock().unwrap().iter().find(|(m, _)| m == "layout.apply").map(|(_, p)| p.clone())).await;
    assert_eq!(apply["tab_id"], "w2:t1");
    assert_eq!(apply["tab_label"], "Agent Ali");
    assert_eq!(apply["focus"], false);
    let cmd = apply["root"]["command"].as_array().unwrap();
    assert!(cmd[0].as_str().unwrap().ends_with("hive-core"));
    assert_eq!(&cmd[1..], &[json!("attach"), json!(sid), json!("--control")]);
    assert_eq!(apply["root"]["env"]["HIVE_CORE_SOCKET"], json!(d.socket));
    let create = calls.lock().unwrap().iter().find(|(m, _)| m == "workspace.create").map(|(_, p)| p.clone()).unwrap();
    assert_eq!(create["label"], "Hive5");

    // import: herdr's agent pane is a local session
    let sessions = {
        let mut got = Value::Null;
        for _ in 0..100 {
            got = c.call("herdr.sessions", json!({})).await.unwrap();
            if got["sessions"].as_array().is_some_and(|a| !a.is_empty()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        got
    };
    assert_eq!(sessions["available"], true);
    let first = &sessions["sessions"][0];
    assert_eq!(first["id"], "herdr:default:w1:p1");
    assert_eq!(first["status"], "working");
    assert_eq!(first["agent"], "claude");
    assert_eq!(first["title"], "refaktor logowania");
    let text = c.call("herdr.read", json!({"sessionId": "herdr:default:w1:p1"})).await.unwrap();
    assert_eq!(text["text"], "> claude\nGotowe.");
    let st = c.call("herdr.status", json!({})).await.unwrap();
    assert_eq!(st["herdr"]["exported"], 1);
    assert_eq!(st["herdr"]["imported"], 1);

    // the export happens once per session
    tokio::time::sleep(Duration::from_millis(2500)).await;
    assert_eq!(calls.lock().unwrap().iter().filter(|(m, _)| m == "layout.apply").count(), 1);

    // import off: nothing imported, reads refused
    c.call("herdr.configure", json!({"import": false})).await.unwrap();
    let s = c.call("herdr.sessions", json!({})).await.unwrap();
    assert_eq!(s["sessions"], json!([]));
    assert_eq!(rpc_err(c.call("herdr.read", json!({"sessionId": "herdr:default:w1:p1"})).await).reason, "herdr_unavailable");
}

fn fake_herdr_bin(dir: &Path) -> (PathBuf, PathBuf) {
    let log = dir.join("herdr-cli.log");
    let bin = dir.join("herdr");
    std::fs::write(&bin, format!("#!/bin/sh\necho \"$@\" >> '{}'\n", log.display())).unwrap();
    let mut p = std::fs::metadata(&bin).unwrap().permissions();
    std::os::unix::fs::PermissionsExt::set_mode(&mut p, 0o755);
    std::fs::set_permissions(&bin, p).unwrap();
    (bin, log)
}

/// `hive-core attach` inside a herdr pane reports the session to the pane and releases it on exit.
#[tokio::test]
async fn attach_reports_state_to_its_herdr_pane() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let sid = start_terminal(&mut c, &d, "Terminal").await;
    let (bin, log) = fake_herdr_bin(d.dir.path());
    let mut attach = tokio::process::Command::new(env!("CARGO_BIN_EXE_hive-core"))
        .args(["--socket"])
        .arg(&d.socket)
        .args(["attach", &sid])
        .env("HERDR_ENV", "1")
        .env("HERDR_PANE_ID", "w1:p9")
        .env("HERDR_BIN_PATH", &bin)
        .env("PATH", "/usr/bin:/bin")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let first = wait_for(|| std::fs::read_to_string(&log).ok().filter(|l| l.contains("report-agent"))).await;
    assert!(first.contains("pane report-agent w1:p9 --source hive5 --agent Hive5 --state "), "{first}");
    assert!(first.contains(&format!("--agent-session-id {sid}")), "{first}");
    assert!(!first.contains(" -- hive-core"), "no resume argv when hive-core is not on PATH: {first}");
    // the session ends → attach exits and releases the pane
    c.call("session.kill", json!({"sessionId": sid, "signal": "KILL"})).await.unwrap();
    let status = tokio::time::timeout(T, attach.wait()).await.expect("attach exits").unwrap();
    assert!(status.success());
    let all = std::fs::read_to_string(&log).unwrap();
    // reports are fire-and-forget, so their lines may land in any order; herdr orders them by
    // `--seq` (it drops a report whose seq is not higher) — the release must carry the highest one
    let seq_of = |l: &str| l.split_whitespace().skip_while(|w| *w != "--seq").nth(1).and_then(|n| n.parse::<u64>().ok()).unwrap();
    let release = all.lines().find(|l| l.starts_with("pane release-agent w1:p9 --source hive5 --agent Hive5 --seq")).unwrap_or_else(|| panic!("{all}"));
    assert!(all.lines().all(|l| seq_of(l) <= seq_of(release)), "{all}");
}
