#![cfg(unix)] // daemon end-to-end tests use unix sockets and a POSIX fake CLI
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)] // test helpers outside #[test] fns
//! Wire protocol: handshake, framing errors, subscriptions, replay, OpenRPC, CLI.

mod common;

use common::*;
use hive5_core::error::ErrorReason;
use serde_json::{json, Value};
use std::process::Command;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

async fn raw(d: &TestDaemon) -> (BufReader<tokio::net::unix::OwnedReadHalf>, tokio::net::unix::OwnedWriteHalf) {
    let s = tokio::net::UnixStream::connect(&d.socket).await.unwrap();
    let (r, w) = s.into_split();
    (BufReader::new(r), w)
}

async fn line(r: &mut BufReader<tokio::net::unix::OwnedReadHalf>) -> Value {
    let mut s = String::new();
    tokio::time::timeout(T, r.read_line(&mut s)).await.unwrap().unwrap();
    serde_json::from_str(&s).unwrap_or(Value::Null)
}

#[tokio::test]
async fn handshake_and_framing() {
    let d = TestDaemon::start().await;
    let (mut r, mut w) = raw(&d).await;
    w.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"session.list\"}\n").await.unwrap();
    let m = line(&mut r).await;
    assert_eq!(m["error"]["code"], -32003);
    assert_eq!(m["error"]["data"]["reason"], "hello_required");
    w.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"server.hello\",\"params\":{\"client\":{\"name\":\"t\",\"version\":\"0\"},\"protocol\":9}}\n")
        .await
        .unwrap();
    let m = line(&mut r).await;
    assert_eq!(m["error"]["data"]["reason"], "protocol_mismatch");
    assert_eq!(m["error"]["data"]["supported"], json!([1]));
    w.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"server.hello\",\"params\":{\"client\":{\"name\":\"t\",\"version\":\"0\"},\"protocol\":1}}\r\n")
        .await
        .unwrap();
    let m = line(&mut r).await;
    assert_eq!(m["id"], 3);
    assert_eq!(m["result"]["protocol"], 1);
    assert!(m["result"]["features"].as_array().unwrap().iter().any(|f| f == "agent"));
    assert!(m["result"]["connectionId"].as_str().unwrap().starts_with("c_"));
    w.write_all(b"not json\n").await.unwrap();
    assert_eq!(line(&mut r).await["error"]["data"]["reason"], "parse_error");
    w.write_all(b"[{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"session.list\"}]\n").await.unwrap();
    assert_eq!(line(&mut r).await["error"]["data"]["reason"], "batch_unsupported");
    w.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":\"x\",\"method\":\"nope\"}\n").await.unwrap();
    let m = line(&mut r).await;
    assert_eq!((m["id"].clone(), m["error"]["code"].clone()), (json!("x"), json!(-32601)));
    w.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":5,\"method\":\"session.get\",\"params\":{\"sessionId\":\"s_x\"}}\n").await.unwrap();
    assert_eq!(line(&mut r).await["error"]["data"]["reason"], "session_not_found");
    // notifications from clients are ignored; the next request still works
    w.write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"session.list\"}\n{\"jsonrpc\":\"2.0\",\"id\":6,\"method\":\"session.list\"}\n").await.unwrap();
    assert_eq!(line(&mut r).await["id"], 6);
    // a line over 8 MiB → error and close
    let big = vec![b'x'; 9 * 1024 * 1024];
    let _ = w.write_all(&big).await;
    let _ = w.write_all(b"\n").await;
    let m = line(&mut r).await;
    assert_eq!(m["error"]["data"]["reason"], "line_too_long");
    assert!(m["id"].is_null());
    let mut rest = String::new();
    let n = tokio::time::timeout(T, r.read_line(&mut rest)).await.unwrap().unwrap_or(0);
    assert_eq!(n, 0, "connection closed");
}

