#![cfg(unix)]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::*;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

type Ws = tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>;

struct Server {
    listener: TcpListener,
    port: u16,
}

impl Server {
    async fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        Self { listener, port }
    }

    fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    async fn accept(&self) -> (Ws, String) {
        let (tcp, _) = tokio::time::timeout(Duration::from_secs(20), self.listener.accept()).await.expect("runner connects").unwrap();
        let auth = Arc::new(Mutex::new(String::new()));
        let a2 = auth.clone();
        let ws = tokio_tungstenite::accept_hdr_async(tcp, move |req: &Request, resp: Response| {
            assert_eq!(req.uri().path(), "/ws/runner");
            *a2.lock().unwrap() = req.headers().get("authorization").map(|h| h.to_str().unwrap().to_string()).unwrap_or_default();
            Ok(resp)
        })
        .await
        .unwrap();
        let auth = auth.lock().unwrap().clone();
        (ws, auth)
    }
}

async fn send(ws: &mut Ws, v: Value) {
    ws.send(Message::Text(v.to_string().into())).await.unwrap();
}

async fn recv(ws: &mut Ws) -> Value {
    loop {
        let m = tokio::time::timeout(T, ws.next()).await.expect("message from runner").expect("open").unwrap();
        if let Message::Text(t) = m {
            let v: Value = serde_json::from_str(&t).unwrap();
            if v["t"] == "ping" {
                continue;
            }
            return v;
        }
    }
}

async fn recv_until(ws: &mut Ws, mut pred: impl FnMut(&Value) -> bool) -> Vec<Value> {
    let mut out = vec![];
    loop {
        let v = recv(ws).await;
        let done = pred(&v);
        out.push(v);
        if done {
            return out;
        }
    }
}

fn job(run_id: &str, prompt: &str, project: Option<&str>, mode: &str, port: u16) -> Value {
    json!({
        "runId": run_id, "agentId": "a1", "orgId": "o1", "actingUserId": "u1", "prompt": prompt, "systemPrompt": "You are a test",
        "provider": "claude", "model": null, "permissionMode": mode, "projectId": project, "taskId": null, "resumeSessionId": null,
        "project": project.map(|p| json!({"id": p, "name": "Repository", "slug": "repo", "githubRepo": null, "defaultBranch": "main"})),
        "workspace": if project.is_some() { "task_worktree" } else { "none" },
        "mcp": {"url": format!("http://127.0.0.1:{port}/mcp/run"), "token": "hive_run_abc", "expiresAt": "2030-01-01T00:00:00.000Z"},
        "idempotencyKey": format!("key-{run_id}"),
    })
}

fn uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}

async fn configure(d: &TestDaemon, server: &Server, extra: Value) -> hive5_core::client::Client {
    let repo = d.path("repo");
    std::fs::create_dir_all(repo.join(".git")).unwrap();
    let mut c = d.client().await;
    let mut p = json!({"server": server.url(), "deviceToken": "hive_dev_test", "projects": {"p1": repo}});
    for (k, v) in extra.as_object().unwrap() {
        p[k] = v.clone();
    }
    let r = c.call("runner.configure", p).await.unwrap();
    assert_eq!(r["runner"]["state"], "connecting");
    c
}

async fn handshake(server: &Server, protocol: u32) -> (Ws, Value) {
    let (mut ws, auth) = server.accept().await;
    assert_eq!(auth, "Bearer hive_dev_test");
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": protocol, "features": ["seq", "resume", "approvals"]})).await;
    let hello = recv(&mut ws).await;
    assert_eq!(hello["t"], "hello");
    (ws, hello)
}

#[tokio::test]
async fn job_guards_install_hooks_on_the_device() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = handshake(&server, 2).await;
    let run = uuid();
    let mut j = job(&run, "todo:never", None, "full", server.port);
    j["guards"] = json!({"todoContinuation": {"enabled": true, "maxPerPrompt": 2}, "replyGuard": false, "reinject": {"enabled": false, "context": ""}});
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done").await;
    let done = msgs.last().unwrap();
    assert_eq!(done["status"], "succeeded");
    assert_eq!(done["result"], "Done (objections: 2)");
}

#[tokio::test]
async fn the_daemon_keeps_the_device_token_with_its_server() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let mut c = configure(&d, &server, json!({})).await;
    let elsewhere = c.call("runner.configure", json!({"server": "https://other.example.com", "deviceToken": "hive_dev_test"})).await;
    assert!(elsewhere.is_err());
    let plaintext = c.call("runner.configure", json!({"server": "http://hive.example.com", "deviceToken": "hive_dev_new"})).await;
    assert!(plaintext.is_err());
    let saved: Value = serde_json::from_slice(&std::fs::read(d.state.join("runner.json")).unwrap()).unwrap();
    assert_eq!(saved["server"], server.url());
    assert_eq!(std::fs::read_to_string(d.state.join("runner.token")).unwrap().trim(), "hive_dev_test");
}

#[tokio::test]
async fn v2_run_with_approval_and_ack() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let mut c = configure(&d, &server, json!({})).await;
    let (mut ws, hello) = handshake(&server, 2).await;
    assert_eq!(hello["protocol"], 2);
    assert_eq!(hello["activeRuns"], json!([]));
    assert_eq!(hello["maxConcurrentRuns"], 2);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let st = c.call("runner.status", json!({})).await.unwrap();
    assert_eq!(st["runner"]["state"], "online");
    assert_eq!(st["runner"]["deviceId"], "dev-1");

    let run = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&run, "tool:Bash:cargo test", Some("p1"), "ask_first", server.port)})).await;
    let acc = recv(&mut ws).await;
    assert_eq!(acc, json!({"t": "run.accepted", "runId": run, "sandbox": "none"}));
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.approval.request").await;
    let req = msgs.last().unwrap().clone();
    assert_eq!(req["title"], "Run command: cargo test");
    assert_eq!(req["tool"], "Bash");
    assert!(req["detail"].as_str().unwrap().contains("cargo test"));
    let st = c.call("runner.status", json!({})).await.unwrap();
    assert_eq!(st["runner"]["activeRuns"], 1);
    let l = c.call("session.list", json!({"labels": {"hive.runId": run}})).await.unwrap();
    let s = &l["sessions"][0];
    assert_eq!(s["cwd"], json!(std::fs::canonicalize(d.path("repo")).unwrap()));
    assert_eq!(s["labels"]["hive.source"], "runner");
    assert_eq!(s["labels"]["hive.userId"], "u1");
    let sid = s["id"].as_str().unwrap().to_string();
    let mcp: Value = serde_json::from_slice(&std::fs::read(d.state.join("srun").join(&sid).join("mcp.json")).unwrap()).unwrap();
    assert_eq!(mcp["mcpServers"]["hive"]["headers"]["Authorization"], "Bearer hive_run_abc");
    assert_eq!(mcp["mcpServers"]["hive5_core"]["args"][0], "mcp-permission");

    send(&mut ws, json!({"t": "run.approval.decision", "runId": run, "requestId": req["requestId"], "decision": "allow"})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done").await;
    let done = msgs.last().unwrap().clone();
    assert_eq!(done["status"], "succeeded");
    assert_eq!(done["result"], "allowed");
    assert!(done["providerSessionId"].is_string());
    assert_eq!(done["usage"]["inputTokens"], 10.0);
    let mut all: Vec<Value> = vec![req.clone()];
    all.extend(msgs.iter().cloned());
    let seqs: Vec<u64> = all.iter().filter_map(|m| m["seq"].as_u64()).collect();
    assert!(seqs.windows(2).all(|w| w[1] == w[0] + 1), "{seqs:?}");
    assert!(msgs.iter().any(|m| m["t"] == "run.event" && m["event"]["type"] == "tool_result"));
    assert!(msgs.iter().any(|m| m["t"] == "run.event" && m["event"]["type"] == "text_delta"));
    let outbox = d.state.join("runner/outbox").join(format!("{run}.0.ndjson"));
    assert!(outbox.exists());
    send(&mut ws, json!({"t": "run.ack", "runId": run, "seq": done["seq"]})).await;
    for _ in 0..50 {
        if !outbox.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(!outbox.exists(), "acked outbox is removed");
    let st = c.call("runner.status", json!({})).await.unwrap();
    assert_eq!(st["runner"]["activeRuns"], 0);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let g = c.call("session.get", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(g["session"]["lifecycle"], "exited");

    send(&mut ws, json!({"t": "run.start", "job": job(&run, "x", Some("p1"), "full", server.port)})).await;
    let m = recv(&mut ws).await;
    assert!(m["t"] == "run.accepted" || m["t"] == "run.rejected", "{m}");

    c.call("runner.disable", json!({})).await.unwrap();
    let st = c.call("runner.status", json!({})).await.unwrap();
    assert_eq!(st["runner"]["state"], "disabled");
}

async fn session_cwd(c: &mut hive5_core::client::Client, run: &str) -> Value {
    c.call("session.list", json!({"labels": {"hive.runId": run}, "includeExited": true})).await.unwrap()["sessions"][0]["cwd"].clone()
}

#[tokio::test]
async fn repository_paths_with_project_fallback() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let payments = d.path("payments");
    std::fs::create_dir_all(payments.join(".git")).unwrap();
    let mut c = configure(&d, &server, json!({"repos": {"r2": payments}})).await;
    let st = c.call("runner.status", json!({})).await.unwrap();
    assert_eq!(st["runner"]["repos"]["r2"], json!(std::fs::canonicalize(&payments).unwrap()));
    let (mut ws, hello) = handshake(&server, 2).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("repo_paths")));
    let with_repo = |run: &str, id: &str, primary: bool| {
        let mut j = job(run, "x", Some("p1"), "full", server.port);
        j["repo"] =
            json!({"id": id, "projectId": "p1", "slug": id, "name": format!("Repo {id}"), "githubRepo": null, "defaultBranch": null, "primary": primary});
        j
    };

    let r = uuid();
    send(&mut ws, json!({"t": "run.start", "job": with_repo(&r, "r2", false)})).await;
    recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == r.as_str()).await;
    assert_eq!(session_cwd(&mut c, &r).await, json!(std::fs::canonicalize(&payments).unwrap()));

    let r = uuid();
    send(&mut ws, json!({"t": "run.start", "job": with_repo(&r, "r1", true)})).await;
    recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == r.as_str()).await;
    assert_eq!(session_cwd(&mut c, &r).await, json!(std::fs::canonicalize(d.path("repo")).unwrap()));

    let r = uuid();
    send(&mut ws, json!({"t": "run.start", "job": with_repo(&r, "r3", false)})).await;
    let m = recv_until(&mut ws, |m| m["t"] == "run.rejected").await;
    let m = m.last().unwrap();
    assert_eq!(m["code"], "no_project_mapping");
    assert!(m["message"].as_str().unwrap().contains("No local path for repository Repo r3"), "{m}");

    let r = c.call("runner.configure", json!({"server": server.url(), "deviceToken": "hive_dev_test", "repos": {"r2": null}, "enable": false})).await.unwrap();
    assert_eq!(r["runner"]["repos"], json!({}));
    assert!(r["runner"]["projects"]["p1"].is_string(), "the project mapping stays");
}

#[tokio::test]
async fn status_reports_the_concurrent_run_limit() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let mut c = d.client().await;
    let r = c.call("runner.status", json!({})).await.unwrap();
    assert_eq!(r["runner"]["maxConcurrentRuns"], 2);
    let mut c = configure(&d, &server, json!({"maxConcurrentRuns": 1})).await;
    let r = c.call("runner.status", json!({})).await.unwrap();
    assert_eq!(r["runner"]["maxConcurrentRuns"], 1);
    let r = c.call("runner.configure", json!({"server": server.url(), "deviceToken": "hive_dev_test", "maxConcurrentRuns": 500})).await.unwrap();
    assert_eq!(r["runner"]["maxConcurrentRuns"], 64);
    let r = c.call("runner.configure", json!({"server": server.url(), "deviceToken": "hive_dev_test", "enable": false})).await.unwrap();
    assert_eq!(r["runner"]["maxConcurrentRuns"], 64);
}

