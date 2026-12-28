#![cfg(unix)]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::time::Duration;

use common::server::*;
use common::*;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_tungstenite::tungstenite::Message;

const REPO: &str = "8b0a7a52-6d8e-4f0f-9d5c-3f6f6f1f0a11";
const SERVE: &str = "exec python3 -m http.server --bind 127.0.0.1 $PORT";

async fn ready_run(d: &TestDaemon, server: &Server) -> (Ws, String) {
    configure(d, server, json!({})).await;
    std::fs::write(d.path("repo/index.html"), "the app").unwrap();
    let script = "rm -rf .git && git init -q && git add . && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qm init";
    assert!(std::process::Command::new("sh").args(["-c", script]).current_dir(d.path("repo")).status().unwrap().success());
    let (mut ws, hello) = handshake(server, 2).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("preview")), "{hello}");
    let run = uuid();
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let mut j = job(&run, "slow:60", Some("p1"), "full", server.port);
    j["environment"] = json!({"repoId": REPO, "setup": null, "start": SERVE, "port": port, "healthPath": "/", "variables": []});
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    recv_until(&mut ws, |m| m["t"] == "run.environment" && m["environment"]["state"] == "ready").await;
    (ws, run)
}

async fn answer(ws: &mut Ws, t: &str) -> Value {
    recv_until(ws, |m| m["t"] == t).await.pop().unwrap()
}

async fn open(ws: &mut Ws, run: &str, expires_in_ms: u64) -> String {
    let preview = uuid();
    send(ws, json!({"t": "preview.open", "previewId": preview, "runId": run, "expiresInMs": expires_in_ms})).await;
    let opened = answer(ws, "preview.opened").await;
    assert_eq!(opened["previewId"], preview.as_str());
    assert!(opened["appPort"].as_u64().unwrap() > 0);
    preview
}

async fn connect(ws: &mut Ws, server: &Server, preview: &str) -> Ws {
    let connection = uuid();
    send(ws, json!({"t": "preview.connect", "previewId": preview, "connectionId": connection})).await;
    let (data, headers) = server.accept_at("/ws/runner/preview").await;
    assert_eq!(headers.get("authorization").unwrap(), "Bearer hive_dev_test");
    assert_eq!(headers.get("x-hive5-preview-connection").unwrap(), connection.as_str());
    data
}

async fn read_to_end(data: &mut Ws) -> String {
    let mut out = Vec::new();
    while let Ok(Some(Ok(message))) = tokio::time::timeout(Duration::from_secs(10), data.next()).await {
        if let Message::Binary(bytes) = message {
            out.extend_from_slice(&bytes);
        }
    }
    String::from_utf8(out).unwrap()
}

async fn ends(data: &mut Ws) {
    let closed = async { while let Some(Ok(_)) = data.next().await {} };
    tokio::time::timeout(Duration::from_secs(10), closed).await.expect("the connection ends");
}

#[tokio::test]
async fn a_connection_reaches_only_the_application_of_the_run() {
    let (d, server) = (TestDaemon::start().await, Server::new().await);
    let (mut ws, run) = ready_run(&d, &server).await;
    let other = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let other_port = other.local_addr().unwrap().port();
    let preview = uuid();
    let ask = json!({"t": "preview.open", "previewId": preview, "runId": run, "expiresInMs": 60_000, "port": other_port, "devicePort": other_port, "host": "10.0.0.1"});
    send(&mut ws, ask).await;
    answer(&mut ws, "preview.opened").await;
    let mut data = connect(&mut ws, &server, &preview).await;
    let request = format!("GET http://127.0.0.1:{other_port}/index.html HTTP/1.0\r\nHost: 127.0.0.1:{other_port}\r\n\r\n");
    data.send(Message::Binary(request.into_bytes().into())).await.unwrap();
    read_to_end(&mut data).await;
    let mut data = connect(&mut ws, &server, &preview).await;
    data.send(Message::Binary(b"GET /index.html HTTP/1.0\r\n\r\n".to_vec().into())).await.unwrap();
    assert!(read_to_end(&mut data).await.ends_with("the app"));
    assert!(tokio::time::timeout(Duration::from_millis(200), other.accept()).await.is_err(), "nothing reached the other port");
}