#[tokio::test]
async fn subscriptions_replay_and_unsubscribe() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let sid = start_agent(&mut c, &d, json!({"prompt": "raz", "permissionMode": "full"})).await;
    let mut w = d.client().await;
    subscribe(&mut w, json!({"sessionIds": [sid], "types": ["agent.turn.finished"]})).await;
    wait_event(&mut w, T, |_| true).await;
    // replay from 0 with a type filter
    let mut c2 = d.client().await;
    let r = c2.call("events.subscribe", json!({"fromSeq": 0, "sessionIds": [sid], "types": ["session.created", "agent.turn.finished"]})).await.unwrap();
    assert_eq!(r["replayed"], 2);
    let a = wait_event(&mut c2, T, |_| true).await;
    let b = wait_event(&mut c2, T, |_| true).await;
    assert_eq!((a["type"].as_str(), b["type"].as_str()), (Some("session.created"), Some("agent.turn.finished")));
    assert!(b["seq"].as_u64().unwrap() <= r["headSeq"].as_u64().unwrap());
    let sub = r["subscriptionId"].as_str().unwrap().to_string();
    // another connection cannot drop it
    let e = rpc_err(c.call("events.unsubscribe", json!({"subscriptionId": sub})).await);
    assert_eq!(e.reason, ErrorReason::SubscriptionNotFound);
    c2.call("events.unsubscribe", json!({"subscriptionId": sub})).await.unwrap();
    // future seq → nothing replayed
    let r = c2.call("events.subscribe", json!({"fromSeq": 1_000_000})).await.unwrap();
    assert_eq!(r["replayed"], 0);
}

#[tokio::test]
async fn status_discover_and_cli() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let st = c.call("server.status", json!({})).await.unwrap();
    assert_eq!(st["protocol"], 1);
    assert_eq!(st["socket"], json!(d.socket));
    assert!(st["runner"].is_null());
    let doc = c.call("rpc.discover", json!({})).await.unwrap();
    assert_eq!(doc["openrpc"], "1.3.2");
    let committed: Value = serde_json::from_str(include_str!("../schema/hive5-core.openrpc.json")).unwrap();
    assert_eq!(doc, committed);
    let r = c.call("runner.status", json!({})).await.unwrap();
    assert_eq!(r["runner"]["state"], "disabled");

    let cli = |args: &[&str]| Command::new(BIN).args(["--socket"]).arg(&d.socket).args(args).output().unwrap();
    let out = cli(&["status"]);
    assert!(out.status.success());
    let v: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(v["version"], env!("CARGO_PKG_VERSION"));
    let out = cli(&["run", "--permission-mode", "full", "--cwd", d.workspace.to_str().unwrap(), "Cześć", "z", "CLI"]);
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    assert!(String::from_utf8_lossy(&out.stdout).contains("Echo: Cześć z CLI"));
    let out = cli(&["ls", "--json"]);
    let v: Value = serde_json::from_slice(&out.stdout).unwrap();
    let id = v["sessions"][0]["id"].as_str().unwrap().to_string();
    let out = cli(&["read", &id]);
    assert!(String::from_utf8_lossy(&out.stdout).contains("## Claude"));
    let out = cli(&["kill", &id, "--remove"]);
    assert!(out.status.success());

    // the connect bridge
    let mut child = Command::new(BIN)
        .arg("--socket")
        .arg(&d.socket)
        .arg("connect")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    {
        use std::io::Write;
        let stdin = child.stdin.as_mut().unwrap();
        stdin
            .write_all(
                b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"server.hello\",\"params\":{\"client\":{\"name\":\"b\",\"version\":\"0\"},\"protocol\":1}}\n",
            )
            .unwrap();
    }
    drop(child.stdin.take());
    let out = child.wait_with_output().unwrap();
    let v: Value = serde_json::from_slice(out.stdout.split(|b| *b == b'\n').next().unwrap()).unwrap();
    assert_eq!(v["result"]["protocol"], 1);

    // unreachable daemon → exit code 3
    let out = Command::new(BIN).args(["--socket", "/tmp/definitely-missing-hive5-core.sock", "status"]).output().unwrap();
    assert_eq!(out.status.code(), Some(3));
    let out = Command::new(BIN).arg("--version").output().unwrap();
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), format!("hive5-core {} (protocol 1)", env!("CARGO_PKG_VERSION")));
}