#[tokio::test]
async fn the_owner_changes_the_run_limit_from_hive5_without_a_restart() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let mut c = configure(&d, &server, json!({"maxConcurrentRuns": 1})).await;
    let (mut ws, hello) = handshake(&server, 2).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("max_runs_config")), "{hello}");
    assert_eq!(hello["maxConcurrentRuns"], 1);

    let first = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&first, "slow:30", None, "full", server.port)})).await;
    recv_until(&mut ws, |m| m["t"] == "run.accepted" && m["runId"] == first.as_str()).await;
    send(&mut ws, json!({"t": "run.start", "job": job(&uuid(), "x", None, "full", server.port)})).await;
    assert_eq!(recv_until(&mut ws, |m| m["t"] == "run.rejected").await.last().unwrap()["code"], "busy");

    send(&mut ws, json!({"t": "config.max_runs", "requestId": "m1", "maxConcurrentRuns": 3})).await;
    let set = recv_until(&mut ws, |m| m["t"] == "config.max_runs.result").await.pop().unwrap();
    assert_eq!(set, json!({"t": "config.max_runs.result", "requestId": "m1", "maxConcurrentRuns": 3}));
    let stored: Value = serde_json::from_str(&std::fs::read_to_string(d.state.join("runner.json")).unwrap()).unwrap();
    assert_eq!(stored["maxConcurrentRuns"], 3);
    assert_eq!(stored["server"], server.url());
    let r = c.call("runner.status", json!({})).await.unwrap();
    assert_eq!(r["runner"]["maxConcurrentRuns"], 3);
    assert_eq!(r["runner"]["state"], "online");

    let second = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&second, "slow:30", None, "full", server.port)})).await;
    let started = recv_until(&mut ws, |m| (m["t"] == "run.accepted" || m["t"] == "run.rejected") && m["runId"] == second.as_str()).await;
    assert_eq!(started.last().unwrap()["t"], "run.accepted");

    send(&mut ws, json!({"t": "config.max_runs", "requestId": "m2", "maxConcurrentRuns": 500})).await;
    assert_eq!(recv_until(&mut ws, |m| m["t"] == "config.max_runs.result").await.pop().unwrap()["maxConcurrentRuns"], 64);
    send(&mut ws, json!({"t": "config.max_runs", "requestId": "m3", "maxConcurrentRuns": 0})).await;
    assert_eq!(recv_until(&mut ws, |m| m["t"] == "config.max_runs.result").await.pop().unwrap()["maxConcurrentRuns"], 1);
    send(&mut ws, json!({"t": "config.max_runs", "requestId": "m4", "maxConcurrentRuns": "many"})).await;
    let bad = recv_until(&mut ws, |m| m["t"] == "config.max_runs.result").await.pop().unwrap();
    assert_eq!(bad["requestId"], "m4");
    assert!(bad["error"].as_str().is_some(), "{bad}");
    assert_eq!(c.call("runner.status", json!({})).await.unwrap()["runner"]["maxConcurrentRuns"], 1);

    for run in [&first, &second] {
        send(&mut ws, json!({"t": "run.interrupt", "runId": run, "reason": "test"})).await;
        recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == run.as_str()).await;
    }
}

#[tokio::test]
async fn the_device_config_limits_what_the_server_may_ask_for() {
    let d = TestDaemon::start_with(json!({"isolation": {"sandbox": "none", "required": true, "maxPermissionMode": "ask_first"}})).await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = handshake(&server, 2).await;
    send(&mut ws, json!({"t": "run.start", "job": job(&uuid(), "x", None, "full", server.port)})).await;
    let m = recv(&mut ws).await;
    assert_eq!((m["t"].as_str(), m["code"].as_str()), (Some("run.rejected"), Some("unsupported")));
    assert!(m["message"].as_str().unwrap().contains("maxPermissionMode"));
    let mut unsandboxed = job(&uuid(), "x", None, "ask_first", server.port);
    unsandboxed["sandbox"] = json!({"enabled": false, "readPaths": [], "writePaths": []});
    send(&mut ws, json!({"t": "run.start", "job": unsandboxed})).await;
    assert!(recv(&mut ws).await["message"].as_str().unwrap().contains("isolation.required"));
    send(&mut ws, json!({"t": "run.start", "job": job(&uuid(), "x", None, "ask_first", server.port)})).await;
    assert_eq!(recv(&mut ws).await["t"], "run.accepted");
}

#[tokio::test]
async fn rejections_steer_and_interrupt() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({"maxConcurrentRuns": 1})).await;
    let (mut ws, hello) = handshake(&server, 2).await;
    assert_eq!(hello["maxConcurrentRuns"], 1);

    let r = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&r, "x", Some("unmapped"), "full", server.port)})).await;
    let m = recv(&mut ws).await;
    assert_eq!(m["t"], "run.rejected");
    assert_eq!(m["code"], "no_project_mapping");
    assert!(m["message"].as_str().unwrap().contains("No local path for project Repository"));

    let mut j = job(&uuid(), "x", Some("p1"), "full", server.port);
    j["provider"] = json!("gemini");
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    assert_eq!(recv(&mut ws).await["code"], "unsupported");

    let slow = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&slow, "slow:2", None, "full", server.port)})).await;
    assert_eq!(recv(&mut ws).await["t"], "run.accepted");
    recv_until(&mut ws, |m| m["t"] == "run.event").await;
    send(&mut ws, json!({"t": "run.start", "job": job(&uuid(), "x", None, "full", server.port)})).await;
    let m = recv_until(&mut ws, |m| m["t"] == "run.rejected").await;
    assert_eq!(m.last().unwrap()["code"], "busy");
    send(&mut ws, json!({"t": "run.start", "job": job(&slow, "slow:2", None, "full", server.port)})).await;
    recv_until(&mut ws, |m| m["t"] == "run.accepted").await;
    send(&mut ws, json!({"t": "run.steer", "runId": slow, "text": "hurry up"})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done").await;
    assert_eq!(msgs.last().unwrap()["result"], "Finished (steered: hurry up)");
    assert!(d.state.join("scratch/a1").is_dir());

    let int = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&int, "slow:30", None, "full", server.port)})).await;
    recv_until(&mut ws, |m| m["t"] == "run.event" && m["runId"] == int.as_str()).await;
    send(&mut ws, json!({"t": "run.interrupt", "runId": int, "reason": "user"})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == int.as_str()).await;
    assert_eq!(msgs.last().unwrap()["status"], "cancelled");
}

