#![cfg(unix)] // daemon end-to-end tests use unix sockets and a POSIX fake CLI
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)] // test helpers outside #[test] fns
//! herdr integration (docs/HIVE5-CORE.md §17) against a fake herdr: a unix socket speaking
//! herdr's NDJSON API and a fake `herdr` binary that records `pane report-agent` calls.

mod common;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::*;
use hive5_core::error::ErrorReason;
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

async fn start_terminal(c: &mut hive5_core::client::Client, d: &TestDaemon, name: &str) -> String {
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
    assert_eq!(r.reason, ErrorReason::HerdrUnavailable);
}

#[tokio::test]
async fn exports_sessions_and_imports_herdr_agents() {
    let d = TestDaemon::start().await;
    let calls = fake_herdr(&d);
    let mut c = d.client().await;
    // the device setting (runner.json); config.json `herdr` would enable it locally instead
    c.call("herdr.configure", json!({"export": true, "import": true})).await.unwrap();
    let sid = start_terminal(&mut c, &d, "Agent Ali").await;

    // export: one tab in a new „Hive5" workspace, replacing its shell tab, running hive5-core attach
    let apply = wait_for(|| calls.lock().unwrap().iter().find(|(m, _)| m == "layout.apply").map(|(_, p)| p.clone())).await;
    assert_eq!(apply["tab_id"], "w2:t1");
    assert_eq!(apply["tab_label"], "Agent Ali");
    assert_eq!(apply["focus"], false);
    let cmd = apply["root"]["command"].as_array().unwrap();
    assert!(cmd[0].as_str().unwrap().ends_with("hive5-core"));
    assert_eq!(&cmd[1..], &[json!("attach"), json!(sid), json!("--control")]);
    assert_eq!(apply["root"]["env"]["HIVE5_CORE_SOCKET"], json!(d.socket));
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
    assert_eq!(rpc_err(c.call("herdr.read", json!({"sessionId": "herdr:default:w1:p1"})).await).reason, ErrorReason::HerdrUnavailable);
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

/// `hive5-core attach` inside a herdr pane reports the session to the pane and releases it on exit.
#[tokio::test]
async fn attach_reports_state_to_its_herdr_pane() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let sid = start_terminal(&mut c, &d, "Terminal").await;
    let (bin, log) = fake_herdr_bin(d.dir.path());
    let mut attach = tokio::process::Command::new(env!("CARGO_BIN_EXE_hive5-core"))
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
    assert!(!first.contains(" -- hive5-core"), "no resume argv when hive5-core is not on PATH: {first}");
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

// ---- herdr core (hc, the Herdr app) -------------------------------------------------------------------

/// Fake herdr core at `<dir>/st/herdr-core/default/default.sock` — where the Herdr app's core
/// listens (`$XDG_STATE_HOME/herdr-core/<session>/<session>.sock`). JSON-RPC 2.0, numeric ids;
/// it knows none of the herdr TUI's methods (`agent.list` → unknown_method, like hc 0.1.22).
fn fake_hc(d: &TestDaemon) -> Calls {
    let dir = d.dir.path().join("st/herdr-core/default");
    std::fs::create_dir_all(&dir).unwrap();
    let listener = tokio::net::UnixListener::bind(dir.join("default.sock")).unwrap();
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
                    assert_eq!(req["jsonrpc"], "2.0", "{req}");
                    let method = req["method"].as_str().unwrap_or("").to_string();
                    calls.lock().unwrap().push((method.clone(), req["params"].clone()));
                    let exported: Vec<Value> = calls
                        .lock()
                        .unwrap()
                        .iter()
                        .filter(|(m, _)| m == "terminal.run")
                        .enumerate()
                        .map(|(i, (_, p))| json!({"address": format!("t{}", 20 + i), "state": "live", "labels": p["labels"], "status": {"app": "hive5", "state": "idle"}}))
                        .collect();
                    let result = match method.as_str() {
                        "hello" => Ok(
                            json!({"generation": 1, "version": "0.1.22", "core": {"id": "c0", "name": "mac"}, "framed": false, "methods": [], "features": []}),
                        ),
                        "terminal.list" => {
                            let mut ts = vec![
                                json!({"address": "t5s", "state": "live", "status": null, "cwd": "/Users/ala", "labels": {"herdr.space": "sp1", "where": "hive / 1"}}),
                                json!({"address": "t5t", "state": "live", "cwd": "/repo", "status": {"app": "claude-code", "state": "working", "title": "refaktor logowania"},
                                       "labels": {"herdr.space": "sp1", "herdr.tab": "tb1", "where": "hive / Claude Code"}}),
                            ];
                            ts.extend(exported);
                            if req["params"]["labels"]["hive5"] == "1" {
                                ts.retain(|t| t["labels"]["hive5"] == "1");
                            }
                            Ok(json!({"hidden_finished": 0, "machines": [], "terminals": ts}))
                        }
                        "terminal.run" => Ok(json!({"address": "t20", "state": "live"})),
                        "terminal.read" => Ok(json!({"complete": true, "how": "history", "text": "> claude\nGotowe."})),
                        _ => Err(json!({"code": -32601, "data": {"kind": "unknown_method"}, "message": format!("unknown method \"{method}\"")})),
                    };
                    let resp = match result {
                        Ok(r) => json!({"jsonrpc": "2.0", "id": req["id"], "result": r}),
                        Err(e) => json!({"jsonrpc": "2.0", "id": req["id"], "error": e}),
                    };
                    let _ = w.write_all(format!("{resp}\n").as_bytes()).await;
                }
            });
        }
    });
    calls
}