#[tokio::test]
async fn single_instance_and_background_start() {
    let d = TestDaemon::start().await;
    // a second daemon on the same state dir exits 0 and prints the running socket
    let out = Command::new(BIN).args(["daemon", "--foreground", "--state-dir"]).arg(&d.state).arg("--socket").arg(&d.socket).output().unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), d.socket.to_string_lossy());

    // server start daemonizes, server stop stops
    let dir = tempfile::Builder::new().prefix("hc").tempdir_in("/tmp").unwrap();
    let state = dir.path().join("st");
    let sock = dir.path().join("b.sock");
    let out = Command::new(BIN).args(["server", "start", "--state-dir"]).arg(&state).arg("--socket").arg(&sock).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let mut c = hive5_core::client::Client::connect(&sock, "t").await.unwrap();
    let st = c.call("server.status", json!({})).await.unwrap();
    let pid = st["pid"].as_u64().unwrap();
    let out = Command::new(BIN).args(["server", "stop", "--socket"]).arg(&sock).output().unwrap();
    assert!(out.status.success());
    for _ in 0..100 {
        if !std::path::Path::new(&format!("/proc/{pid}")).exists() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(!std::path::Path::new(&format!("/proc/{pid}")).exists(), "daemon exited");
    assert!(state.join("logs/daemon.log").exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&state).unwrap().permissions().mode() & 0o777, 0o700);
    }
}

#[tokio::test]
async fn socket_permissions() {
    use std::os::unix::fs::PermissionsExt;
    let d = TestDaemon::start().await;
    assert_eq!(std::fs::metadata(&d.socket).unwrap().permissions().mode() & 0o777, 0o600);
    assert_eq!(std::fs::metadata(d.socket.parent().unwrap()).unwrap().permissions().mode() & 0o777, 0o700);
    let mut c = d.client().await;
    let sid = start_agent(&mut c, &d, json!({"permissionMode": "ask_first"})).await;
    let sdir = d.state.join("sessions").join(&sid);
    assert_eq!(std::fs::metadata(sdir.join("mcp.json")).unwrap().permissions().mode() & 0o777, 0o600);
    assert_eq!(std::fs::metadata(sdir.join("session.json")).unwrap().permissions().mode() & 0o777, 0o600);
    assert_eq!(std::fs::metadata(sdir.join("permission.sock")).unwrap().permissions().mode() & 0o777, 0o600);
    // the permission socket can only ask: other methods are rejected
    let s = tokio::net::UnixStream::connect(sdir.join("permission.sock")).await.unwrap();
    let (r, mut w) = s.into_split();
    let mut r = BufReader::new(r);
    w.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"session.approve\",\"params\":{}}\n").await.unwrap();
    let m = line(&mut r).await;
    assert_eq!(m["error"]["code"], -32601);
    // no turn running → deny
    w.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"permission.request\",\"params\":{\"toolName\":\"Bash\",\"input\":{}}}\n").await.unwrap();
    let m = line(&mut r).await;
    assert_eq!(m["result"]["behavior"], "deny");
    w.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"permission.request\",\"params\":{\"toolName\":\"Read\",\"input\":{\"file_path\":\"a\"}}}\n")
        .await
        .unwrap();
    let m = line(&mut r).await;
    assert_eq!(m["result"]["behavior"], "allow");
    assert_eq!(m["result"]["updatedInput"]["file_path"], "a");
}

async fn checked_call(c: &mut hive5_core::client::Client, method: &str, params: Value) -> Value {
    let r = c.call(method, params).await.unwrap_or_else(|e| panic!("{method}: {e}"));
    hive5_core::protocol::conform_result(method, &r).unwrap();
    r
}

