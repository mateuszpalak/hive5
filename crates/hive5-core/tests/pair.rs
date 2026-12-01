//! `hive5-core pair` with a one-time pairing token (PLQ-506): one POST to
//! `/api/runners/pairing-tokens/redeem` with the token in the Authorization header, the device
//! token stored in `runner.token`, the runner enabled, mappings stored; a rejected token is exit 4.
#![allow(clippy::unwrap_used, clippy::expect_used)] // test helpers outside #[test] fns

use std::io::Write;
use std::process::{Command, Stdio};

use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const GOOD: &str = "hive_rpt_good-token-0123456789abcdefghij";

/// A one-request-at-a-time HTTP server: answers redeem calls, records what it got.
async fn server() -> (String, tokio::task::JoinHandle<Vec<(String, String)>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let handle = tokio::spawn(async move {
        let mut seen = Vec::new();
        while let Ok(Ok((mut sock, _))) = tokio::time::timeout(std::time::Duration::from_secs(10), listener.accept()).await {
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            let (head, body) = loop {
                let n = sock.read(&mut chunk).await.unwrap();
                if n == 0 {
                    break (String::new(), String::new());
                }
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf).to_string();
                if let Some(i) = text.find("\r\n\r\n") {
                    let head = text[..i].to_string();
                    let len = head
                        .lines()
                        .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap()))
                        .unwrap_or(0);
                    if buf.len() >= i + 4 + len {
                        break (head, text[i + 4..i + 4 + len].to_string());
                    }
                }
            };
            if head.is_empty() {
                continue;
            }
            let auth = head.lines().find_map(|l| l.strip_prefix("authorization: ").or_else(|| l.strip_prefix("Authorization: "))).unwrap_or("").to_string();
            let first = head.lines().next().unwrap_or("").to_string();
            seen.push((format!("{first} | {auth}"), body.clone()));
            let ok = first.starts_with("POST /api/runners/pairing-tokens/redeem ") && auth == format!("Bearer {GOOD}");
            let (status, payload) = if ok {
                let name = serde_json::from_str::<Value>(&body).ok().and_then(|v| v["name"].as_str().map(str::to_string)).unwrap_or_default();
                ("201 Created", serde_json::json!({"device": {"id": "11111111-2222-3333-4444-555555555555", "name": format!("{name} (server)")}, "token": "hive_dev_devicetoken"}).to_string())
            } else {
                ("401 Unauthorized", r#"{"error":{"code":"unauthorized"}}"#.to_string())
            };
            let resp =
                format!("HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{payload}", payload.len());
            sock.write_all(resp.as_bytes()).await.unwrap();
            let _ = sock.shutdown().await;
        }
        seen
    });
    (url, handle)
}

fn bin() -> Command {
    let mut c = Command::new(env!("CARGO_BIN_EXE_hive5-core"));
    c.env_remove("HIVE5_PAIRING_TOKEN").env_remove("HIVE5_CORE_SOCKET");
    c
}

#[tokio::test(flavor = "multi_thread")]
async fn pairs_with_a_one_time_token() {
    let (url, handle) = server().await;
    let state = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    let st = state.path().join("core");

    // token on stdin (never in argv), mappings stored after pairing
    let out = tokio::task::spawn_blocking({
        let (url, st, repo) = (url.clone(), st.clone(), repo.path().to_path_buf());
        move || {
            let mut child = bin()
                .args(["--state-dir", st.to_str().unwrap(), "pair", "--server", &url, "--name", "vps-1", "--token-file", "-"])
                .arg("--project")
                .arg(format!("proj-1={}", repo.display()))
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            child.stdin.take().unwrap().write_all(format!("{GOOD}\n").as_bytes()).unwrap();
            child.wait_with_output().unwrap()
        }
    })
    .await
    .unwrap();
    assert!(out.status.success(), "stderr: {}", String::from_utf8_lossy(&out.stderr));
    let printed = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    assert!(printed.contains("Device paired (11111111-2222-3333-4444-555555555555)"), "{printed}");
    assert!(!printed.contains(GOOD), "the pairing token must not be printed");
    assert_eq!(std::fs::read_to_string(st.join("runner.token")).unwrap().trim(), "hive_dev_devicetoken");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(st.join("runner.token")).unwrap().permissions().mode() & 0o777, 0o600);
    }
    let cfg: Value = serde_json::from_str(&std::fs::read_to_string(st.join("runner.json")).unwrap()).unwrap();
    assert_eq!(cfg["server"], url.as_str());
    assert_eq!(cfg["enabled"], true);
    assert_eq!(cfg["deviceId"], "11111111-2222-3333-4444-555555555555");
    assert_eq!(cfg["name"], "vps-1 (server)");
    assert_eq!(cfg["projects"]["proj-1"], repo.path().display().to_string());

    // the same token again (single use on the server: here a wrong one) → exit 4, state kept
    let out = tokio::task::spawn_blocking({
        let (url, st) = (url.clone(), st.clone());
        move || {
            bin()
                .args(["--state-dir", st.to_str().unwrap(), "pair", "--server", &url])
                .env("HIVE5_PAIRING_TOKEN", "hive_rpt_used-token-000000000000000000")
                .output()
                .unwrap()
        }
    })
    .await
    .unwrap();
    assert_eq!(out.status.code(), Some(4), "stderr: {}", String::from_utf8_lossy(&out.stderr));
    assert!(String::from_utf8_lossy(&out.stderr).contains("rejected the pairing token"));
    assert_eq!(std::fs::read_to_string(st.join("runner.token")).unwrap().trim(), "hive_dev_devicetoken");

    // not a pairing token at all: refused locally (exit 1, nothing sent)
    let out = bin().args(["--state-dir", st.to_str().unwrap(), "pair", "--server", &url]).env("HIVE5_PAIRING_TOKEN", "hive_dev_wrong-kind").output().unwrap();
    assert_eq!(out.status.code(), Some(1));

    // `runner --no-start` stores mappings and exits without starting the daemon
    let out =
        bin().args(["--state-dir", st.to_str().unwrap(), "runner", "--no-start", "--repo"]).arg(format!("repo-1={}", repo.path().display())).output().unwrap();
    assert!(out.status.success(), "stderr: {}", String::from_utf8_lossy(&out.stderr));
    let cfg: Value = serde_json::from_str(&std::fs::read_to_string(st.join("runner.json")).unwrap()).unwrap();
    assert_eq!(cfg["repos"]["repo-1"], repo.path().display().to_string());
    assert_eq!(cfg["projects"]["proj-1"], repo.path().display().to_string());

    handle.abort();
}
