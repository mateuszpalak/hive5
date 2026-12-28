#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::http::HeaderMap;
use tokio_tungstenite::tungstenite::Message;

use super::*;

pub type Ws = tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>;

pub struct Server {
    pub listener: TcpListener,
    pub port: u16,
}

impl Server {
    pub async fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        Self { listener, port }
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub async fn accept(&self) -> (Ws, String) {
        let (ws, headers) = self.accept_at("/ws/runner").await;
        (ws, headers.get("authorization").map(|h| h.to_str().unwrap().to_string()).unwrap_or_default())
    }

    pub async fn accept_at(&self, path: &str) -> (Ws, HeaderMap) {
        let (tcp, _) = tokio::time::timeout(Duration::from_secs(20), self.listener.accept()).await.expect("runner connects").unwrap();
        let mut headers = HeaderMap::new();
        let ws = tokio_tungstenite::accept_hdr_async(tcp, |req: &Request, resp: Response| {
            assert_eq!(req.uri().path(), path);
            headers = req.headers().clone();
            Ok(resp)
        })
        .await
        .unwrap();
        (ws, headers)
    }
}

pub async fn send(ws: &mut Ws, v: Value) {
    ws.send(Message::Text(v.to_string().into())).await.unwrap();
}

pub async fn recv(ws: &mut Ws) -> Value {
    recv_within(ws, T).await
}

pub async fn recv_within(ws: &mut Ws, limit: std::time::Duration) -> Value {
    loop {
        let m = tokio::time::timeout(limit, ws.next()).await.expect("message from runner").expect("open").unwrap();
        if let Message::Text(t) = m {
            let v: Value = serde_json::from_str(&t).unwrap();
            if v["t"] == "ping" {
                continue;
            }
            return v;
        }
    }
}

pub async fn recv_until(ws: &mut Ws, mut pred: impl FnMut(&Value) -> bool) -> Vec<Value> {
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

pub fn job(run_id: &str, prompt: &str, project: Option<&str>, mode: &str, port: u16) -> Value {
    json!({
        "runId": run_id, "agentId": "a1", "orgId": "o1", "actingUserId": "u1", "prompt": prompt, "systemPrompt": "You are a test",
        "provider": "claude", "model": null, "permissionMode": mode, "projectId": project, "taskId": null, "resumeSessionId": null,
        "project": project.map(|p| json!({"id": p, "name": "Repository", "slug": "repo", "githubRepo": null, "defaultBranch": "main"})),
        "workspace": if project.is_some() { "task_worktree" } else { "none" },
        "mcp": {"url": format!("http://127.0.0.1:{port}/mcp/run"), "token": "hive_run_abc", "expiresAt": "2030-01-01T00:00:00.000Z"},
        "idempotencyKey": format!("key-{run_id}"),
    })
}

pub fn uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub async fn configure(d: &TestDaemon, server: &Server, extra: Value) -> hive5_core::client::Client {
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

pub async fn handshake(server: &Server, protocol: u32) -> (Ws, Value) {
    let (mut ws, auth) = server.accept().await;
    assert_eq!(auth, "Bearer hive_dev_test");
    send(&mut ws, json!({"t": "hello", "deviceId": "dev-1", "protocol": protocol, "features": ["seq", "resume", "approvals"]})).await;
    let hello = recv(&mut ws).await;
    assert_eq!(hello["t"], "hello");
    (ws, hello)
}