#[tokio::test]
async fn reconnect_resumes_from_outbox() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let mut c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = handshake(&server, 2).await;
    let run = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&run, "slow:1.5", None, "full", server.port)})).await;
    assert_eq!(recv(&mut ws).await["t"], "run.accepted");
    let first = recv_until(&mut ws, |m| m["t"] == "run.event").await;
    let first_seq = first.last().unwrap()["seq"].as_u64().unwrap();
    drop(ws);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let st = c.call("runner.status", json!({})).await.unwrap();
    assert_ne!(st["runner"]["state"], "online");
    let (mut ws, hello) = handshake(&server, 2).await;
    let active = hello["activeRuns"].as_array().unwrap();
    assert_eq!(active.len(), 1);
    assert_eq!(active[0]["runId"], run.as_str());
    assert!(active[0]["lastSeq"].as_u64().unwrap() >= first_seq);
    send(&mut ws, json!({"t": "run.resume", "runId": run, "action": "resume", "lastSeq": first_seq})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done").await;
    let seqs: Vec<u64> = msgs.iter().filter_map(|m| m["seq"].as_u64()).collect();
    assert_eq!(seqs[0], first_seq + 1, "resent from the outbox after lastSeq: {seqs:?}");
    assert!(seqs.windows(2).all(|w| w[1] == w[0] + 1), "{seqs:?}");
    assert_eq!(msgs.last().unwrap()["status"], "succeeded");

    let run2 = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&run2, "slow:30", None, "full", server.port)})).await;
    recv_until(&mut ws, |m| m["t"] == "run.event" && m["runId"] == run2.as_str()).await;
    send(&mut ws, json!({"t": "run.resume", "runId": run2, "action": "abandon", "lastSeq": 0})).await;
    let mut ok = false;
    for _ in 0..100 {
        let l = c.call("session.list", json!({"labels": {"hive.runId": run2}, "includeExited": true})).await.unwrap();
        if l["sessions"][0]["lifecycle"] == "exited" {
            ok = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(ok, "abandoned run's session is killed");

    ws.close(Some(CloseFrame { code: CloseCode::from(4403), reason: "revoked".into() })).await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    let st = c.call("runner.status", json!({})).await.unwrap();
    assert_eq!(st["runner"]["state"], "revoked");
    assert!(tokio::time::timeout(Duration::from_millis(2500), server.listener.accept()).await.is_err(), "no reconnect after revoke");
}

#[tokio::test]
async fn a_run_abandoned_while_it_starts_does_not_keep_its_session() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let mut c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = handshake(&server, 2).await;
    let run = uuid();
    let start = json!({"t": "run.start", "job": job(&run, "slow:30", None, "full", server.port)});
    let abandon = json!({"t": "run.resume", "runId": run, "action": "abandon", "lastSeq": 0});
    ws.feed(Message::Text(start.to_string().into())).await.unwrap();
    ws.feed(Message::Text(abandon.to_string().into())).await.unwrap();
    ws.feed(Message::Text(start.to_string().into())).await.unwrap();
    ws.flush().await.unwrap();
    let rejected = recv_until(&mut ws, |m| m["t"] == "run.rejected").await;
    assert_eq!(rejected.last().unwrap()["code"], "duplicate", "a second start of a run abandoned while starting is refused");
    assert!(!rejected.iter().any(|m| m["t"] == "run.accepted"), "{rejected:?}");
    let mut exited = false;
    for _ in 0..100 {
        let l = c.call("session.list", json!({"labels": {"hive.runId": run}, "includeExited": true})).await.unwrap();
        let sessions = l["sessions"].as_array().unwrap();
        if !sessions.is_empty() && sessions.iter().all(|s| s["lifecycle"] == "exited") {
            exited = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(exited, "the session of a run abandoned while starting is stopped");
    send(&mut ws, start.clone()).await;
    let again = recv_until(&mut ws, |m| m["t"] == "run.rejected").await;
    assert_eq!(again.last().unwrap()["code"], "duplicate", "the abandoned run stays refused after its start finished");
    let st = c.call("runner.status", json!({})).await.unwrap();
    assert_eq!(st["runner"]["activeRuns"], 0);
}

async fn wait_for_last_error(c: &mut hive5_core::client::Client, wanted: &str) -> Value {
    for _ in 0..100 {
        let st = c.call("runner.status", json!({})).await.unwrap();
        if st["runner"]["lastError"].as_str().is_some_and(|e| e.contains(wanted)) {
            return st;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("runner.status never said {wanted:?}");
}

#[tokio::test]
async fn a_server_older_than_protocol_2_is_refused_and_not_hammered() {
    for hello in [json!({"t": "hello", "deviceId": "dev-1", "protocol": 1}), json!({"t": "hello", "deviceId": "dev-1"})] {
        let d = TestDaemon::start().await;
        let server = Server::new().await;
        let mut c = configure(&d, &server, json!({})).await;
        let (mut ws, _) = server.accept().await;
        send(&mut ws, hello).await;
        let st = wait_for_last_error(&mut c, "update the Hive5 server").await;
        assert_eq!(st["runner"]["state"], "offline");
        assert!(tokio::time::timeout(Duration::from_secs(4), server.listener.accept()).await.is_err(), "no quick reconnect to an old server");
    }
}

#[tokio::test]
async fn a_server_that_refuses_this_app_as_outdated_is_not_asked_again() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let mut c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = handshake(&server, 3).await;
    ws.close(Some(CloseFrame { code: CloseCode::from(4426), reason: "outdated".into() })).await.unwrap();
    let st = wait_for_last_error(&mut c, "update the Hive5 app").await;
    assert_eq!(st["runner"]["state"], "offline");
    assert!(tokio::time::timeout(Duration::from_millis(2500), server.listener.accept()).await.is_err(), "no reconnect after a refusal");
}

#[tokio::test]
async fn unauthorized_close_and_cli_runner() {
    use std::os::unix::fs::PermissionsExt;
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let mut c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = server.accept().await;
    ws.close(Some(CloseFrame { code: CloseCode::from(4401), reason: "unauthorized".into() })).await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    let st = c.call("runner.status", json!({})).await.unwrap();
    assert_eq!(st["runner"]["state"], "unauthorized");
    assert!(st["runner"]["lastError"].as_str().unwrap().contains("token"));
    assert_eq!(std::fs::metadata(d.state.join("runner.token")).unwrap().permissions().mode() & 0o777, 0o600);
    let r = c.call("runner.disable", json!({"forget": true})).await.unwrap();
    assert_eq!(r["runner"]["server"], Value::Null);
    assert!(!d.state.join("runner.token").exists());
}

#[tokio::test]
async fn device_sandbox_default_settings_and_notices() {
    let d = TestDaemon::start_with(json!({"isolation": {}})).await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, hello) = handshake(&server, 2).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("sandbox_settings")));
    let kind = hello["sandbox"]["kind"].as_str().unwrap().to_string();
    eprintln!("device sandbox: {kind}");
    if cfg!(target_os = "linux") {
        assert!(kind == "bwrap" || kind == "none", "{kind}");
    }
    assert_eq!(hello["sandbox"]["reason"].is_null(), kind != "none", "{hello}");

    let thinking = |msgs: &[Value]| -> Vec<String> {
        msgs.iter()
            .filter(|m| m["t"] == "run.event" && m["event"]["type"] == "thinking")
            .filter_map(|m| m["event"]["text"].as_str().map(String::from))
            .collect()
    };

    let run = uuid();
    let mut j = job(&run, "hello", None, "full", server.port);
    j["sandbox"] = json!({"enabled": false, "readPaths": [], "writePaths": []});
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done").await;
    assert_eq!(msgs[0], json!({"t": "run.accepted", "runId": run, "sandbox": "none"}));
    assert!(thinking(&msgs).iter().any(|t| t.starts_with("Sandbox off")), "{msgs:?}");

    let run = uuid();
    let mut j = job(&run, "hello", None, "full", server.port);
    j["sandbox"] = json!({"enabled": true, "readPaths": ["/nonexistent/hive5-data"], "writePaths": []});
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    if kind == "none" {
        let refused = recv_until(&mut ws, |m| m["t"] == "run.rejected").await;
        assert!(refused.last().unwrap()["message"].as_str().unwrap().contains("no working sandbox"), "{refused:?}");
        return;
    }
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done").await;
    assert_eq!(msgs[0], json!({"t": "run.accepted", "runId": run, "sandbox": kind}));
    let notes = thinking(&msgs);
    assert!(notes.iter().any(|t| t.starts_with("Sandbox on (")), "{notes:?}");
    assert!(notes.iter().any(|t| t.contains("/nonexistent/hive5-data (does not exist on this device)")), "{notes:?}");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_device_without_a_working_sandbox_refuses_jobs_until_its_operator_allows_them() {
    let configured_but_missing = json!({"sandbox": "seatbelt"});
    let d = TestDaemon::start_with(json!({"isolation": configured_but_missing})).await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, hello) = handshake(&server, 2).await;
    assert_eq!(hello["sandbox"]["kind"], "none");
    let run = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&run, "hello", None, "full", server.port)})).await;
    let answer = recv(&mut ws).await;
    assert_eq!((&answer["t"], &answer["runId"]), (&json!("run.rejected"), &json!(run)), "{answer}");
    assert!(answer["message"].as_str().unwrap().contains("Settings → Devices → Sandbox"), "{answer}");

    let run = uuid();
    let mut j = job(&run, "hello", None, "full", server.port);
    j["sandbox"] = json!({"enabled": false, "readPaths": [], "writePaths": []});
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done").await;
    assert_eq!(msgs[0], json!({"t": "run.accepted", "runId": run, "sandbox": "none"}));

    let d = TestDaemon::start_with(json!({"isolation": {"sandbox": "seatbelt", "required": false}})).await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = handshake(&server, 2).await;
    let run = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&run, "hello", None, "full", server.port)})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done").await;
    assert_eq!(msgs[0], json!({"t": "run.accepted", "runId": run, "sandbox": "none"}));
}

#[tokio::test]
async fn local_sessions_and_device_settings() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let mut c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "approvals", "local_sessions"]})).await;
    let hello = recv(&mut ws).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("local_sessions")));
    let snap = recv(&mut ws).await;
    assert_eq!(snap, json!({"t": "local.sessions", "source": "herdr", "available": false, "sessions": [], "error": null}));

    send(&mut ws, json!({"t": "local.read", "requestId": "rq1", "sessionId": "herdr:default:w1:p1"})).await;
    let r = recv(&mut ws).await;
    assert_eq!(r["t"], "local.read.result");
    assert_eq!(r["requestId"], "rq1");
    assert!(r["error"].as_str().unwrap().contains("turned off"));

    send(&mut ws, json!({"t": "device.settings", "herdr": {"export": true, "import": true}})).await;
    let mut st = Value::Null;
    for _ in 0..100 {
        st = c.call("herdr.status", json!({})).await.unwrap();
        if st["herdr"]["settings"]["import"] == true {
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert_eq!(st["herdr"]["settings"], json!({"export": true, "import": true}));
    let saved: Value = serde_json::from_slice(&std::fs::read(d.state.join("runner.json")).unwrap()).unwrap();
    assert_eq!(saved["herdr"], json!({"export": true, "import": true}));

    send(&mut ws, json!({"t": "device.settings", "herdr": {"export": true, "import": true}, "integrations": {"herdr": {"export": false, "import": true}}}))
        .await;
    for _ in 0..100 {
        st = c.call("herdr.status", json!({})).await.unwrap();
        if st["herdr"]["settings"]["export"] == false {
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert_eq!(st["herdr"]["settings"], json!({"export": false, "import": true}));
}

#[tokio::test]
async fn orca_sessions_are_imported_and_read_through_the_cli() {
    let fake = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fake_orca.sh");
    let mut d = TestDaemon::start_with(json!({"orcaPath": fake})).await;
    d.crash();
    let log = d.dir.path().join("orca.log");
    d.extra_env.push(("FAKE_ORCA_LOG".into(), log.to_string_lossy().into_owned()));
    d.spawn().await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = server.accept().await;
    send(
        &mut ws,
        json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "approvals", "local_sessions", "local_sessions_live", "local_sessions_orca", "local_sessions_orca_live"]}),
    )
    .await;
    let hello = recv(&mut ws).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("local_sessions_orca")));
    assert!(hello["features"].as_array().unwrap().contains(&json!("local_sessions_orca_live")));
    let first = recv_until(&mut ws, |m| m["t"] == "local.sessions" && m["source"] == "orca").await.pop().unwrap();
    assert_eq!(first, json!({"t": "local.sessions", "source": "orca", "available": false, "sessions": [], "error": null, "version": null}));
    send(&mut ws, json!({"t": "local.read", "requestId": "rq0", "sessionId": "orca:local:term_25e1785c-2e01-455a-84a7-60ab1c48f10f"})).await;
    let off = recv_until(&mut ws, |m| m["t"] == "local.read.result").await.pop().unwrap();
    assert!(off["error"].as_str().unwrap().contains("turned off"), "{off}");
    assert!(!log.exists(), "nothing runs while the import is off");

    let switches = |import: bool| json!({"t": "device.settings", "herdr": {"export": false, "import": false}, "integrations": {"herdr": {"export": false, "import": false}, "orca": {"export": false, "import": import}}});
    send(&mut ws, switches(true)).await;
    let snap = recv_until(&mut ws, |m| m["t"] == "local.sessions" && m["source"] == "orca" && m["available"] == true).await.pop().unwrap();
    assert_eq!(snap["version"], "1.4.269");
    let ids: Vec<&str> = snap["sessions"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert_eq!(
        ids,
        vec![
            "orca:local:term_25e1785c-2e01-455a-84a7-60ab1c48f10f",
            "orca:local:term_7c0e4a52-9a43-4d5e-a5b1-0f1e2d3c4b5a",
            "orca:local:term_9f8e7d6c-5b4a-4321-8fed-cba987654321"
        ],
        "agents in terminals; the plain shell and the chat are left out"
    );
    let blocked = &snap["sessions"][0];
    assert_eq!(
        (blocked["status"].as_str(), blocked["agent"].as_str(), blocked["title"].as_str()),
        (Some("blocked"), Some("claude"), Some("Fix the login redirect"))
    );
    assert_eq!(blocked["source"], "orca");
    assert_eq!(blocked["cwd"], "/home/user/src/shop");
    assert!(blocked.get("herdrSession").is_none());
    assert_eq!(snap["sessions"][1]["status"], "done");
    assert_eq!(snap["sessions"][2]["status"], "unknown");
    let saved: Value = serde_json::from_slice(&std::fs::read(d.state.join("runner.json")).unwrap()).unwrap();
    assert_eq!(saved["orca"], json!({"export": false, "import": true}));

    send(&mut ws, json!({"t": "local.read", "requestId": "rq1", "sessionId": "orca:local:term_25e1785c-2e01-455a-84a7-60ab1c48f10f", "lines": 3})).await;
    let r = recv_until(&mut ws, |m| m["t"] == "local.read.result").await.pop().unwrap();
    assert_eq!(r["text"], "  2. No, and tell Claude what to do differently\n\n  esc to cancel", "{r}");
    send(&mut ws, json!({"t": "local.read", "requestId": "rq2", "sessionId": "orca:local:term_00000000-0000-4000-8000-000000000000"})).await;
    let gone = recv_until(&mut ws, |m| m["t"] == "local.read.result").await.pop().unwrap();
    assert!(gone["error"].as_str().unwrap().contains("No such Orca session"), "{gone}");

    send(&mut ws, json!({"t": "local.attach", "attachId": "lo_1", "sessionId": "orca:local:term_25e1785c-2e01-455a-84a7-60ab1c48f10f", "mode": "observe"}))
        .await;
    let res = recv_until(&mut ws, |m| m["t"] == "local.attach.result").await.pop().unwrap();
    assert_eq!(res, json!({"t": "local.attach.result", "attachId": "lo_1", "flavor": "legacy", "cols": null, "rows": null, "resizable": false}));
    let out = recv_until(&mut ws, |m| m["t"] == "local.output").await.pop().unwrap();
    let painted = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, out["dataBase64"].as_str().unwrap()).unwrap();
    assert!(String::from_utf8_lossy(&painted).contains("esc to cancel"));
    send(&mut ws, json!({"t": "local.input", "attachId": "lo_1", "data": "1"})).await;
    let rejected = recv_until(&mut ws, |m| m["t"] == "local.input.rejected").await.pop().unwrap();
    assert_eq!(rejected["reason"], "not_controller", "{rejected}");
    send(&mut ws, json!({"t": "local.detach", "attachId": "lo_1"})).await;
    send(&mut ws, json!({"t": "local.attach", "attachId": "lo_2", "sessionId": "orca:local:term_25e1785c-2e01-455a-84a7-60ab1c48f10f", "mode": "control"}))
        .await;
    let res = recv_until(&mut ws, |m| m["t"] == "local.attach.result").await.pop().unwrap();
    assert_eq!(res["attachId"], "lo_2");
    send(&mut ws, json!({"t": "local.input", "attachId": "lo_2", "data": "1"})).await;
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while !std::fs::read_to_string(&log).unwrap().contains("terminal send") {
        assert!(std::time::Instant::now() < deadline, "the keys never reached orca");
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    send(&mut ws, json!({"t": "local.attach", "attachId": "lo_3", "sessionId": "orca:local:term_00000000-0000-4000-8000-000000000000", "mode": "control"}))
        .await;
    let bad = recv_until(&mut ws, |m| m["t"] == "local.attach.result" && m["attachId"] == "lo_3").await.pop().unwrap();
    assert!(bad["error"].as_str().unwrap().contains("No such Orca session"), "{bad}");

    let calls = std::fs::read_to_string(&log).unwrap();
    for line in calls.lines() {
        assert!(
            [
                "status --json",
                "agent list --json",
                "terminal list --json",
                "terminal read --terminal term_25e1785c-2e01-455a-84a7-60ab1c48f10f --screen --json",
                "terminal send --terminal term_25e1785c-2e01-455a-84a7-60ab1c48f10f --text=1 --json"
            ]
            .contains(&line),
            "unexpected orca call: {line}"
        );
    }
    assert!(calls.lines().any(|l| l.starts_with("terminal read")));
    assert_eq!(calls.lines().filter(|l| l.starts_with("terminal send")).count(), 1, "only the control view typed");

    send(&mut ws, switches(false)).await;
    let (mut ended, mut emptied) = (None, false);
    let _ = recv_until(&mut ws, |m| {
        if m["t"] == "local.detached" && m["attachId"] == "lo_2" {
            ended = Some(m["reason"].clone());
        }
        if m["t"] == "local.sessions" && m["source"] == "orca" && m["sessions"] == json!([]) {
            emptied = true;
        }
        ended.is_some() && emptied
    })
    .await;
    assert_eq!(ended, Some(json!("removed")));
}