/// The product owner's setup: the Herdr app (herdr-core 0.1.22) and no `~/.config/herdr` at all.
#[tokio::test]
async fn works_with_herdr_core_of_the_herdr_app() {
    let d = TestDaemon::start().await;
    let calls = fake_hc(&d);
    let mut c = d.client().await;
    c.call("herdr.configure", json!({"export": true, "import": true})).await.unwrap();
    let sid = start_terminal(&mut c, &d, "Agent Ali").await;

    // export: an hc terminal in the Hive5 space, running hive5-core attach
    let run = wait_for(|| calls.lock().unwrap().iter().find(|(m, _)| m == "terminal.run").map(|(_, p)| p.clone())).await;
    let argv = run["argv"].as_array().unwrap();
    assert!(argv[0].as_str().unwrap().ends_with("hive5-core"));
    assert_eq!(&argv[1..], &[json!("attach"), json!(sid), json!("--control")]);
    assert_eq!(run["labels"]["hive5.session"], json!(sid));
    assert_eq!(run["labels"]["herdr.space"], json!(hive5_core::herdr::hc_space_id()));
    assert_eq!(run["env"]["HIVE5_CORE_SOCKET"], json!(d.socket));
    assert!(run["cwd"].as_str().unwrap().ends_with("/ws"), "{run}");

    // import: hc's reporting terminal is a local session; shells and our own export are not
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
    assert_eq!(sessions["available"], true, "{sessions}");
    let list = sessions["sessions"].as_array().unwrap();
    assert_eq!(list.len(), 1, "{sessions}");
    assert_eq!(list[0]["id"], "herdr:hc:t5t");
    assert_eq!(list[0]["herdrSession"], "hc");
    assert_eq!(list[0]["agent"], "claude-code");
    assert_eq!(list[0]["status"], "working");
    assert_eq!(list[0]["title"], "refaktor logowania");
    let text = c.call("herdr.read", json!({"sessionId": "herdr:hc:t5t"})).await.unwrap();
    assert_eq!(text["text"], "> claude\nGotowe.");
    let read = calls.lock().unwrap().iter().find(|(m, _)| m == "terminal.read").map(|(_, p)| p.clone()).unwrap();
    assert_eq!(read["terminal"], "t5t");

    // status names what was found
    let h = wait_for_status(&mut c, |h| h["exported"] == 1).await;
    assert_eq!(h["available"], true);
    assert_eq!(h["exportTarget"], "hc");
    assert_eq!(h["probes"][0]["flavor"], "core");
    assert_eq!(h["probes"][0]["version"], "0.1.22");
    assert!(h["probes"][0]["socket"].as_str().unwrap().ends_with("herdr-core/default/default.sock"));
    assert_eq!(h["imported"], 1);
    assert_eq!(h["lastError"], Value::Null, "{h}");
    // never the herdr TUI's methods on an hc socket
    assert!(!calls.lock().unwrap().iter().any(|(m, _)| m == "agent.list" || m == "layout.apply"));

    // once per session
    tokio::time::sleep(Duration::from_millis(2500)).await;
    assert_eq!(calls.lock().unwrap().iter().filter(|(m, _)| m == "terminal.run").count(), 1);
}

