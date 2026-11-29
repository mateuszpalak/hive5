#![cfg(unix)] // daemon end-to-end tests use unix sockets and a POSIX fake CLI
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]
//! Codex agent sessions end to end (PLQ-427, docs/HIVE5-CORE.md §6.7): daemon binary + a scripted
//! fake `codex app-server` (tests/fake_codex.py): text, usage, rate limits, approvals through
//! `session.approve`, interrupt, crash, resume fallback.

mod common;

use common::*;
use serde_json::{json, Value};

fn fake_codex() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fake_codex.py")
}

async fn daemon() -> TestDaemon {
    TestDaemon::start_with(json!({"codexPath": fake_codex()})).await
}

fn finished(sid: &str) -> impl FnMut(&Value) -> bool + '_ {
    move |e| is(e, "agent.turn.finished", sid)
}

fn agent_events<'a>(events: &'a [Value], sid: &str) -> Vec<&'a Value> {
    events.iter().filter(|e| e["type"] == "agent.event" && e["sessionId"] == sid).map(|e| &e["data"]["event"]).collect()
}

#[tokio::test]
async fn codex_turn_streams_text_usage_and_limits() {
    let d = daemon().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(
        &mut c,
        &d,
        json!({"provider": "codex", "prompt": "Cześć", "permissionMode": "ask_first", "model": "sonnet", "systemPrompt": "Jesteś agentem Hive5."}),
    )
    .await;
    let events = collect_until(&mut c, T, finished(&sid)).await;
    let evs = agent_events(&events, &sid);
    assert!(evs.iter().any(|e| e["type"] == "text_delta"));
    assert!(evs.iter().any(|e| e["type"] == "message" && e["text"] == "Codex: Cześć"));
    assert!(evs.iter().any(|e| e["type"] == "usage" && e["usage"]["inputTokens"] == 1200.0));
    let rl = evs.iter().find(|e| e["type"] == "rate_limit").expect("rate limit");
    assert_eq!(rl["limits"]["provider"], "codex");
    assert_eq!(rl["limits"]["windows"][0]["usedPercent"], 12.0);
    assert!(rl["limits"]["windows"][1]["usedPercent"].is_null(), "unknown stays unknown");
    let fin = events.last().unwrap();
    assert_eq!(fin["data"]["status"], "succeeded");
    assert_eq!(fin["data"]["result"], "Codex: Cześć");
    assert_eq!(fin["data"]["claudeSessionId"], "thr_fake", "the Codex thread is the provider session id");
    let got = c.call("session.get", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(got["session"]["agent"]["provider"], "codex");

    // app-server spawned with Hive5's safety overrides, a clean env, the thread with the policy
    let inv = d.fake_invocations();
    let argv: Vec<String> = serde_json::from_value(inv[0]["argv"].clone()).unwrap();
    assert_eq!(&argv[..3], &["app-server", "--listen", "stdio://"]);
    assert!(argv.contains(&"features.hooks=false".to_string()));
    let env: Vec<String> = serde_json::from_value(inv[0]["env"].clone()).unwrap();
    assert!(!env.iter().any(|k| k == "HIVE5_CORE_LOG"), "daemon-only variables must not leak: {env:?}");
    let recv: Vec<&Value> = inv.iter().filter_map(|e| e.get("recv")).collect();
    let start = recv.iter().find(|m| m["method"] == "thread/start").unwrap();
    assert_eq!(start["params"]["approvalPolicy"], "untrusted");
    assert_eq!(start["params"]["sandbox"], "workspace-write");
    assert_eq!(start["params"]["developerInstructions"], "Jesteś agentem Hive5.");
    assert!(start["params"].get("model").is_none(), "a Claude model id is not passed to Codex");
    let turn = recv.iter().find(|m| m["method"] == "turn/start").unwrap();
    assert_eq!(turn["params"]["sandboxPolicy"]["networkAccess"], false);

    // the next turn reuses the process and the thread
    c.call("session.send", json!({"sessionId": sid, "text": "druga"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "Codex: druga");
    assert_eq!(d.fake_invocations().iter().filter(|e| e.get("argv").is_some()).count(), 1);
}

#[tokio::test]
async fn codex_command_waits_for_a_human_approval() {
    let d = daemon().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"provider": "codex", "prompt": "approve please", "permissionMode": "ask_first"})).await;
    let req = wait_event(&mut c, T, |e| is(e, "approval.requested", &sid)).await;
    let approval = &req["data"]["approval"];
    assert_eq!(approval["tool"], "Bash");
    assert_eq!(approval["title"], "Uruchomienie polecenia: rm -rf build");
    let s = c.call("session.get", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(s["session"]["status"], "blocked");
    c.call("session.approve", json!({"sessionId": sid, "requestId": approval["requestId"], "decision": "deny", "message": "nie"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "Nie dostałem zgody.");
    let answer = d
        .fake_invocations()
        .into_iter()
        .filter_map(|e| e.get("recv").cloned())
        .find(|m| m.get("method").is_none() && m["result"].get("decision").is_some())
        .unwrap();
    assert_eq!(answer["result"]["decision"], "decline");

    // allowed → accept
    c.call("session.send", json!({"sessionId": sid, "text": "approve again"})).await.unwrap();
    let req = wait_event(&mut c, T, |e| is(e, "approval.requested", &sid)).await;
    c.call("session.approve", json!({"sessionId": sid, "requestId": req["data"]["approval"]["requestId"], "decision": "allow"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "Zrobione.");
}

#[tokio::test]
async fn codex_read_only_denies_without_asking() {
    let d = daemon().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"provider": "codex", "prompt": "approve x", "permissionMode": "read_only"})).await;
    let events = collect_until(&mut c, T, finished(&sid)).await;
    assert!(!events.iter().any(|e| e["type"] == "approval.requested"));
    assert_eq!(events.last().unwrap()["data"]["result"], "Nie dostałem zgody.");
}

#[tokio::test]
async fn codex_interrupt_failure_and_crash() {
    let d = daemon().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"provider": "codex", "prompt": "interrupt me"})).await;
    wait_event(&mut c, T, |e| is(e, "agent.event", &sid) && e["data"]["event"]["type"] == "message").await;
    c.call("session.interrupt", json!({"sessionId": sid})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "cancelled");

    c.call("session.send", json!({"sessionId": sid, "text": "fail now"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "failed");
    assert!(fin["data"]["error"].as_str().unwrap().starts_with("Limit planu Codex"));

    c.call("session.send", json!({"sessionId": sid, "text": "crash now"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "failed");
    let err = fin["data"]["error"].as_str().unwrap();
    assert!(err.contains("Proces Codex zakończył się nieoczekiwanie (kod 3)") && err.contains("fake codex crashed"), "{err}");

    // the next message respawns app-server and resumes the thread
    c.call("session.send", json!({"sessionId": sid, "text": "po awarii"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "Codex: po awarii");
    let recv: Vec<Value> = d.fake_invocations().into_iter().filter_map(|e| e.get("recv").cloned()).collect();
    assert!(recv.iter().any(|m| m["method"] == "thread/resume" && m["params"]["threadId"] == "thr_fake"));
}

#[tokio::test]
async fn codex_resume_of_a_missing_thread_starts_a_new_one_and_bad_providers_are_refused() {
    let d = daemon().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"provider": "codex", "prompt": "hej", "resume": "thr_gone"})).await;
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "succeeded");
    assert_eq!(fin["data"]["claudeSessionId"], "thr_fake");

    let e = c.call("session.start", json!({"kind": "agent", "cwd": d.workspace, "agent": {"provider": "gemini", "prompt": "x"}})).await.unwrap_err();
    let msg = format!("{e:?}");
    assert!(msg.contains("InvalidProvider"), "{msg}");
    // the server routes Codex agents to the daemon only when it announces the provider
    assert!(c.hello["features"].as_array().unwrap().iter().any(|f| f == "codex"), "{}", c.hello);
}