#[tokio::test]
async fn a_task_is_handed_to_orca_only_for_a_server_with_the_feature() {
    let fake = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fake_orca.sh");
    let mut d = TestDaemon::start_with(json!({"orcaPath": fake})).await;
    d.crash();
    let log = d.dir.path().join("orca.log");
    d.extra_env.push(("FAKE_ORCA_LOG".into(), log.to_string_lossy().into_owned()));
    d.spawn().await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;

    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "approvals", "local_sessions"]})).await;
    let hello = recv(&mut ws).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("orca_handoff")));
    send(&mut ws, json!({"t": "orca.handoff", "requestId": "h0", "op": "options"})).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!log.exists(), "no Orca call without the server feature");
    drop(ws);

    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "approvals", "local_sessions", "orca_handoff"]}))
        .await;
    let _ = recv(&mut ws).await;
    send(&mut ws, json!({"t": "orca.handoff", "requestId": "h1", "op": "options"})).await;
    let opts = recv_until(&mut ws, |m| m["t"] == "orca.handoff.result" && m["requestId"] == "h1").await.pop().unwrap();
    assert_eq!(opts["result"]["repos"][0]["name"], "shop", "{opts}");
    send(
        &mut ws,
        json!({"t": "orca.handoff", "requestId": "h2", "op": "create", "repoId": "11111111-1111-4111-8111-111111111111", "name": "HIVE-12 Fix the login", "agent": "claude", "prompt": "Fix it", "linearIssue": "PLQ-546"}),
    )
    .await;
    let created = recv_until(&mut ws, |m| m["t"] == "orca.handoff.result" && m["requestId"] == "h2").await.pop().unwrap();
    assert_eq!(created["result"]["branch"], "hive-12-fix-the-login", "{created}");
    let worktree = created["result"]["worktreeId"].clone();
    let pane = created["result"]["paneKey"].clone();
    send(&mut ws, json!({"t": "orca.handoff", "requestId": "h3", "op": "status", "worktreeId": worktree, "paneKey": pane})).await;
    let status = recv_until(&mut ws, |m| m["t"] == "orca.handoff.result" && m["requestId"] == "h3").await.pop().unwrap();
    assert_eq!(status["result"]["state"], "done", "{status}");
    assert_eq!(status["result"]["transcript"].as_array().unwrap().len(), 2);
    send(&mut ws, json!({"t": "orca.handoff", "requestId": "h4", "op": "create", "repoId": "path:/etc", "name": "x", "agent": "claude", "prompt": "p"})).await;
    let bad = recv_until(&mut ws, |m| m["t"] == "orca.handoff.result" && m["requestId"] == "h4").await.pop().unwrap();
    assert_eq!(bad["error"], "Invalid Orca repository");
    let calls = std::fs::read_to_string(&log).unwrap();
    assert_eq!(calls.lines().filter(|l| l.starts_with("worktree create")).count(), 1, "{calls}");
}

#[tokio::test]
async fn rex_sessions_are_imported_read_and_watched_through_the_cli() {
    let fake = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fake_rex.sh");
    let mut d = TestDaemon::start_with(json!({"rexPath": fake})).await;
    d.crash();
    let log = d.dir.path().join("rex.log");
    let state = d.dir.path().join("rex-state");
    std::fs::create_dir_all(&state).unwrap();
    d.extra_env.push(("FAKE_REX_LOG".into(), log.to_string_lossy().into_owned()));
    d.extra_env.push(("FAKE_REX_STATE".into(), state.to_string_lossy().into_owned()));
    d.extra_env.push(("REX_BLOCK".into(), "block:feed".into()));
    d.spawn().await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = server.accept().await;
    send(
        &mut ws,
        json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "approvals", "local_sessions", "local_sessions_live", "local_sessions_rex"]}),
    )
    .await;
    let hello = recv(&mut ws).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("local_sessions_rex")));
    let first = recv_until(&mut ws, |m| m["t"] == "local.sessions" && m["source"] == "rex").await.pop().unwrap();
    assert_eq!(first, json!({"t": "local.sessions", "source": "rex", "available": false, "sessions": [], "error": null, "version": null}));
    assert!(!log.exists(), "nothing runs while the integration is off");

    let switches = |import: bool| json!({"t": "device.settings", "herdr": {"export": false, "import": false}, "integrations": {"herdr": {"export": false, "import": false}, "rex": {"export": false, "import": import}}});
    send(&mut ws, switches(true)).await;
    let snap = recv_until(&mut ws, |m| m["t"] == "local.sessions" && m["source"] == "rex" && m["available"] == true).await.pop().unwrap();
    assert_eq!(snap["version"], "0.1.0");
    let ids: Vec<&str> = snap["sessions"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert_eq!(
        ids,
        vec![
            "rex:local:01a10d99-0c06-7795-bf67-798ce4c36a33",
            "rex:local:01a10d99-0c06-7795-bf67-798ce4c36a44",
            "rex:local:01a10d99-0c06-7795-bf67-798ce4c36a88"
        ]
    );
    assert_eq!((snap["sessions"][0]["status"].as_str(), snap["sessions"][0]["agent"].as_str()), (Some("blocked"), Some("claude")));
    let saved: Value = serde_json::from_slice(&std::fs::read(d.state.join("runner.json")).unwrap()).unwrap();
    assert_eq!(saved["rex"], json!({"export": false, "import": true}));

    let claude = "rex:local:01a10d99-0c06-7795-bf67-798ce4c36a33";
    send(&mut ws, json!({"t": "local.read", "requestId": "rq1", "sessionId": claude, "lines": 1})).await;
    let r = recv_until(&mut ws, |m| m["t"] == "local.read.result").await.pop().unwrap();
    assert_eq!(r["text"], "   esc to cancel", "{r}");
    send(&mut ws, json!({"t": "local.read", "requestId": "rq2", "sessionId": "rex:local:0000"})).await;
    let gone = recv_until(&mut ws, |m| m["t"] == "local.read.result").await.pop().unwrap();
    assert!(gone["error"].as_str().unwrap().contains("No such Rex session"), "{gone}");

    send(&mut ws, json!({"t": "local.attach", "attachId": "la_1", "sessionId": claude, "mode": "control", "cols": 100, "rows": 30})).await;
    let res = recv_until(&mut ws, |m| m["t"] == "local.attach.result").await.pop().unwrap();
    assert_eq!(res, json!({"t": "local.attach.result", "attachId": "la_1", "flavor": "legacy", "cols": null, "rows": null, "resizable": false}));
    let out = recv_until(&mut ws, |m| m["t"] == "local.output").await.pop().unwrap();
    let painted = {
        use base64::Engine;
        String::from_utf8(base64::engine::general_purpose::STANDARD.decode(out["dataBase64"].as_str().unwrap()).unwrap()).unwrap()
    };
    assert!(painted.contains("Do you want to proceed?"), "{painted}");
    send(&mut ws, json!({"t": "local.input", "attachId": "la_1", "data": "1\r"})).await;
    let sent = state.join("sent");
    for _ in 0..100 {
        if sent.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(std::fs::read(&sent).unwrap(), b"1\r");

    send(&mut ws, switches(false)).await;
    let (mut ended, mut off) = (None, None);
    while ended.is_none() || off.is_none() {
        let m = recv(&mut ws).await;
        if m["t"] == "local.detached" {
            ended = Some(m);
        } else if m["t"] == "local.sessions" && m["source"] == "rex" {
            off = Some(m);
        }
    }
    assert_eq!(ended.unwrap(), json!({"t": "local.detached", "attachId": "la_1", "reason": "removed"}));
    assert_eq!(off.unwrap()["sessions"], json!([]));

    for line in std::fs::read_to_string(&log).unwrap().lines() {
        let ok = ["server status --json", "version --json", "block ls -A --json", "window ls -A --json"].contains(&line)
            || line == format!("capture -b block:{} --format text --trim", &claude[10..])
            || line == format!("send -b block:{}", &claude[10..]);
        assert!(ok, "unexpected rex call: {line}");
    }
}

#[tokio::test]
async fn claude_sessions_are_listed_read_and_resumed_in_their_folder() {
    let mut d = TestDaemon::start().await;
    d.crash();
    let claude_dir = d.dir.path().join("claude").to_string_lossy().into_owned();
    d.extra_env.push(("CLAUDE_CONFIG_DIR".into(), claude_dir));
    d.spawn().await;
    let folder = d.path("cc-repo");
    std::fs::create_dir_all(&folder).unwrap();
    let id = "0b5a6a51-6f0e-4a4e-9d2b-3c1f2f6b7a10";
    let project = d.dir.path().join("claude").join("projects").join("-cc-repo");
    std::fs::create_dir_all(&project).unwrap();
    let cwd = folder.to_string_lossy().into_owned();
    let lines = [
        json!({"type": "user", "cwd": cwd, "entrypoint": "cli", "gitBranch": "main", "timestamp": "2026-11-01T10:00:01.000Z", "message": {"role": "user", "content": "Fix the tests"}}),
        json!({"type": "assistant", "cwd": cwd, "timestamp": "2026-11-01T10:00:02.000Z", "message": {"role": "assistant", "content": [{"type": "text", "text": "Gotowe."}]}}),
    ];
    let file = project.join(format!("{id}.jsonl"));
    std::fs::write(
        &file,
        lines.iter().fold(String::new(), |mut out, l| {
            out.push_str(&l.to_string());
            out.push('\n');
            out
        }),
    )
    .unwrap();
    let before = std::fs::read(&file).unwrap();

    let server = Server::new().await;
    let mut c = configure(&d, &server, json!({})).await;
    let local = c.call("claude.sessions", json!({})).await.unwrap();
    assert_eq!(local["sessions"][0]["id"], id);
    assert_eq!(local["sessions"][0]["title"], "Fix the tests");

    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "approvals", "claude_sessions"]})).await;
    let hello = recv(&mut ws).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("claude_sessions")));

    send(&mut ws, json!({"t": "claude.list", "requestId": "cl1"})).await;
    let list = recv_until(&mut ws, |m| m["t"] == "claude.list.result").await.pop().unwrap();
    assert_eq!(list["requestId"], "cl1");
    assert_eq!(list["sessions"][0]["projectPath"], json!(cwd));
    assert_eq!(list["sessions"][0]["messageCount"], 2);
    send(&mut ws, json!({"t": "claude.read", "requestId": "cr1", "sessionId": id})).await;
    let read = recv_until(&mut ws, |m| m["t"] == "claude.read.result").await.pop().unwrap();
    assert_eq!(read["transcript"]["messages"][1], json!({"role": "assistant", "text": "Gotowe.", "at": "2026-11-01T10:00:02.000Z"}));
    send(&mut ws, json!({"t": "claude.read", "requestId": "cr2", "sessionId": "../../etc/passwd"})).await;
    let bad = recv_until(&mut ws, |m| m["t"] == "claude.read.result").await.pop().unwrap();
    assert!(bad["error"].as_str().unwrap().contains("not found"));

    let run = uuid();
    let mut j = job(&run, "Finish", Some("p1"), "full", server.port);
    j["resumeSessionId"] = json!(id);
    j["cwdSource"] = json!("claude_session");
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let done = recv_until(&mut ws, |m| m["t"] == "run.done").await.pop().unwrap();
    assert_eq!(done["status"], "succeeded", "{done}");
    let inv = d.fake_invocations();
    let last = inv.last().unwrap();
    assert_eq!(last["cwd"], json!(std::fs::canonicalize(&folder).unwrap()));
    let argv: Vec<&str> = last["argv"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    assert!(argv.windows(2).any(|w| w == ["--resume", id]), "{argv:?}");

    let run2 = uuid();
    let mut j2 = job(&run2, "Finish", None, "full", server.port);
    j2["resumeSessionId"] = json!("1b5a6a51-6f0e-4a4e-9d2b-3c1f2f6b7a10");
    j2["cwdSource"] = json!("claude_session");
    send(&mut ws, json!({"t": "run.start", "job": j2})).await;
    let rejected = recv_until(&mut ws, |m| m["t"] == "run.rejected").await.pop().unwrap();
    assert_eq!(rejected["code"], "invalid_job");
    assert_eq!(std::fs::read(&file).unwrap(), before, "the session file is never modified by Hive5");
}