async fn wait_for_status(c: &mut hive5_core::client::Client, f: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..100 {
        let st = c.call("herdr.status", json!({})).await.unwrap();
        if f(&st["herdr"]) {
            return st["herdr"].clone();
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("status condition not met");
}

/// Without any herdr the status says where it looked.
#[tokio::test]
async fn status_names_the_searched_sockets() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    c.call("herdr.configure", json!({"import": true})).await.unwrap();
    let h = wait_for_status(&mut c, |h| h["lastError"].is_string()).await;
    let searched: Vec<String> = h["searched"].as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect();
    assert!(searched.iter().any(|s| s.ends_with("st/herdr-core/default/default.sock")), "{searched:?}");
    assert!(searched.iter().any(|s| s.ends_with("xdg/herdr/herdr.sock")), "{searched:?}");
    assert!(h["lastError"].as_str().unwrap().contains("Nie znaleziono herdr"), "{h}");
    assert_eq!(h["probes"], json!([]));
}

/// `hive5-core attach` inside an hc terminal (`HC_TERMINAL_ID`) reports with OSC 7501 on its output.
#[tokio::test]
async fn attach_reports_state_with_osc_7501_inside_herdr_core() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let sid = start_terminal(&mut c, &d, "Agent Ali").await;
    let out = d.dir.path().join("attach.out");
    let mut attach = tokio::process::Command::new(env!("CARGO_BIN_EXE_hive5-core"))
        .args(["--socket"])
        .arg(&d.socket)
        .args(["attach", &sid])
        .env("HC_TERMINAL_ID", "t20")
        .env_remove("HERDR_ENV")
        .stdin(std::process::Stdio::null())
        .stdout(std::fs::File::create(&out).unwrap())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    // base64("Agent Ali") = QWdlbnQgQWxp
    let text = wait_for(|| std::fs::read(&out).ok().map(|b| String::from_utf8_lossy(&b).into_owned()).filter(|t| t.contains("\x1b]7501;"))).await;
    assert!(text.contains(":app=hive5:title=QWdlbnQgQWxp\x07"), "{text:?}");
    assert!(text.contains("\x1b]2;Agent Ali\x07"), "{text:?}");
    c.call("session.kill", json!({"sessionId": sid, "signal": "KILL"})).await.unwrap();
    let status = tokio::time::timeout(T, attach.wait()).await.expect("attach exits").unwrap();
    assert!(status.success());
}

// ---- live view and typing (§17.8, PLQ-470) -------------------------------------------------------

/// hc frames: `[channel u32 LE][kind u8][len u32 LE][payload]` (herdr-core `wire.rs`)
fn hc_frame(channel: u32, kind: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = channel.to_le_bytes().to_vec();
    out.push(kind);
    out.extend((payload.len() as u32).to_le_bytes());
    out.extend_from_slice(payload);
    out
}

async fn read_hc_frame(r: &mut (impl tokio::io::AsyncRead + Unpin)) -> Option<(u32, u8, Vec<u8>)> {
    use tokio::io::AsyncReadExt;
    let mut h = [0u8; 9];
    r.read_exact(&mut h).await.ok()?;
    let len = u32::from_le_bytes([h[5], h[6], h[7], h[8]]) as usize;
    let mut p = vec![0; len];
    r.read_exact(&mut p).await.ok()?;
    Some((u32::from_le_bytes([h[0], h[1], h[2], h[3]]), h[4], p))
}