/// PLQ-424: what a real daemon sends matches the typed frames behind `schema/hive5-core.schema.json`
/// (deserializes and serializes back unchanged — no missing, extra or renamed fields).
#[tokio::test]
async fn real_frames_conform_to_the_schema_types() {
    use hive5_core::protocol::{conform_frame, conform_result};
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    conform_result("server.hello", &c.hello).unwrap();
    assert_eq!(c.hello["contractRevision"], hive5_core::protocol::CONTRACT_REVISION);
    assert!(c.hello["capabilities"].as_array().unwrap().iter().any(|x| x == "json-schema"));
    let mut w = d.client().await;
    checked_call(&mut w, "events.subscribe", json!({"fromSeq": 0})).await;
    checked_call(&mut c, "server.status", json!({})).await;
    let started = checked_call(
        &mut c,
        "session.start",
        json!({"kind": "agent", "cwd": d.workspace, "agent": {"prompt": "tool:Bash:npm test", "permissionMode": "ask_first"}}),
    )
    .await;
    let sid = started["session"]["id"].as_str().unwrap().to_string();
    // agent turn with an approval: every notification frame on the watcher conforms
    let mut seen = std::collections::BTreeSet::new();
    let mut approved = false;
    let fut = async {
        loop {
            let n = w.next_notification().await.unwrap();
            conform_frame(&n).unwrap_or_else(|e| panic!("{e}"));
            let ev = &n["params"]["event"];
            seen.insert(ev["type"].as_str().unwrap_or("").to_string());
            if ev["type"] == "approval.requested" && !approved {
                approved = true;
                let rid = ev["data"]["approval"]["requestId"].clone();
                checked_call(&mut c, "session.approve", json!({"sessionId": sid, "requestId": rid, "decision": "allow", "decidedBy": "u1"})).await;
            }
            if is(ev, "agent.turn.finished", &sid) {
                return;
            }
        }
    };
    tokio::time::timeout(T, fut).await.expect("turn finished");
    for kind in ["session.created", "session.status", "agent.turn.started", "agent.event", "approval.requested", "approval.resolved", "agent.turn.finished"] {
        assert!(seen.contains(kind), "no {kind} in {seen:?}");
    }
    checked_call(&mut c, "session.list", json!({})).await;
    checked_call(&mut c, "session.get", json!({"sessionId": sid})).await;
    checked_call(&mut c, "session.ack", json!({"sessionId": sid})).await;
    checked_call(&mut c, "session.update", json!({"sessionId": sid, "name": "Przegląd", "labels": {"a": "b"}})).await;
    let page = checked_call(&mut c, "session.read", json!({"sessionId": sid, "fromSeq": 0})).await;
    for e in page["events"].as_array().unwrap() {
        conform_frame(&json!({"jsonrpc": "2.0", "method": "event", "params": {"subscriptionId": "x", "event": e}})).unwrap();
    }
    checked_call(&mut c, "session.read", json!({"sessionId": sid, "format": "transcript"})).await;
    checked_call(&mut c, "runner.status", json!({})).await;
    checked_call(&mut c, "herdr.status", json!({})).await;
    checked_call(&mut c, "herdr.sessions", json!({})).await;

    // terminal: attach, output, screen, resize, detach
    let term =
        checked_call(&mut c, "session.start", json!({"kind": "terminal", "cwd": d.workspace, "terminal": {"command": ["/bin/sh"], "cols": 80, "rows": 10}}))
            .await;
    let tid = term["session"]["id"].as_str().unwrap().to_string();
    let att = checked_call(&mut c, "session.attach", json!({"sessionId": tid, "mode": "control"})).await["attachmentId"].as_str().unwrap().to_string();
    checked_call(&mut c, "terminal.input", json!({"sessionId": tid, "data": "echo hive-$((40+2))", "keys": ["Enter"]})).await;
    let fut = async {
        loop {
            let n = c.next_notification().await.unwrap();
            conform_frame(&n).unwrap_or_else(|e| panic!("{e}"));
            if n["method"] == "terminal.output" {
                return;
            }
        }
    };
    tokio::time::timeout(T, fut).await.expect("terminal output");
    checked_call(&mut c, "terminal.resize", json!({"sessionId": tid, "cols": 100, "rows": 20})).await;
    checked_call(&mut c, "session.read", json!({"sessionId": tid, "format": "screen"})).await;
    checked_call(&mut c, "session.detach", json!({"attachmentId": att})).await;
    checked_call(&mut c, "session.kill", json!({"sessionId": tid, "signal": "KILL", "remove": true})).await;

    // error frames, including one without an id; a client with another contract revision still connects
    let (mut r, mut wr) = raw(&d).await;
    wr.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"session.list\"}\n").await.unwrap();
    conform_frame(&line(&mut r).await).unwrap();
    wr.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"server.hello\",\"params\":{\"client\":{\"name\":\"t\",\"version\":\"0\"},\"protocol\":1,\"contractRevision\":99}}\n")
        .await
        .unwrap();
    let hello = line(&mut r).await;
    conform_frame(&hello).unwrap();
    conform_result("server.hello", &hello["result"]).unwrap();
    wr.write_all(b"not json\n").await.unwrap();
    let parse = line(&mut r).await;
    assert!(parse["id"].is_null());
    conform_frame(&parse).unwrap();
}