#[tokio::test]
async fn no_local_sessions_for_older_servers() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = handshake(&server, 2).await;
    send(&mut ws, json!({"t": "ping", "id": "x"})).await;
    let next = tokio::time::timeout(Duration::from_millis(800), ws.next()).await;
    if let Ok(Some(Ok(Message::Text(t)))) = next {
        let v: Value = serde_json::from_str(&t).unwrap();
        assert_ne!(v["t"], "local.sessions", "{v}");
    }
}

#[tokio::test]
async fn live_herdr_view_and_typing_through_the_server() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let d = TestDaemon::start().await;
    let dir = d.dir.path().join("xdg/herdr");
    std::fs::create_dir_all(&dir).unwrap();
    let listener = tokio::net::UnixListener::bind(dir.join("herdr.sock")).unwrap();
    let sent: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
    let s2 = sent.clone();
    tokio::spawn(async move {
        loop {
            let Ok((s, _)) = listener.accept().await else { break };
            let sent = s2.clone();
            tokio::spawn(async move {
                let (r, mut w) = s.into_split();
                let mut lines = BufReader::new(r).lines();
                while let Ok(Some(l)) = lines.next_line().await {
                    let req: Value = serde_json::from_str(&l).unwrap();
                    let typed = sent.lock().unwrap().concat();
                    let result = match req["method"].as_str().unwrap_or("") {
                        "agent.list" => {
                            json!({"agents": [{"pane_id": "w1:p1", "workspace_id": "w1", "tab_id": "w1:t1", "agent": "claude", "agent_status": "blocked", "title": "Approve?"}]})
                        }
                        "workspace.list" => json!({"workspaces": []}),
                        "pane.read" => {
                            assert_eq!(req["params"]["format"], "ansi");
                            json!({"read": {"pane_id": "w1:p1", "text": format!("Allow? {typed}"), "revision": typed.len()}})
                        }
                        "pane.send_text" => {
                            sent.lock().unwrap().push(req["params"]["text"].as_str().unwrap().to_string());
                            json!({})
                        }
                        _ => json!({}),
                    };
                    let _ = w.write_all(format!("{}\n", json!({"id": req["id"], "result": result})).as_bytes()).await;
                }
            });
        }
    });
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = server.accept().await;
    send(
        &mut ws,
        json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "approvals", "local_sessions", "local_sessions_live"]}),
    )
    .await;
    let hello = recv(&mut ws).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("local_sessions_live")));
    send(&mut ws, json!({"t": "device.settings", "herdr": {"export": false, "import": true}})).await;
    let snap = recv_until(&mut ws, |m| m["t"] == "local.sessions" && m["sessions"].as_array().is_some_and(|s| !s.is_empty())).await.pop().unwrap();
    assert_eq!(snap["sessions"][0]["id"], "herdr:default:w1:p1");
    assert_eq!(snap["sessions"][0]["status"], "blocked");

    send(&mut ws, json!({"t": "local.attach", "attachId": "la_1", "sessionId": "herdr:default:w1:p1", "mode": "control", "cols": 100, "rows": 30})).await;
    let res = recv_until(&mut ws, |m| m["t"] == "local.attach.result").await.pop().unwrap();
    assert_eq!(res, json!({"t": "local.attach.result", "attachId": "la_1", "flavor": "legacy", "cols": null, "rows": null, "resizable": false}));
    let decode = |m: &Value| {
        use base64::Engine;
        String::from_utf8(base64::engine::general_purpose::STANDARD.decode(m["dataBase64"].as_str().unwrap()).unwrap()).unwrap()
    };
    let first = recv_until(&mut ws, |m| m["t"] == "local.output").await.pop().unwrap();
    assert_eq!(first["seq"], 1);
    assert!(decode(&first).contains("Allow?"));
    send(&mut ws, json!({"t": "local.input", "attachId": "la_1", "data": "t\r"})).await;
    let echo = recv_until(&mut ws, |m| m["t"] == "local.output").await.pop().unwrap();
    assert!(decode(&echo).contains("Allow? t"), "{}", decode(&echo));
    assert_eq!(sent.lock().unwrap().as_slice(), ["t\r"]);

    send(&mut ws, json!({"t": "local.attach", "attachId": "la_2", "sessionId": "herdr:default:w9:p9", "mode": "control"})).await;
    let bad = recv_until(&mut ws, |m| m["t"] == "local.attach.result").await.pop().unwrap();
    assert_eq!(bad["reason"], "session_not_found", "{bad}");
    send(&mut ws, json!({"t": "local.input", "attachId": "la_9", "data": "x"})).await;
    let gone = recv_until(&mut ws, |m| m["t"] == "local.detached").await.pop().unwrap();
    assert_eq!(gone, json!({"t": "local.detached", "attachId": "la_9", "reason": "removed"}));
    send(&mut ws, json!({"t": "local.detach", "attachId": "la_1"})).await;
    send(&mut ws, json!({"t": "local.input", "attachId": "la_1", "data": "x"})).await;
    recv_until(&mut ws, |m| m["t"] == "local.detached" && m["attachId"] == "la_1").await;
    assert_eq!(sent.lock().unwrap().as_slice(), ["t\r"], "nothing typed after the detach");
}

#[tokio::test]
async fn no_live_view_without_the_feature() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "approvals", "local_sessions"]})).await;
    recv(&mut ws).await;
    send(&mut ws, json!({"t": "local.attach", "attachId": "la_1", "sessionId": "herdr:default:w1:p1", "mode": "control"})).await;
    let deadline = tokio::time::Instant::now() + Duration::from_millis(800);
    while let Ok(Some(Ok(Message::Text(t)))) = tokio::time::timeout_at(deadline, ws.next()).await {
        let v: Value = serde_json::from_str(&t).unwrap();
        assert!(!v["t"].as_str().unwrap_or("").starts_with("local.attach"), "{v}");
    }
}

#[tokio::test]
async fn judge_jobs_answer_by_request_id() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, hello) = handshake(&server, 2).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("judge")), "{hello}");

    send(&mut ws, json!({"t": "judge.start", "requestId": "j1", "provider": "claude", "model": "claude-haiku-4-5", "system": "Router", "prompt": "reply:{\"a1\":7}", "timeoutMs": 20000})).await;
    let ok = recv_until(&mut ws, |m| m["t"] == "judge.result").await.pop().unwrap();
    assert_eq!(ok["requestId"], "j1");
    assert_eq!(ok["text"], "{\"a1\":7}");
    assert_eq!(ok["model"], "claude-haiku-4-5");
    assert!(ok.get("error").is_none());

    send(&mut ws, json!({"t": "judge.start", "requestId": "j2", "provider": "codex", "system": "s", "prompt": "x", "timeoutMs": 1000})).await;
    let refused = recv_until(&mut ws, |m| m["t"] == "judge.result").await.pop().unwrap();
    assert_eq!(refused["requestId"], "j2");
    assert_eq!(refused["code"], "unsupported");

    send(&mut ws, json!({"t": "judge.start", "requestId": "j3", "system": "s", "prompt": "slow:20", "timeoutMs": 1000})).await;
    let late = recv_until(&mut ws, |m| m["t"] == "judge.result").await.pop().unwrap();
    assert_eq!(late["code"], "timeout");

    send(&mut ws, json!({"t": "judge.start", "requestId": "j4", "system": "s", "prompt": "fail"})).await;
    let failed = recv_until(&mut ws, |m| m["t"] == "judge.result").await.pop().unwrap();
    assert_eq!(failed["code"], "failed");
    assert!(failed["error"].as_str().unwrap().contains("boom"), "{failed}");
}

fn git_in(dir: &std::path::Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@t")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@t")
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

async fn review(ws: &mut Ws, id: &str, req: Value) -> Value {
    let mut msg = req;
    msg["t"] = json!("review.git");
    msg["requestId"] = json!(id);
    send(ws, msg).await;
    recv_until(ws, |m| m["t"] == "review.git.result" && m["requestId"] == id).await.pop().unwrap()
}

#[tokio::test]
async fn provider_logins_reported_to_the_server() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let mut c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "provider_status"]})).await;
    let hello = recv(&mut ws).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("provider_status")), "{hello}");
    let report = recv_until(&mut ws, |m| m["t"] == "device.providers").await.pop().unwrap();
    assert_eq!(report["providers"], json!([{"id": "claude", "loggedIn": true, "email": "fake@example.com", "plan": "max"}]));

    let res = c.call("providers.report", json!({})).await.unwrap();
    assert_eq!(res, json!({"requested": true}));
    let again = recv_until(&mut ws, |m| m["t"] == "device.providers").await.pop().unwrap();
    assert_eq!(again["providers"], report["providers"]);
}