/// Fake herdr core with the framed `terminal.attach` of hc 0.1.22: one blocked agent (`t5t`); a
/// stream starts with a first paint and echoes what a non-observer types (`seen` records frames).
fn fake_hc_live(d: &TestDaemon) -> Calls {
    let dir = d.dir.path().join("st/herdr-core/default");
    std::fs::create_dir_all(&dir).unwrap();
    let listener = tokio::net::UnixListener::bind(dir.join("default.sock")).unwrap();
    let calls: Calls = Arc::default();
    let c2 = calls.clone();
    tokio::spawn(async move {
        loop {
            let Ok((s, _)) = listener.accept().await else { break };
            let calls = c2.clone();
            tokio::spawn(async move {
                let (r, mut w) = s.into_split();
                let mut r = BufReader::new(r);
                let mut line = String::new();
                while r.read_line(&mut line).await.unwrap_or(0) > 0 {
                    let req: Value = serde_json::from_str(&line).unwrap();
                    line.clear();
                    let method = req["method"].as_str().unwrap_or("").to_string();
                    calls.lock().unwrap().push((method.clone(), req["params"].clone()));
                    let framed = method == "hello" && req["params"]["framed"] == true;
                    let result = match method.as_str() {
                        "hello" => {
                            json!({"generation": 1, "version": "0.1.22", "core": {"id": "c0", "name": "mac"}, "framed": framed, "methods": [], "features": []})
                        }
                        // the pane's size before anyone controls it (100×30)
                        "terminal.get" => json!({"address": "t5t", "state": "live", "cols": 100, "rows": 30}),
                        "terminal.list" => json!({"machines": [], "terminals": [
                            {"address": "t5t", "state": "live", "cwd": "/repo", "status": {"app": "claude-code", "state": "blocked", "title": "Czy mogę usunąć plik?", "kind": "permission"}, "labels": {}}
                        ]}),
                        _ => json!({}),
                    };
                    let _ = w.write_all(format!("{}\n", json!({"jsonrpc": "2.0", "id": req["id"], "result": result})).as_bytes()).await;
                    if !framed {
                        continue;
                    }
                    // framed from here on: terminal.attach on channel 0, then the stream on 5
                    let Some((0, 0, payload)) = read_hc_frame(&mut r).await else { return };
                    let att: Value = serde_json::from_slice(&payload).unwrap();
                    calls.lock().unwrap().push(("terminal.attach".into(), att["params"].clone()));
                    let observe = att["params"]["observe"] == true;
                    // a controlling viewer's size becomes the terminal's (hc's active-viewer rule)
                    let (cols, rows) = if observe { (json!(100), json!(30)) } else { (att["params"]["cols"].clone(), att["params"]["rows"].clone()) };
                    let reply = json!({"jsonrpc": "2.0", "id": att["id"], "result": {"channel": 5, "terminal": {"address": "t5t", "cols": cols, "rows": rows}, "resize_notifications": true, "automatic_input": true}});
                    w.write_all(&hc_frame(0, 0, reply.to_string().as_bytes())).await.unwrap();
                    w.write_all(&hc_frame(5, 0, b"Czy moge usunac plik? (t/n) ")).await.unwrap();
                    while let Some((ch, kind, p)) = read_hc_frame(&mut r).await {
                        assert_eq!(ch, 5);
                        let shown = if kind == 3 && p.len() == 4 {
                            json!([u16::from_le_bytes([p[0], p[1]]), u16::from_le_bytes([p[2], p[3]])])
                        } else {
                            json!(String::from_utf8_lossy(&p))
                        };
                        calls.lock().unwrap().push((format!("frame {kind}"), shown));
                        match kind {
                            0 if !observe => w.write_all(&hc_frame(5, 0, &p)).await.unwrap(),
                            0 => panic!("an observer typed"),
                            2 => return,
                            _ => {}
                        }
                    }
                    return;
                }
            });
        }
    });
    calls
}

async fn next_of(c: &mut hive5_core::client::Client, method: &str) -> Value {
    tokio::time::timeout(T, async {
        loop {
            let n = c.next_notification().await.unwrap();
            if n["method"] == method {
                return n["params"].clone();
            }
        }
    })
    .await
    .expect(method)
}

fn decoded(n: &Value) -> String {
    use base64::Engine;
    String::from_utf8(base64::engine::general_purpose::STANDARD.decode(n["dataBase64"].as_str().unwrap()).unwrap()).unwrap()
}

