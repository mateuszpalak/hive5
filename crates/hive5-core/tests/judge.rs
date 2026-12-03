#![cfg(unix)] // daemon end-to-end tests use unix sockets and a POSIX fake CLI
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)] // test helpers outside #[test] fns
//! Judge jobs (§10.7, PLQ-571): `judge.run` against the real daemon binary and the fake CLI.

mod common;

use std::time::Duration;

use common::*;
use hive5_core::client::ClientError;
use hive5_core::error::ErrorReason;
use serde_json::{json, Value};

fn rpc_err(e: ClientError) -> hive5_core::error::RpcError {
    match e {
        ClientError::Rpc(e) => e,
        other => panic!("expected an RPC error, got {other}"),
    }
}

#[tokio::test]
async fn one_tool_less_turn_without_a_workspace() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let r = c
        .call("judge.run", json!({"provider": "claude", "model": "claude-haiku-4-5", "system": "You score agents.", "prompt": "reply:{\"a1\":{\"score\":8,\"reason\":\"fits\"}}"}))
        .await
        .unwrap();
    assert_eq!(r["text"], "{\"a1\":{\"score\":8,\"reason\":\"fits\"}}");
    assert_eq!(r["model"], "claude-haiku-4-5");
    assert_eq!(r["truncated"], false);
    assert!(r["durationMs"].is_u64());

    // the CLI got no tools, no MCP server, the system prompt as a file, one turn
    let inv = d.fake_invocations();
    let last = inv.last().unwrap();
    let argv: Vec<String> = serde_json::from_value(last["argv"].clone()).unwrap();
    let pos = |f: &str| argv.iter().position(|a| a == f).unwrap_or_else(|| panic!("missing {f}: {argv:?}"));
    assert_eq!(argv[pos("--tools") + 1], "");
    assert_eq!(argv[pos("--max-turns") + 1], "1");
    assert_eq!(argv[pos("--model") + 1], "claude-haiku-4-5");
    assert!(argv.contains(&"--strict-mcp-config".to_string()));
    assert!(!argv.contains(&"--permission-prompt-tool".to_string()), "{argv:?}");
    assert!(!argv.contains(&"--resume".to_string()));
    let mcp = &argv[pos("--mcp-config") + 1];
    assert!(mcp.starts_with(d.state.join("judge").to_str().unwrap()), "{mcp}");
    // the scratch folder (cwd) is not a workspace and is gone afterwards
    let cwd = last["cwd"].as_str().unwrap();
    assert!(cwd.starts_with(std::fs::canonicalize(d.state.join("judge")).unwrap().to_str().unwrap()), "{cwd}");
    assert!(!std::path::Path::new(cwd).exists());
    // §9.2: a clean environment
    let env: Vec<String> = serde_json::from_value(last["env"].clone()).unwrap();
    assert!(env.contains(&"CLAUDE_CODE_ENTRYPOINT".to_string()));
    assert!(!env.iter().any(|k| k == "HIVE5_CORE_LOG" || k == "HIVE5_CORE_CGROUP"), "{env:?}");
    // no session was created
    let list = c.call("session.list", json!({})).await.unwrap();
    assert_eq!(list["sessions"], json!([]));
}

#[tokio::test]
async fn bounds_errors_and_timeout() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let e = rpc_err(c.call("judge.run", json!({"provider": "codex", "system": "s", "prompt": "x"})).await.unwrap_err());
    assert_eq!(e.reason, ErrorReason::InvalidProvider);
    let e = rpc_err(c.call("judge.run", json!({"system": "s", "prompt": "x".repeat(200_001)})).await.unwrap_err());
    assert_eq!(e.reason, ErrorReason::InvalidParams);
    let e = rpc_err(c.call("judge.run", json!({"system": "s", "prompt": "x", "model": "--dangerously-skip-permissions"})).await.unwrap_err());
    assert_eq!(e.reason, ErrorReason::InvalidParams);

    // a failed turn carries the CLI's error (the server maps "limit" / "login" texts)
    let e = rpc_err(c.call("judge.run", json!({"system": "s", "prompt": "fail"})).await.unwrap_err());
    assert_eq!(e.reason, ErrorReason::SpawnError);
    assert!(e.message.contains("boom"), "{}", e.message);

    // the timeout kills the CLI and answers right away
    let started = std::time::Instant::now();
    let e = rpc_err(c.call("judge.run", json!({"system": "s", "prompt": "slow:20", "timeoutMs": 1000})).await.unwrap_err());
    assert_eq!(e.reason, ErrorReason::Timeout);
    assert!(started.elapsed() < Duration::from_secs(10));
    let judge_dir = d.state.join("judge");
    let left: Vec<Value> = std::fs::read_dir(&judge_dir).map(|r| r.filter_map(Result::ok).map(|e| json!(e.path())).collect()).unwrap_or_default();
    assert!(left.is_empty(), "{left:?}");
}

#[tokio::test]
async fn a_long_answer_is_cut() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    // the fake CLI turns `\n` into newlines; 120 000 characters of answer
    let prompt = format!("reply:{}", "y".repeat(120_000));
    let r = c.call("judge.run", json!({"system": "s", "prompt": prompt})).await.unwrap();
    assert_eq!(r["truncated"], true);
    assert_eq!(r["text"].as_str().unwrap().chars().count(), 100_000);
}