#[tokio::test]
async fn provider_login_driven_by_the_server() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "provider_status", "provider_login"]})).await;
    let hello = recv(&mut ws).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("provider_login")), "{hello}");
    recv_until(&mut ws, |m| m["t"] == "device.providers").await;
    let mut seen: Vec<Value> = vec![];
    let fake_url = "https://claude.ai/oauth/authorize?code=true&client_id=fake&state=FAKESTATE";

    send(&mut ws, json!({"t": "provider.login.start", "loginId": "l1", "provider": "claude"})).await;
    let url = recv_until(&mut ws, |m| m["t"] == "provider.login.url").await.pop().unwrap();
    assert_eq!(url["loginId"], "l1");
    assert_eq!(url["url"], fake_url);
    assert!(url["expiresAt"].as_str().unwrap().ends_with('Z'));

    send(&mut ws, json!({"t": "provider.login.start", "loginId": "l2", "provider": "claude"})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "provider.login.url").await;
    let first = msgs.iter().find(|m| m["t"] == "provider.login.done" && m["loginId"] == "l1").cloned();
    seen.extend(msgs);
    let first = match first {
        Some(m) => m,
        None => recv_until(&mut ws, |m| m["t"] == "provider.login.done" && m["loginId"] == "l1").await.pop().unwrap(),
    };
    assert_eq!(first["code"], "cancelled", "{first}");

    send(&mut ws, json!({"t": "provider.login.complete", "loginId": "l2", "code": "bad-code"})).await;
    let refused = recv_until(&mut ws, |m| m["t"] == "provider.login.done" && m["loginId"] == "l2").await.pop().unwrap();
    assert_eq!(refused["ok"], false);
    assert_eq!(refused["code"], "refused", "{refused}");

    send(&mut ws, json!({"t": "provider.login.start", "loginId": "l3", "provider": "claude"})).await;
    seen.extend(recv_until(&mut ws, |m| m["t"] == "provider.login.url").await);
    send(&mut ws, json!({"t": "provider.login.complete", "loginId": "l3", "code": "  good-code#state \n"})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "provider.login.done" && m["loginId"] == "l3").await;
    assert_eq!(msgs.last().unwrap()["ok"], true, "{msgs:?}");
    seen.extend(msgs);
    seen.extend(recv_until(&mut ws, |m| m["t"] == "device.providers").await);
    let creds = std::fs::read_to_string(d.fake_state.join("credentials.json")).unwrap();
    assert!(creds.contains("FAKE-SECRET-ACCESS"));
    assert!(seen.iter().all(|m| !m.to_string().contains("FAKE-SECRET")), "{seen:?}");

    send(&mut ws, json!({"t": "provider.login.start", "loginId": "l4", "provider": "claude"})).await;
    recv_until(&mut ws, |m| m["t"] == "provider.login.url").await;
    send(&mut ws, json!({"t": "provider.login.cancel", "loginId": "l4"})).await;
    let cancelled = recv_until(&mut ws, |m| m["t"] == "provider.login.done" && m["loginId"] == "l4").await.pop().unwrap();
    assert_eq!(cancelled["code"], "cancelled");
    send(&mut ws, json!({"t": "provider.login.complete", "loginId": "nope", "code": "good-code#state"})).await;
    let none = recv_until(&mut ws, |m| m["t"] == "provider.login.done" && m["loginId"] == "nope").await.pop().unwrap();
    assert_eq!(none["code"], "not_waiting");
    send(&mut ws, json!({"t": "provider.login.start", "loginId": "l5", "provider": "codex"})).await;
    let unsupported = recv_until(&mut ws, |m| m["t"] == "provider.login.done" && m["loginId"] == "l5").await.pop().unwrap();
    assert_eq!(unsupported["code"], "unsupported");
    let left = std::fs::read_dir(d.state.join("login")).map_or(0, std::iter::Iterator::count);
    assert_eq!(left, 0);
}

#[tokio::test]
async fn no_provider_login_without_the_feature() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = handshake(&server, 2).await;
    send(&mut ws, json!({"t": "provider.login.start", "loginId": "l1", "provider": "claude"})).await;
    let answer = tokio::time::timeout(Duration::from_secs(3), recv_until(&mut ws, |m| m["t"].as_str().is_some_and(|t| t.starts_with("provider.login")))).await;
    assert!(answer.is_err(), "{answer:?}");
}

#[tokio::test]
async fn result_snapshots_on_the_device() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let repo = d.path("shop");
    std::fs::create_dir_all(&repo).unwrap();
    git_in(&repo, &["init", "-q", "-b", "main"]);
    std::fs::write(repo.join("pay.ts"), "export const a = 1;\n").unwrap();
    git_in(&repo, &["add", "."]);
    git_in(&repo, &["commit", "-q", "--no-gpg-sign", "-m", "init"]);
    let head = git_in(&repo, &["rev-parse", "HEAD"]);
    let mut c = configure(&d, &server, json!({"projects": {"p1": repo}})).await;
    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "approvals", "result_snapshots"]})).await;
    let hello = recv(&mut ws).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("result_snapshots")));
    assert!(hello["features"].as_array().unwrap().contains(&json!("review_parent")), "the runner applies commitToBranch.parent: {hello}");

    let run = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&run, "Hello", Some("p1"), "full", server.port)})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done").await;
    let kinds: Vec<&str> = msgs.iter().filter_map(|m| m["t"].as_str()).collect();
    let accepted = kinds.iter().position(|k| *k == "run.accepted").unwrap();
    let at = kinds.iter().position(|k| *k == "run.snapshot").expect("run.snapshot");
    assert!(accepted < at, "{kinds:?}");
    let snap = &msgs[at];
    assert_eq!(snap["runId"], json!(run));
    assert_eq!(snap["head"], json!(head));
    assert_eq!(snap["branch"], "main");
    let cwd = snap["cwd"].as_str().unwrap().to_string();
    let start = snap["commit"].as_str().unwrap().to_string();
    assert_eq!(git_in(&repo, &["rev-parse", &format!("refs/hive/runs/{run}")]), start);

    std::fs::write(repo.join("pay.ts"), "export const a = 2;\n").unwrap();
    let now = review(&mut ws, "r1", json!({"op": "snapshot", "cwd": cwd})).await;
    let tree = now["result"]["tree"].as_str().unwrap().to_string();
    let v1 = review(
        &mut ws,
        "r2",
        json!({"op": "commit", "cwd": cwd, "tree": tree, "parent": head, "message": "Hive5: agent result v1", "ref": "refs/hive/results/rv/v1"}),
    )
    .await;
    let v1 = v1["result"]["sha"].as_str().unwrap().to_string();
    let files = review(&mut ws, "r3", json!({"op": "files", "cwd": cwd, "from": start, "to": v1})).await;
    assert_eq!(files["result"]["files"], json!([{"path": "pay.ts", "oldPath": null, "change": "modified", "additions": 1, "deletions": 1, "binary": false}]));
    let patches = review(&mut ws, "r4", json!({"op": "patches", "cwd": cwd, "from": start, "to": v1, "paths": [{"path": "pay.ts"}]})).await;
    assert!(patches["result"]["patches"][0]["patch"].as_str().unwrap().contains("+export const a = 2;"));
    assert_eq!(git_in(&repo, &["rev-parse", "HEAD"]), head, "the branch stays where it was");

    let done = review(&mut ws, "r5", json!({"op": "commitToBranch", "cwd": cwd, "tree": tree, "message": "Agent: result v1 (accepted by Ola)"})).await;
    assert_eq!(done["result"]["branch"], "main");
    assert_eq!(git_in(&repo, &["rev-parse", "HEAD"]), done["result"]["sha"].as_str().unwrap());
    assert_eq!(git_in(&repo, &["status", "--porcelain"]), "");

    let other = d.path("other");
    std::fs::create_dir_all(&other).unwrap();
    git_in(&other, &["init", "-q"]);
    let refused = review(&mut ws, "r6", json!({"op": "snapshot", "cwd": other})).await;
    assert!(refused["error"].as_str().unwrap().contains("not a repository mapped"), "{refused}");
    let refused = review(&mut ws, "r7", json!({"op": "updateRef", "cwd": cwd, "ref": "refs/heads/main", "sha": head})).await;
    assert!(refused["error"].as_str().unwrap().contains("refs/hive"), "{refused}");

    let local = c.call("review.git", json!({"op": "branch", "cwd": cwd})).await.unwrap();
    assert_eq!(local["branch"], "main");
    let err = c.call("review.git", json!({"op": "branch", "cwd": "/"})).await.unwrap_err();
    assert!(err.to_string().contains("outside") || err.to_string().contains("not a git"), "{err}");
}

#[tokio::test]
async fn no_snapshot_for_older_servers() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let repo = d.path("shop2");
    std::fs::create_dir_all(&repo).unwrap();
    git_in(&repo, &["init", "-q", "-b", "main"]);
    git_in(&repo, &["commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "init"]);
    let _c = configure(&d, &server, json!({"projects": {"p1": repo}})).await;
    let (mut ws, _) = handshake(&server, 2).await;
    let run = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&run, "Hello", Some("p1"), "full", server.port)})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done").await;
    assert!(msgs.iter().all(|m| m["t"] != "run.snapshot"));
    send(&mut ws, json!({"t": "review.git", "requestId": "x", "op": "branch", "cwd": repo})).await;
    let next = tokio::time::timeout(Duration::from_millis(800), ws.next()).await;
    if let Ok(Some(Ok(Message::Text(t)))) = next {
        let v: Value = serde_json::from_str(&t).unwrap();
        assert_ne!(v["t"], "review.git.result", "{v}");
    }
    assert_eq!(git_in(&repo, &["for-each-ref", "refs/hive"]), "");
}

async fn wait_until(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..150 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("timed out waiting: {what}");
}

async fn parallel_setup(d: &TestDaemon, server: &Server, name: &str, features: Value) -> (Ws, hive5_core::client::Client, std::path::PathBuf, String) {
    let repo = d.path(name);
    std::fs::create_dir_all(&repo).unwrap();
    git_in(&repo, &["init", "-q", "-b", "main"]);
    git_in(&repo, &["commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "init"]);
    let c = configure(d, server, json!({"projects": {"p1": repo}, "maxConcurrentRuns": 3})).await;
    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": features})).await;
    let hello = recv(&mut ws).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("resume_window")));
    let busy = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&busy, "slow:60", Some("p1"), "full", server.port)})).await;
    recv_until(&mut ws, |m| m["t"] == "run.accepted" && m["runId"] == busy.as_str()).await;
    (ws, c, repo, busy)
}

#[tokio::test]
async fn a_parallel_run_keeps_its_worktree_for_the_resume_window() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, mut c, repo, busy) = parallel_setup(&d, &server, "shop3", json!(["seq", "resume", "approvals", "resume_window"])).await;

    let par = uuid();
    let mut j = job(&par, "write:notes.txt \"hello\"", Some("p1"), "full", server.port);
    j["resumeWindowMs"] = json!(3_600_000);
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let done = recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == par.as_str()).await;
    assert_eq!(done.last().unwrap()["status"], "succeeded");
    let wt = d.state.join("worktrees").join(&par);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(wt.join("notes.txt").is_file(), "the worktree stays for the window");

    let cont = uuid();
    let mut j = job(&cont, "exists:notes.txt", Some("p1"), "full", server.port);
    j["resumeWindowMs"] = json!(3_600_000);
    j["continuesRunId"] = json!(par);
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let done = recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == cont.as_str()).await;
    assert_eq!(done.last().unwrap()["result"], "yes");
    assert_eq!(session_cwd(&mut c, &cont).await, json!(std::fs::canonicalize(&wt).unwrap()));

    send(&mut ws, json!({"t": "run.release", "runId": cont})).await;
    wait_until("the released worktree is removed", || !wt.exists()).await;
    assert_eq!(git_in(&repo, &["show", &format!("refs/hive/runs/{cont}:notes.txt")]), "hello");
    assert!(!git_in(&repo, &["worktree", "list"]).contains(&par));

    let short = uuid();
    let mut j = job(&short, "write:short.txt \"bye\"", Some("p1"), "full", server.port);
    j["resumeWindowMs"] = json!(1);
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == short.as_str()).await;
    let short_wt = d.state.join("worktrees").join(&short);
    wait_until("the expired worktree is removed", || !short_wt.exists()).await;
    assert_eq!(git_in(&repo, &["show", &format!("refs/hive/runs/{short}:short.txt")]), "bye");

    send(&mut ws, json!({"t": "run.interrupt", "runId": busy, "reason": "user"})).await;
    recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == busy.as_str()).await;
}