/// The owner watches a blocked herdr core agent live, takes control and answers it; an observer
/// can never type; ids herdr did not report are refused; switching the import off ends the view.
#[tokio::test]
async fn live_view_and_typing_with_herdr_core() {
    let d = TestDaemon::start().await;
    let calls = fake_hc_live(&d);
    let mut c = d.client().await;
    let caps = c.call("server.hello", json!({"client": {"name": "t", "version": "1"}, "protocol": 1})).await.unwrap();
    assert!(caps["capabilities"].as_array().unwrap().contains(&json!("herdr-live")));

    // nothing is reachable before the import is on
    let off = c.call("herdr.attach", json!({"sessionId": "herdr:hc:t5t"})).await.err().unwrap();
    assert!(format!("{off}").contains("herdr_unavailable"), "{off}");
    c.call("herdr.configure", json!({"import": true})).await.unwrap();
    wait_for_status(&mut c, |h| h["imported"] == 1).await;

    // an id herdr did not report (an arbitrary pane) is refused
    let err = c.call("herdr.attach", json!({"sessionId": "herdr:hc:t1"})).await.err().unwrap();
    assert!(format!("{err}").contains("session_not_found"), "{err}");

    // observe: the first paint arrives, typing is refused
    let a = c.call("herdr.attach", json!({"sessionId": "herdr:hc:t5t", "mode": "observe", "cols": 80, "rows": 24})).await.unwrap();
    assert_eq!(a["flavor"], "core");
    assert_eq!(a["mode"], "observe");
    assert_eq!((a["cols"].clone(), a["rows"].clone()), (json!(100), json!(30)), "the terminal's own size");
    assert_eq!(a["resizable"], false);
    let aid = a["attachmentId"].as_str().unwrap().to_string();
    let out = next_of(&mut c, "terminal.output").await;
    assert_eq!(out["attachmentId"], json!(aid));
    assert_eq!(out["sessionId"], "herdr:hc:t5t");
    assert!(decoded(&out).contains("(t/n)"));
    let err = c.call("herdr.input", json!({"attachmentId": aid, "data": "t"})).await.err().unwrap();
    assert!(format!("{err}").contains("not_controller"), "{err}");
    let attach = calls.lock().unwrap().iter().find(|(m, _)| m == "terminal.attach").map(|(_, p)| p.clone()).unwrap();
    assert_eq!(attach["observe"], true);
    assert_eq!(attach["terminal"], "t5t");
    c.call("herdr.detach", json!({"attachmentId": aid})).await.unwrap();
    wait_for(|| calls.lock().unwrap().iter().any(|(m, _)| m == "frame 2").then_some(())).await;

    // control: the person types the answer (Enter included); the agent echoes it
    let a = c.call("herdr.attach", json!({"sessionId": "herdr:hc:t5t", "mode": "control", "cols": 120, "rows": 40})).await.unwrap();
    assert_eq!(a["resizable"], true);
    let aid = a["attachmentId"].as_str().unwrap().to_string();
    next_of(&mut c, "terminal.output").await;
    c.call("herdr.input", json!({"attachmentId": aid, "data": "t", "keys": ["Enter"]})).await.unwrap();
    let echo = next_of(&mut c, "terminal.output").await;
    assert_eq!(decoded(&echo), "t\r");
    c.call("herdr.resize", json!({"attachmentId": aid, "cols": 132, "rows": 43})).await.unwrap();
    let last = calls.lock().unwrap().iter().rfind(|(m, _)| m == "terminal.attach").map(|(_, p)| p.clone()).unwrap();
    assert_eq!((last["observe"].clone(), last["cols"].clone(), last["rows"].clone()), (json!(false), json!(120), json!(40)));
    // too much at once is refused before it reaches herdr
    let big = "x".repeat(hive5_core::herdr_live::MAX_INPUT_BYTES + 1);
    let err = c.call("herdr.input", json!({"attachmentId": aid, "data": big})).await.err().unwrap();
    assert!(format!("{err}").contains("invalid_params"), "{err}");

    // the owner switches the import off: the view ends
    c.call("herdr.configure", json!({"import": false})).await.unwrap();
    let det = next_of(&mut c, "session.detached").await;
    assert_eq!(det, json!({"attachmentId": aid, "sessionId": "herdr:hc:t5t", "reason": "removed"}));
    let typed: Vec<String> = calls.lock().unwrap().iter().filter(|(m, _)| m == "frame 0").map(|(_, p)| p.as_str().unwrap().to_string()).collect();
    assert_eq!(typed, ["t\r"], "only what the person typed reached herdr");
    assert!(calls.lock().unwrap().iter().any(|(m, p)| m == "frame 3" && *p == json!([132, 43])), "the resize reached herdr");
    // ending the view gave the pane its own size back (100×30) before closing (D38)
    wait_for(|| calls.lock().unwrap().iter().filter(|(m, _)| m == "frame 2").nth(1).map(|_| ())).await;
    let frames: Vec<(String, Value)> = calls.lock().unwrap().iter().filter(|(m, _)| m.starts_with("frame ")).cloned().collect();
    let close = frames.iter().rposition(|(m, _)| m == "frame 2").expect("closed");
    assert_eq!(frames[close - 1], ("frame 3".to_string(), json!([100, 30])), "{frames:?}");
}