#[tokio::test]
async fn closing_the_preview_and_the_end_of_the_run_cut_open_connections() {
    let (d, server) = (TestDaemon::start().await, Server::new().await);
    let (mut ws, run) = ready_run(&d, &server).await;

    let closed = open(&mut ws, &run, 60_000).await;
    let mut data = connect(&mut ws, &server, &closed).await;
    send(&mut ws, json!({"t": "preview.close", "previewId": closed})).await;
    ends(&mut data).await;
    send(&mut ws, json!({"t": "preview.connect", "previewId": closed, "connectionId": uuid()})).await;
    assert_eq!(answer(&mut ws, "preview.refused").await["previewId"], closed.as_str());

    let expired = open(&mut ws, &run, 500).await;
    let mut data = connect(&mut ws, &server, &expired).await;
    assert_eq!(answer(&mut ws, "preview.closed").await, json!({"t": "preview.closed", "previewId": expired, "reason": "expired"}));
    ends(&mut data).await;

    let ended = open(&mut ws, &run, 60_000).await;
    let mut data = connect(&mut ws, &server, &ended).await;
    send(&mut ws, json!({"t": "run.interrupt", "runId": run, "reason": "test"})).await;
    assert_eq!(answer(&mut ws, "preview.closed").await, json!({"t": "preview.closed", "previewId": ended, "reason": "app_ended"}));
    ends(&mut data).await;

    send(&mut ws, json!({"t": "preview.open", "previewId": uuid(), "runId": run, "expiresInMs": 60_000})).await;
    assert_eq!(answer(&mut ws, "preview.closed").await["reason"], "not_ready");
    send(&mut ws, json!({"t": "preview.open", "previewId": uuid(), "runId": uuid(), "expiresInMs": 60_000})).await;
    assert_eq!(answer(&mut ws, "preview.closed").await["reason"], "not_ready");
}

#[tokio::test]
async fn losing_the_server_cuts_open_connections_and_a_device_has_few_previews() {
    let (d, server) = (TestDaemon::start().await, Server::new().await);
    let (mut ws, run) = ready_run(&d, &server).await;
    let first = open(&mut ws, &run, 60_000).await;
    open(&mut ws, &run, 60_000).await;
    open(&mut ws, &run, 60_000).await;
    send(&mut ws, json!({"t": "preview.open", "previewId": uuid(), "runId": run, "expiresInMs": 60_000})).await;
    assert_eq!(answer(&mut ws, "preview.closed").await["reason"], "busy");
    let mut data = connect(&mut ws, &server, &first).await;
    drop(ws);
    ends(&mut data).await;
}

#[tokio::test]
async fn a_large_answer_does_not_hold_up_the_connection_of_the_runs() {
    let (d, server) = (TestDaemon::start().await, Server::new().await);
    let (mut ws, run) = ready_run(&d, &server).await;
    std::fs::write(d.path("repo/large.bin"), vec![b'x'; 40 * 1024 * 1024]).unwrap();
    let preview = open(&mut ws, &run, 60_000).await;
    let mut data = connect(&mut ws, &server, &preview).await;
    data.send(Message::Binary(b"GET /large.bin HTTP/1.0\r\n\r\n".to_vec().into())).await.unwrap();
    data.next().await.unwrap().unwrap();
    let started = std::time::Instant::now();
    send(&mut ws, json!({"t": "config.max_runs", "requestId": "r1", "maxConcurrentRuns": 3})).await;
    answer(&mut ws, "config.max_runs.result").await;
    assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
}

#[tokio::test]
async fn a_connection_that_is_not_a_websocket_server_is_refused() {
    let (d, server) = (TestDaemon::start().await, Server::new().await);
    let (mut ws, run) = ready_run(&d, &server).await;
    let preview = open(&mut ws, &run, 60_000).await;
    let connection = uuid();
    send(&mut ws, json!({"t": "preview.connect", "previewId": preview, "connectionId": connection})).await;
    let (mut tcp, _) = server.listener.accept().await.unwrap();
    let mut request = [0; 4096];
    let _ = tcp.read(&mut request).await.unwrap();
    tcp.write_all(b"HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n").await.unwrap();
    assert_eq!(answer(&mut ws, "preview.refused").await["connectionId"], connection.as_str());
}