#[tokio::test]
async fn no_resume_window_for_older_servers() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, _c, repo, busy) = parallel_setup(&d, &server, "shop4", json!(["seq", "resume", "approvals"])).await;
    let par = uuid();
    let mut j = job(&par, "write:notes.txt \"hello\"", Some("p1"), "full", server.port);
    j["resumeWindowMs"] = json!(3_600_000);
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let msgs = recv_until(&mut ws, |m| (m["t"] == "run.done" || m["t"] == "run.rejected") && m["runId"] == par.as_str()).await;
    assert_eq!(msgs.last().unwrap()["t"], "run.done", "{msgs:?}");
    let wt = d.state.join("worktrees").join(&par);
    wait_until("the worktree is removed at once", || !wt.exists()).await;
    assert_eq!(git_in(&repo, &["show", &format!("refs/hive/runs/{par}:notes.txt")]), "hello");
    send(&mut ws, json!({"t": "run.interrupt", "runId": busy, "reason": "user"})).await;
    recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == busy.as_str()).await;
}

async fn run_sessions(c: &mut hive5_core::client::Client, run: &str) -> usize {
    c.call("session.list", json!({"labels": {"hive.runId": run}, "includeExited": true})).await.unwrap()["sessions"].as_array().unwrap().len()
}

async fn private_setup(d: &TestDaemon, server: &Server, features: Value) -> (Ws, hive5_core::client::Client) {
    let c = configure(d, server, json!({"maxConcurrentRuns": 3})).await;
    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": features})).await;
    let hello = recv(&mut ws).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("private_retention")));
    (ws, c)
}

async fn private_run(ws: &mut Ws, server: &Server, channel: &str, prompt: &str, window_ms: u64) -> String {
    let id = uuid();
    let mut j = job(&id, prompt, None, "full", server.port);
    j["resumeWindowMs"] = json!(window_ms);
    j["privateConversation"] = json!({"channelId": channel});
    send(ws, json!({"t": "run.start", "job": j})).await;
    let done = recv_until(ws, |m| (m["t"] == "run.done" || m["t"] == "run.rejected") && m["runId"] == id.as_str()).await;
    assert_eq!(done.last().unwrap()["status"], "succeeded", "{done:?}");
    id
}

#[tokio::test]
async fn a_private_conversation_run_leaves_nothing_after_its_window() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, mut c) = private_setup(&d, &server, json!(["seq", "resume", "approvals", "resume_window", "private_retention"])).await;
    let own = d.state.join("scratch").join("private").join("ch-dm").join("a1");

    let first = private_run(&mut ws, &server, "ch-dm", "write:plan.md \"monday\"", 3_600_000).await;
    assert_eq!(session_cwd(&mut c, &first).await, json!(std::fs::canonicalize(&own).unwrap()));
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(own.join("plan.md").is_file(), "the folder stays for the window");
    assert_eq!(run_sessions(&mut c, &first).await, 1, "the session stays for the window");
    assert!(!d.state.join("scratch").join("a1").join("plan.md").exists(), "never in the agent's shared folder");

    send(&mut ws, json!({"t": "run.release", "runId": first})).await;
    wait_until("the released DM folder is removed", || !own.exists()).await;
    for _ in 0..50 {
        if run_sessions(&mut c, &first).await == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(run_sessions(&mut c, &first).await, 0, "the released DM session is removed");

    let long = private_run(&mut ws, &server, "ch-dm", "write:b.md \"b\"", 3_600_000).await;
    let short = private_run(&mut ws, &server, "ch-dm", "write:a.md \"a\"", 1).await;
    for _ in 0..80 {
        if run_sessions(&mut c, &short).await == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(run_sessions(&mut c, &short).await, 0, "the expired DM session is removed");
    assert!(own.join("a.md").is_file() && own.join("b.md").is_file(), "the folder stays while another run keeps it");
    assert_eq!(run_sessions(&mut c, &long).await, 1);
    send(&mut ws, json!({"t": "run.release", "runId": long})).await;
    wait_until("the last run's folder is removed", || !own.exists()).await;

    let alone = private_run(&mut ws, &server, "ch-solo", "write:c.md \"c\"", 1).await;
    let solo = d.state.join("scratch").join("private").join("ch-solo").join("a1");
    wait_until("the expired DM folder is removed", || !solo.exists()).await;
    for _ in 0..50 {
        if run_sessions(&mut c, &alone).await == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(run_sessions(&mut c, &alone).await, 0);

    let open = uuid();
    let mut j = job(&open, "write:team.md \"x\"", None, "full", server.port);
    j["resumeWindowMs"] = json!(1);
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == open.as_str()).await;
    tokio::time::sleep(Duration::from_secs(6)).await;
    assert_eq!(run_sessions(&mut c, &open).await, 1);
    assert!(d.state.join("scratch").join("a1").join("team.md").is_file());
}

#[tokio::test]
async fn private_retention_without_a_window_and_for_older_servers() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, mut c) = private_setup(&d, &server, json!(["seq", "resume", "approvals", "private_retention"])).await;
    let id = private_run(&mut ws, &server, "ch-now", "write:x.md \"x\"", 3_600_000).await;
    let own = d.state.join("scratch").join("private").join("ch-now").join("a1");
    wait_until("the folder of a run without a window is removed", || !own.exists()).await;
    for _ in 0..50 {
        if run_sessions(&mut c, &id).await == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(run_sessions(&mut c, &id).await, 0);
    drop(ws);

    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let mut c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "approvals", "resume_window"]})).await;
    recv(&mut ws).await;
    let id = private_run(&mut ws, &server, "ch-old", "write:y.md \"y\"", 1).await;
    tokio::time::sleep(Duration::from_secs(6)).await;
    assert_eq!(run_sessions(&mut c, &id).await, 1, "the session follows today's retention");
    assert!(d.state.join("scratch").join("a1").join("y.md").is_file(), "the agent's folder as before");
    assert!(!d.state.join("scratch").join("private").exists());
}

async fn accept_attachment_request(server: &Server) -> tokio::net::TcpStream {
    let (tcp, _) = tokio::time::timeout(T, server.listener.accept()).await.expect("attachment download").unwrap();
    let mut head = [0u8; 64];
    let n = tokio::time::timeout(T, tcp.peek(&mut head)).await.unwrap().unwrap();
    assert!(String::from_utf8_lossy(&head[..n]).starts_with("GET /api/chat/attachments/"), "{:?}", String::from_utf8_lossy(&head[..n]));
    tcp
}

async fn answer(mut tcp: tokio::net::TcpStream, status: &str, body: &str) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut buf = vec![0u8; 4096];
    let _ = tcp.read(&mut buf).await;
    let reply = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    tcp.write_all(reply.as_bytes()).await.unwrap();
    let _ = tcp.shutdown().await;
}

async fn start_held_on_its_attachment(d: &TestDaemon, server: &Server) -> (hive5_core::client::Client, String, tokio::net::TcpStream, Ws) {
    let c = configure(d, server, json!({})).await;
    let (mut ws, _) = handshake(server, 2).await;
    let run = uuid();
    let mut j = job(&run, "slow:30", None, "full", server.port);
    j["attachments"] = json!([{"name": "note.txt", "mimeType": "text/plain", "url": "/api/chat/attachments/a1/note.txt?exp=1&sig=abc"}]);
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let held = accept_attachment_request(server).await;
    (c, run, held, ws)
}

async fn restart_runner(c: &mut hive5_core::client::Client, d: &TestDaemon, server: &Server, old: Ws) -> (Ws, Value) {
    drop(old);
    let repo = d.path("repo");
    c.call("runner.configure", json!({"server": server.url(), "deviceToken": "hive_dev_test", "projects": {"p1": repo}})).await.unwrap();
    handshake(server, 2).await
}

#[tokio::test]
async fn a_start_abandoned_in_the_next_runner_is_stopped_when_it_finishes() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut c, run, held, ws) = start_held_on_its_attachment(&d, &server).await;
    let (mut ws, hello) = restart_runner(&mut c, &d, &server, ws).await;
    assert!(hello["activeRuns"].as_array().unwrap().iter().any(|r| r["runId"] == run.as_str()), "{hello}");
    send(&mut ws, json!({"t": "run.resume", "runId": run, "action": "abandon", "lastSeq": 0})).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    answer(held, "200 OK", "hello").await;
    let mut seen = false;
    let mut exited = false;
    for _ in 0..200 {
        let l = c.call("session.list", json!({"labels": {"hive.runId": run}, "includeExited": true})).await.unwrap();
        let sessions = l["sessions"].as_array().unwrap();
        seen |= !sessions.is_empty();
        if seen && sessions.iter().all(|s| s["lifecycle"] == "exited") {
            exited = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(seen, "the old runner's start created the session");
    assert!(exited, "the session of a run abandoned by the next runner is stopped");
}

#[tokio::test]
async fn a_start_that_fails_after_its_runner_stopped_is_finished_by_the_next_runner() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut c, run, held, ws) = start_held_on_its_attachment(&d, &server).await;
    let (mut ws, hello) = restart_runner(&mut c, &d, &server, ws).await;
    assert!(hello["activeRuns"].as_array().unwrap().iter().any(|r| r["runId"] == run.as_str()), "{hello}");
    answer(held, "404 Not Found", "").await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.rejected" && m["runId"] == run.as_str()).await;
    let rejected = msgs.last().unwrap();
    assert_eq!(rejected["code"], "invalid_job", "{rejected}");
    let st = c.call("runner.status", json!({})).await.unwrap();
    assert_eq!(st["runner"]["activeRuns"], 0);
}

#[tokio::test]
async fn a_job_in_a_folder_holding_the_state_dir_is_rejected_before_any_snapshot() {
    let d = TestDaemon::start_with(json!({"workspaceRoots": ["/tmp"]})).await;
    let server = Server::new().await;
    let holder = d.dir.path().to_path_buf();
    sh_git(&holder, &["init", "-q", "-b", "main"]);
    let _c = configure(&d, &server, json!({"projects": {"p1": holder}})).await;
    let (mut ws, _) = handshake(&server, 2).await;
    let run = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&run, "hi", Some("p1"), "full", server.port)})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.rejected" || m["t"] == "run.accepted").await;
    let last = msgs.last().unwrap();
    assert_eq!(last["t"], "run.rejected", "{last}");
    assert_eq!(last["code"], "invalid_job");
    assert!(last["message"].as_str().unwrap().contains("holds the Hive5 Core state directory"), "{last}");
    let refs = std::process::Command::new("git").arg("-C").arg(&holder).args(["for-each-ref", "refs/hive"]).output().unwrap();
    assert!(refs.stdout.is_empty(), "no snapshot of the folder was taken");
}

fn sh_git(cwd: &std::path::Path, args: &[&str]) {
    assert!(std::process::Command::new("git").arg("-C").arg(cwd).args(args).status().unwrap().success());
}