fn frames_of(calls: &Calls, from: usize) -> Vec<(String, Value)> {
    calls.lock().unwrap()[from..].iter().filter(|(m, _)| m.starts_with("frame ")).cloned().collect()
}

/// D38: a phone keeps the pane's size (`keepSize`, never resized); a viewer whose connection goes
/// away without detaching still gives the size back.
#[tokio::test]
async fn control_keeps_or_restores_the_pane_size() {
    let d = TestDaemon::start().await;
    let calls = fake_hc_live(&d);
    let mut c = d.client().await;
    c.call("herdr.configure", json!({"import": true})).await.unwrap();
    wait_for_status(&mut c, |h| h["imported"] == 1).await;

    // keepSize: attach with the pane's own size, resizes are ignored, nothing to restore
    let a = c.call("herdr.attach", json!({"sessionId": "herdr:hc:t5t", "mode": "control", "cols": 40, "rows": 20, "keepSize": true})).await.unwrap();
    assert_eq!((a["cols"].clone(), a["rows"].clone(), a["resizable"].clone()), (json!(100), json!(30), json!(false)));
    let att = calls.lock().unwrap().iter().rfind(|(m, _)| m == "terminal.attach").map(|(_, p)| p.clone()).unwrap();
    assert_eq!((att["observe"].clone(), att["cols"].clone(), att["rows"].clone()), (json!(false), json!(100), json!(30)));
    let aid = a["attachmentId"].as_str().unwrap().to_string();
    next_of(&mut c, "terminal.output").await;
    let mark = calls.lock().unwrap().len();
    c.call("herdr.resize", json!({"attachmentId": aid, "cols": 40, "rows": 20})).await.unwrap();
    c.call("herdr.input", json!({"attachmentId": aid, "data": "t"})).await.unwrap();
    next_of(&mut c, "terminal.output").await;
    c.call("herdr.detach", json!({"attachmentId": aid})).await.unwrap();
    wait_for(|| frames_of(&calls, mark).iter().any(|(m, _)| m == "frame 2").then_some(())).await;
    assert!(!frames_of(&calls, mark).iter().any(|(m, _)| m == "frame 3"), "a kept size is never resized: {:?}", frames_of(&calls, mark));

    // a controlling viewer that vanishes (connection closed) still restores the size
    let mut c2 = d.client().await;
    let mark = calls.lock().unwrap().len();
    c2.call("herdr.attach", json!({"sessionId": "herdr:hc:t5t", "mode": "control", "cols": 120, "rows": 40})).await.unwrap();
    next_of(&mut c2, "terminal.output").await;
    drop(c2);
    wait_for(|| frames_of(&calls, mark).iter().any(|(m, _)| m == "frame 2").then_some(())).await;
    let frames = frames_of(&calls, mark);
    assert_eq!(frames[frames.len() - 2], ("frame 3".to_string(), json!([100, 30])), "{frames:?}");
}