#[tokio::test]
async fn a_session_in_a_mapped_project_outside_the_workspace_roots_relaunches_after_a_restart() {
    let mut d = TestDaemon::start().await;
    let server = Server::new().await;
    let mapped = d.dir.path().join("mapped");
    std::fs::create_dir_all(&mapped).unwrap();
    let mut c = configure(&d, &server, json!({"projects": {"p1": mapped}})).await;
    subscribe(&mut c, json!({})).await;
    let r = c.call("session.start", json!({"kind": "agent", "cwd": mapped, "agent": {"prompt": "hi", "permissionMode": "full"}})).await.unwrap();
    let sid = r["session"]["id"].as_str().unwrap().to_string();
    wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &sid)).await;
    drop(c);
    d.crash();
    d.spawn().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    c.call("session.send", json!({"sessionId": sid, "text": "again"})).await.unwrap();
    let fin = wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &sid)).await;
    assert_eq!(fin["data"]["status"], "succeeded", "{}", d.log());
    assert!(!d.log().contains("isolation of a persisted session is not available any more"), "{}", d.log());
}

#[tokio::test]
async fn a_job_whose_folder_lies_inside_the_state_dir_is_rejected() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let inside = d.state.join("homes").join("1234");
    std::fs::create_dir_all(&inside).unwrap();
    let _c = configure(&d, &server, json!({"projects": {"p1": inside}})).await;
    let (mut ws, _) = handshake(&server, 2).await;
    let run = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&run, "hi", Some("p1"), "full", server.port)})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.rejected" || m["t"] == "run.accepted").await;
    let last = msgs.last().unwrap();
    assert_eq!(last["t"], "run.rejected", "{last}");
    assert_eq!(last["code"], "invalid_job");
    assert!(last["message"].as_str().unwrap().contains("lies inside the Hive5 Core state directory"), "{last}");
}

#[tokio::test]
async fn a_transcript_folder_inside_the_state_dir_is_rejected_even_under_scratch() {
    let mut d = TestDaemon::start().await;
    d.crash();
    let claude_dir = d.dir.path().join("claude");
    d.extra_env.push(("CLAUDE_CONFIG_DIR".into(), claude_dir.to_string_lossy().into_owned()));
    d.spawn().await;
    let project = claude_dir.join("projects").join("-planted");
    std::fs::create_dir_all(&project).unwrap();
    let cases = [
        ("2b5a6a51-6f0e-4a4e-9d2b-3c1f2f6b7a10", d.state.join("scratch").join("private")),
        ("3b5a6a51-6f0e-4a4e-9d2b-3c1f2f6b7a10", d.state.join("scratch").join("a1")),
    ];
    for (id, cwd) in &cases {
        std::fs::create_dir_all(cwd).unwrap();
        let line = json!({"type": "user", "cwd": cwd, "timestamp": "2026-11-01T10:00:01.000Z", "message": {"role": "user", "content": "hi"}});
        std::fs::write(project.join(format!("{id}.jsonl")), format!("{line}\n")).unwrap();
    }
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "approvals", "claude_sessions"]})).await;
    recv(&mut ws).await;
    for (id, cwd) in &cases {
        let run = uuid();
        let mut j = job(&run, "Finish", None, "full", server.port);
        j["resumeSessionId"] = json!(id);
        j["cwdSource"] = json!("claude_session");
        send(&mut ws, json!({"t": "run.start", "job": j})).await;
        let msgs = recv_until(&mut ws, |m| (m["t"] == "run.rejected" || m["t"] == "run.accepted") && m["runId"] == run.as_str()).await;
        let last = msgs.last().unwrap();
        assert_eq!(last["t"], "run.rejected", "{} must not start: {last}", cwd.display());
        assert_eq!(last["code"], "invalid_job");
        assert!(last["message"].as_str().unwrap().contains("inside the Hive5 Core state directory"), "{last}");
    }
}

#[tokio::test]
async fn the_runner_reports_the_machine_load_when_the_server_asks_for_it() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let _c = configure(&d, &server, json!({})).await;
    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "host_metrics"]})).await;
    let hello = recv(&mut ws).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("host_metrics")));
    let seen = recv_until(&mut ws, |m| m["t"] == "device.metrics").await;
    let metrics = &seen.last().unwrap()["metrics"];
    assert!(metrics["cpuPercent"].as_f64().is_some_and(|c| (0.0..=100.0).contains(&c)), "{metrics}");
    assert!(metrics["cpuCount"].as_u64().unwrap_or(0) > 0, "{metrics}");
    assert!(metrics["memoryTotal"].as_u64().unwrap_or(0) >= metrics["memoryUsed"].as_u64().unwrap_or(u64::MAX), "{metrics}");
}

fn skill(slug: &str, files: &[(&str, &str)]) -> Value {
    use base64::Engine;
    let files: Vec<Value> =
        files.iter().map(|(path, text)| json!({"path": path, "dataBase64": base64::engine::general_purpose::STANDARD.encode(text)})).collect();
    json!({"slug": slug, "description": format!("About {slug}"), "entry": "SKILL.md", "files": files})
}

fn notes_of(msgs: &[Value]) -> Vec<String> {
    msgs.iter().filter(|m| m["t"] == "run.event" && m["event"]["type"] == "thinking").filter_map(|m| m["event"]["text"].as_str().map(String::from)).collect()
}

fn answer_of(msgs: &[Value]) -> Value {
    let text = msgs.last().unwrap()["result"].as_str().unwrap_or_else(|| panic!("no answer: {msgs:?}"));
    serde_json::from_str(text).unwrap()
}

async fn skills_setup(d: &TestDaemon, server: &Server) -> (Ws, Value, hive5_core::client::Client, std::path::PathBuf) {
    let repo = d.path("shop");
    std::fs::create_dir_all(&repo).unwrap();
    git_in(&repo, &["init", "-q", "-b", "main"]);
    git_in(&repo, &["commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "init"]);
    let c = configure(d, server, json!({"projects": {"p1": repo}})).await;
    let (mut ws, _) = server.accept().await;
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": 2, "features": ["seq", "resume", "approvals", "result_snapshots"]})).await;
    let hello = recv(&mut ws).await;
    (ws, hello, c, repo)
}

#[tokio::test]
async fn skills_reach_the_agent_and_never_the_repository() {
    let d = TestDaemon::start_with(json!({"isolation": {"required": false}, "env": {}})).await;
    let server = Server::new().await;
    let (mut ws, hello, _c, repo) = skills_setup(&d, &server).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("run_skills")));
    let sandboxed = hello["sandbox"]["kind"] != "none";

    let run = uuid();
    let mut j = job(&run, "skill:review", Some("p1"), "full", server.port);
    j["skills"] = json!([skill("review", &[("SKILL.md", "# Review"), ("refs/owasp.md", "A01")]), skill("bad", &[("SKILL.md", "x"), ("../../escape.md", "y")])]);
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done").await;
    let seen = answer_of(&msgs);
    assert_eq!((&seen["listed"], &seen["content"]), (&json!(true), &json!("# Review")));
    assert_eq!(seen["files"], json!(["SKILL.md", "refs/owasp.md"]));
    let refused = if sandboxed { json!(["SKILL.md", "planted"]) } else { json!(["SKILL.md"]) };
    assert_eq!(seen["refused"], refused, "a skill file is never writable, and the sandbox also refuses new files");
    let entry = std::path::PathBuf::from(seen["entry"].as_str().unwrap());
    assert!(entry.starts_with(std::fs::canonicalize(&d.state).unwrap().join("srun")), "{}", entry.display());
    assert!(notes_of(&msgs).contains(&"Skills not available in this run: bad (a file name in it is not allowed).".to_string()), "{msgs:?}");
    assert_eq!(git_in(&repo, &["status", "--porcelain", "--ignored"]), "");
    let snapshot = msgs.iter().find(|m| m["t"] == "run.snapshot").unwrap();
    assert_eq!(git_in(&repo, &["ls-tree", "-r", "--name-only", snapshot["commit"].as_str().unwrap()]), "");
    let folder = entry.parent().unwrap().parent().unwrap().to_path_buf();
    wait_until("the skills go when the session ends", || !folder.exists()).await;

    let resumed = uuid();
    let mut j = job(&resumed, "skill:review", Some("p1"), "full", server.port);
    j["resumeSessionId"] = msgs.last().unwrap()["providerSessionId"].clone();
    j["skills"] = json!([skill("review", &[("SKILL.md", "# Review 2")])]);
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let seen = answer_of(&recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == resumed.as_str()).await);
    assert_eq!(seen["content"], "# Review 2", "a continued conversation reads the files of its own session");

    let none_left = uuid();
    let mut j = job(&none_left, "skill:review", Some("p1"), "full", server.port);
    j["resumeSessionId"] = msgs.last().unwrap()["providerSessionId"].clone();
    j["skills"] = json!([]);
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == none_left.as_str()).await;
    assert_eq!(answer_of(&msgs), json!({"listed": false}));

    let without = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&without, "skill:review", Some("p1"), "full", server.port)})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == without.as_str()).await;
    assert_eq!(answer_of(&msgs), json!({"listed": false}), "a job without skills claims none");
}

#[tokio::test]
async fn skills_are_still_there_when_the_agent_process_starts_again() {
    let mut d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, _, mut c, _repo) = skills_setup(&d, &server).await;
    let run = uuid();
    let mut j = job(&run, "slow:60", Some("p1"), "full", server.port);
    j["skills"] = json!([skill("review", &[("SKILL.md", "# Review")])]);
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    recv_until(&mut ws, |m| m["t"] == "run.accepted").await;
    let list = c.call("session.list", json!({"labels": {"hive.runId": run}})).await.unwrap();
    let sid = list["sessions"][0]["id"].as_str().unwrap().to_string();
    c.call("runner.disable", json!({})).await.unwrap();
    drop((ws, c));
    d.crash();
    d.spawn().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    c.call("session.send", json!({"sessionId": sid, "text": "skill:review"})).await.unwrap();
    let fin = wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &sid)).await;
    let seen: Value = serde_json::from_str(fin["data"]["result"].as_str().unwrap()).unwrap();
    assert_eq!(seen["content"], "# Review", "{}", d.log());
}

#[tokio::test]
async fn codex_gets_the_skills_in_its_instructions_or_in_the_message_that_resumes_a_thread() {
    let fake_codex = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fake_codex.py");
    let d = TestDaemon::start_with(json!({"codexPath": fake_codex})).await;
    let server = Server::new().await;
    let (mut ws, _, _c, _repo) = skills_setup(&d, &server).await;
    for resume in [Value::Null, json!("thr_fake")] {
        let run = uuid();
        let mut j = job(&run, "Hi", Some("p1"), "full", server.port);
        j["provider"] = json!("codex");
        j["resumeSessionId"] = resume;
        j["skills"] = json!([skill("review", &[("SKILL.md", "# Review")])]);
        send(&mut ws, json!({"t": "run.start", "job": j})).await;
        recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == run.as_str()).await;
    }
    let received: Vec<Value> = d.fake_invocations().into_iter().filter_map(|e| e.get("recv").cloned()).collect();
    let of = |method: &str| received.iter().filter(|m| m["method"] == method).map(|m| m["params"].to_string()).collect::<Vec<_>>();
    let (started, resumed, turns) = (of("thread/start"), of("thread/resume"), of("turn/start"));
    assert!(started[0].contains("**review**: About review (instructions: `"), "{started:?}");
    assert!(!turns[0].contains("**review**"), "{turns:?}");
    assert!(!resumed[0].contains("**review**"), "{resumed:?}");
    assert!(turns[1].contains("**review**: About review (instructions: `"), "a resumed conversation keeps its first instructions: {turns:?}");
}
