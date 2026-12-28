#![cfg(unix)]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::*;
use hive5_core::client::Client;
use hive5_core::error::ErrorReason;
use serde_json::{json, Value};
use std::time::Duration;

fn finished(sid: &str) -> impl FnMut(&Value) -> bool + '_ {
    move |e| is(e, "agent.turn.finished", sid)
}

#[tokio::test]
async fn turn_streams_events_and_finishes() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"prompt": "Hi", "permissionMode": "ask_first", "model": "fake-model"})).await;
    let events = collect_until(&mut c, T, finished(&sid)).await;
    let kinds: Vec<&str> = events.iter().filter(|e| e["sessionId"] == sid.as_str()).map(|e| e["type"].as_str().unwrap()).collect();
    assert_eq!(kinds[0], "session.created");
    assert!(kinds.contains(&"agent.turn.started"));
    assert!(kinds.contains(&"agent.claude_session"));
    let agent_events: Vec<&Value> = events.iter().filter(|e| e["type"] == "agent.event").map(|e| &e["data"]["event"]).collect();
    assert!(agent_events.iter().any(|e| e["type"] == "text_delta"));
    assert!(agent_events.iter().any(|e| e["type"] == "message" && e["text"] == "Echo: Hi"));
    assert!(agent_events.iter().any(|e| e["type"] == "usage" && e["usage"]["inputTokens"] == 10.0));
    let fin = events.last().unwrap();
    assert_eq!(fin["data"]["status"], "succeeded");
    assert_eq!(fin["data"]["result"], "Echo: Hi");
    assert_eq!(fin["data"]["turn"], 1);
    assert!(fin["data"]["claudeSessionId"].is_string());
    let seqs: Vec<u64> = events.iter().map(|e| e["seq"].as_u64().unwrap()).collect();
    assert!(seqs.windows(2).all(|w| w[0] < w[1]));

    let s = wait_event(&mut c, T, |e| is(e, "session.status", &sid) && e["data"]["status"] == "done").await;
    assert_eq!(s["data"]["previous"], "working");
    let got = c.call("session.get", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(got["session"]["agent"]["lastResult"], "Echo: Hi");
    assert_eq!(got["session"]["agent"]["model"], "fake-model");
    assert_eq!(got["session"]["lifecycle"], "running");
    let acked = c.call("session.ack", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(acked["session"]["status"], "idle");

    let inv = d.fake_invocations();
    let argv: Vec<String> = serde_json::from_value(inv[0]["argv"].clone()).unwrap();
    for flag in ["-p", "--verbose", "--include-partial-messages", "--replay-user-messages", "--strict-mcp-config"] {
        assert!(argv.contains(&flag.to_string()), "missing {flag}: {argv:?}");
    }
    let pos = |f: &str| argv.iter().position(|a| a == f).unwrap();
    assert_eq!(argv[pos("--permission-prompt-tool") + 1], "mcp__hive5_core__approve");
    assert_eq!(argv[pos("--model") + 1], "fake-model");
    assert!(argv[pos("--disallowedTools") + 1].contains("AskUserQuestion"));
    assert!(argv[pos("--allowedTools") + 1].contains("Read"));
    assert_eq!(argv[pos("--setting-sources") + 1], "user");
    let env: Vec<String> = serde_json::from_value(inv[0]["env"].clone()).unwrap();
    assert!(env.contains(&"HIVE5_CORE_SESSION_ID".to_string()));
    assert!(env.contains(&"CLAUDE_CODE_ENTRYPOINT".to_string()));
    assert!(!env.iter().any(|k| k == "HIVE5_CORE_LOG"), "daemon-only variables must not leak: {env:?}");

    let r = c.call("session.send", json!({"sessionId": sid, "text": "second"})).await.unwrap();
    assert_eq!(r["turn"], 2);
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "Echo: second");
    assert_eq!(d.fake_invocations().len(), 1);

    let t = c.call("session.read", json!({"sessionId": sid, "format": "transcript"})).await.unwrap();
    let text = t["text"].as_str().unwrap();
    assert!(text.contains("## User\n\nHi") && text.contains("## Claude\n\nEcho: second"), "{text}");
    let page = c.call("session.read", json!({"sessionId": sid, "format": "events", "limit": 3})).await.unwrap();
    assert_eq!(page["events"].as_array().unwrap().len(), 3);
    assert_eq!(page["more"], true);
    let next = c.call("session.read", json!({"sessionId": sid, "format": "events", "fromSeq": page["nextSeq"]})).await.unwrap();
    assert!(next["events"][0]["seq"].as_u64() > page["nextSeq"].as_u64());
}

#[tokio::test]
async fn recorded_fixture_is_mapped() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.event", "agent.turn.finished"]})).await;
    let sid = start_agent(&mut c, &d, json!({"prompt": "fixture", "permissionMode": "full"})).await;
    let events = collect_until(&mut c, T, finished(&sid)).await;
    assert!(events.iter().any(|e| e["data"]["event"]["type"] == "message" && e["data"]["event"]["text"] == "pong"));
    assert!(events.iter().any(|e| e["data"]["event"]["type"] == "rate_limit"));
    assert_eq!(events.last().unwrap()["data"]["status"], "succeeded");
    assert_eq!(events.last().unwrap()["data"]["result"], "pong");
}

#[tokio::test]
async fn steer_queue_and_interrupt() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"prompt": "slow:1.5", "permissionMode": "full"})).await;
    wait_event(&mut c, T, |e| is(e, "agent.event", &sid)).await;
    let r = c.call("session.send", json!({"sessionId": sid, "text": "add something", "mode": "steer"})).await.unwrap();
    assert_eq!(r["turn"], 1);
    assert_eq!(r["queued"], false);
    let r = c.call("session.send", json!({"sessionId": sid, "text": "in order", "mode": "queue"})).await.unwrap();
    assert_eq!(r["queued"], true);
    assert_eq!(r["session"]["agent"]["queued"], 1);
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["turn"], 1);
    assert_eq!(fin["data"]["result"], "Finished (steered: add something)");
    let started = wait_event(&mut c, T, |e| is(e, "agent.turn.started", &sid)).await;
    assert_eq!(started["data"]["turn"], 2);
    assert_eq!(started["data"]["mode"], "queue");
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "Echo: in order");

    c.call("session.send", json!({"sessionId": sid, "text": "slow:20"})).await.unwrap();
    wait_event(&mut c, T, |e| is(e, "agent.event", &sid)).await;
    c.call("session.interrupt", json!({"sessionId": sid})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "cancelled");
    let st = wait_event(&mut c, T, |e| is(e, "session.status", &sid) && e["data"]["status"] == "idle").await;
    assert_eq!(st["data"]["reason"], "interrupted");

    c.call("session.send", json!({"sessionId": sid, "text": "slow:20"})).await.unwrap();
    wait_event(&mut c, T, |e| is(e, "agent.event", &sid)).await;
    let r = c.call("session.send", json!({"sessionId": sid, "text": "instead", "mode": "interrupt"})).await.unwrap();
    assert_eq!(r["queued"], true);
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "cancelled");
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "Echo: instead");
}

#[tokio::test]
async fn steer_after_cli_step_continues_the_turn() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"prompt": "tool:Bash:ls", "permissionMode": "ask_first"})).await;
    let req = wait_event(&mut c, T, |e| is(e, "approval.requested", &sid)).await;
    c.call("session.send", json!({"sessionId": sid, "text": "i jeszcze to"})).await.unwrap();
    c.call("session.approve", json!({"sessionId": sid, "requestId": req["data"]["approval"]["requestId"], "decision": "allow"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["turn"], 1);
    assert_eq!(fin["data"]["status"], "succeeded");
    assert_eq!(fin["data"]["result"], "Echo: i jeszcze to");
    assert_eq!(fin["data"]["usage"]["inputTokens"], 20.0);
}

#[tokio::test]
async fn ask_first_approvals() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"prompt": "tool:Bash:npm test", "permissionMode": "ask_first"})).await;
    let req = wait_event(&mut c, T, |e| is(e, "approval.requested", &sid)).await;
    let a = &req["data"]["approval"];
    assert_eq!(a["title"], "Run command: npm test");
    assert_eq!(a["tool"], "Bash");
    assert_eq!(a["input"]["command"], "npm test");
    assert!(a["toolUseId"].as_str().unwrap().starts_with("toolu_"));
    let blocked = wait_event(&mut c, T, |e| is(e, "session.status", &sid) && e["data"]["status"] == "blocked").await;
    assert_eq!(blocked["data"]["reason"], "Run command: npm test");
    let s = c.call("session.get", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(s["session"]["pendingApprovals"].as_array().unwrap().len(), 1);
    let rid = a["requestId"].as_str().unwrap().to_string();
    c.call(
        "session.approve",
        json!({"sessionId": sid, "requestId": rid, "decision": "allow", "updatedInput": {"command": "npm test -- --ci"}, "decidedBy": "u1"}),
    )
    .await
    .unwrap();
    let resolved = wait_event(&mut c, T, |e| is(e, "approval.resolved", &sid)).await;
    assert_eq!(resolved["data"]["decision"], "allow");
    assert_eq!(resolved["data"]["decidedBy"], "u1");
    let tr = wait_event(&mut c, T, |e| is(e, "agent.event", &sid) && e["data"]["event"]["type"] == "tool_result").await;
    assert!(tr["data"]["event"]["output"].as_str().unwrap().contains("--ci"));
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "allowed");
    let e = rpc_err(c.call("session.approve", json!({"sessionId": sid, "requestId": rid, "decision": "allow"})).await);
    assert_eq!(e.reason, ErrorReason::AlreadyDecided);
    let e = rpc_err(c.call("session.approve", json!({"sessionId": sid, "requestId": "ap_nope", "decision": "allow"})).await);
    assert_eq!(e.reason, ErrorReason::ApprovalNotFound);

    c.call("session.send", json!({"sessionId": sid, "text": "tool:Write:/etc/x"})).await.unwrap();
    let req = wait_event(&mut c, T, |e| is(e, "approval.requested", &sid)).await;
    assert_eq!(req["data"]["approval"]["title"], "Write file /etc/x");
    c.call("session.approve", json!({"sessionId": sid, "requestId": req["data"]["approval"]["requestId"], "decision": "deny", "message": "Not allowed"}))
        .await
        .unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "denied: Not allowed");

    c.call("session.send", json!({"sessionId": sid, "text": "tool:Bash:rm -rf build"})).await.unwrap();
    wait_event(&mut c, T, |e| is(e, "approval.requested", &sid)).await;
    c.call("session.interrupt", json!({"sessionId": sid})).await.unwrap();
    let resolved = wait_event(&mut c, T, |e| is(e, "approval.resolved", &sid)).await;
    assert_eq!(resolved["data"]["decision"], "cancelled");
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "cancelled");
}

#[tokio::test]
async fn permission_modes_full_and_read_only() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.turn.finished", "approval.requested"]})).await;
    let full = start_agent(&mut c, &d, json!({"prompt": "tool:Bash:make", "permissionMode": "full"})).await;
    let fin = wait_event(&mut c, T, |e| e["type"] == "agent.turn.finished" && e["sessionId"] == full.as_str()).await;
    assert_eq!(fin["data"]["result"], "allowed");
    let ro = start_agent(&mut c, &d, json!({"prompt": "tool:Bash:make", "permissionMode": "read_only"})).await;
    let fin = wait_event(&mut c, T, |e| e["type"] == "agent.turn.finished" && e["sessionId"] == ro.as_str()).await;
    assert_eq!(fin["data"]["result"], "denied: Read-only mode");
    let inv = d.fake_invocations();
    let argv: Vec<String> = serde_json::from_value(inv[1]["argv"].clone()).unwrap();
    let dis = &argv[argv.iter().position(|a| a == "--disallowedTools").unwrap() + 1];
    assert!(dis.contains("Bash") && dis.contains("Write"));
    let extra = start_agent(&mut c, &d, json!({"prompt": "tool:Bash:ls", "permissionMode": "ask_first", "allowedTools": ["Bash"]})).await;
    let fin = wait_event(&mut c, T, |e| e["type"] == "agent.turn.finished" && e["sessionId"] == extra.as_str()).await;
    assert_eq!(fin["data"]["result"], "allowed");
}

#[tokio::test]
async fn failed_turn_and_crash_resume() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"prompt": "fail", "permissionMode": "full"})).await;
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "failed");
    assert_eq!(fin["data"]["error"], "boom");
    let st = wait_event(&mut c, T, |e| is(e, "session.status", &sid) && e["data"]["status"] == "error").await;
    assert_eq!(st["data"]["reason"], "boom");

    c.call("session.send", json!({"sessionId": sid, "text": "crash"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "failed");
    let err = fin["data"]["error"].as_str().unwrap();
    assert!(err.contains("unexpectedly (code 3)") && err.contains("crashed on purpose"), "{err}");
    let s = c.call("session.get", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(s["session"]["lifecycle"], "suspended");
    let csid = s["session"]["agent"]["claudeSessionId"].as_str().unwrap().to_string();

    c.call("session.send", json!({"sessionId": sid, "text": "go on"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "succeeded");
    assert!(fin["data"]["result"].as_str().unwrap().starts_with("Echo: go on (resumed after"), "{}", fin["data"]["result"]);
    let inv = d.fake_invocations();
    let argv: Vec<String> = serde_json::from_value(inv.last().unwrap()["argv"].clone()).unwrap();
    assert_eq!(argv[argv.iter().position(|a| a == "--resume").unwrap() + 1], csid);
}

#[tokio::test]
async fn resume_of_a_missing_session_starts_a_new_one() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"prompt": "hello", "permissionMode": "full", "resume": "missing-1"})).await;
    let notice = wait_event(&mut c, T, |e| is(e, "agent.event", &sid) && e["data"]["event"]["type"] == "thinking").await;
    assert!(notice["data"]["event"]["text"].as_str().unwrap().contains("continuing in a new session"), "{notice}");
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "succeeded", "{fin}");
    assert_eq!(fin["data"]["result"], "Echo: hello");
    let fresh = fin["data"]["claudeSessionId"].as_str().unwrap().to_string();
    assert!(!fresh.is_empty() && fresh != "missing-1", "{fresh}");

    let inv = d.fake_invocations();
    let argvs: Vec<Vec<String>> = inv.iter().map(|i| serde_json::from_value(i["argv"].clone()).unwrap()).collect();
    assert_eq!(argvs.len(), 2, "one failed resume, one fresh start: {argvs:?}");
    assert!(argvs[0].windows(2).any(|w| w[0] == "--resume" && w[1] == "missing-1"));
    assert!(!argvs[1].iter().any(|a| a == "--resume"), "{:?}", argvs[1]);

    c.call("session.send", json!({"sessionId": sid, "text": "again"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "succeeded", "{fin}");
    let s = c.call("session.get", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(s["session"]["agent"]["claudeSessionId"], fresh.as_str());
}

async fn start_agent_and_wait_for_early_exit(c: &mut Client, d: &TestDaemon, resume: &str) -> String {
    let sid = start_agent(c, d, json!({"permissionMode": "full", "resume": resume})).await;
    let st = wait_event(c, T, |e| is(e, "session.status", &sid) && e["data"]["status"] == "error").await;
    assert_eq!(st["data"]["lifecycle"], "suspended");
    assert_eq!(d.fake_invocations().len(), 1, "the CLI exited before the first turn");
    sid
}

fn resume_args(d: &TestDaemon) -> Vec<Option<String>> {
    let argvs = d.fake_invocations().into_iter().map(|i| serde_json::from_value::<Vec<String>>(i["argv"].clone()).unwrap());
    argvs.map(|argv| argv.windows(2).find(|w| w[0] == "--resume").map(|w| w[1].clone())).collect()
}

fn new_conversation_notices(events: &[Value]) -> usize {
    events
        .iter()
        .filter(|e| e["type"] == "agent.event" && e["data"]["event"]["text"].as_str().is_some_and(|t| t.contains("continuing in a new session")))
        .count()
}

#[tokio::test]
async fn resume_of_a_missing_session_that_exits_before_the_first_turn_starts_one_new_cli() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent_and_wait_for_early_exit(&mut c, &d, "missing-1").await;

    c.call("session.send", json!({"sessionId": sid, "text": "hello"})).await.unwrap();
    let mut events = collect_until(&mut c, T, finished(&sid)).await;
    let fin = events.last().unwrap().clone();
    assert_eq!(fin["data"]["status"], "succeeded", "{fin}");
    assert_eq!(fin["data"]["result"], "Echo: hello");
    assert_eq!(fin["data"]["turn"], 1);
    let fresh = fin["data"]["claudeSessionId"].as_str().unwrap().to_string();
    assert!(!fresh.is_empty() && fresh != "missing-1", "{fresh}");
    assert_eq!(resume_args(&d), [Some("missing-1".to_string()), None], "one failed resume, one fresh start");
    let started = events.iter().position(|e| is(e, "agent.turn.started", &sid)).unwrap();
    assert_eq!(new_conversation_notices(&events[..started]), 0, "the notice belongs to the turn");

    c.call("session.send", json!({"sessionId": sid, "text": "again"})).await.unwrap();
    events.extend(collect_until(&mut c, T, finished(&sid)).await);
    let fin = events.last().unwrap();
    assert_eq!(fin["data"]["status"], "succeeded", "{fin}");
    assert_eq!(fin["data"]["claudeSessionId"], fresh.as_str());
    assert_eq!(d.fake_invocations().len(), 2, "the new conversation keeps its CLI");
    assert_eq!(new_conversation_notices(&events), 1);
}

#[tokio::test]
async fn another_early_exit_keeps_the_conversation_and_fails_the_turn() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent_and_wait_for_early_exit(&mut c, &d, "logged-out-1").await;

    c.call("session.send", json!({"sessionId": sid, "text": "hello"})).await.unwrap();
    let events = collect_until(&mut c, T, finished(&sid)).await;
    let fin = events.last().unwrap();
    assert_eq!(fin["data"]["status"], "failed", "{fin}");
    assert!(fin["data"]["error"].as_str().unwrap().contains("Please run /login"), "{fin}");
    assert_eq!(fin["data"]["claudeSessionId"], "logged-out-1");
    assert_eq!(resume_args(&d), vec![Some("logged-out-1".to_string()); 2]);
    assert_eq!(new_conversation_notices(&events), 0);
}

#[tokio::test]
async fn idle_timeout_suspends_and_resumes() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"prompt": "a", "permissionMode": "full", "idleTimeoutSec": 1})).await;
    wait_event(&mut c, T, finished(&sid)).await;
    let st = wait_event(&mut c, T, |e| is(e, "session.status", &sid) && e["data"]["lifecycle"] == "suspended").await;
    assert_eq!(st["data"]["status"], "done", "suspending keeps the attention status");
    c.call("session.send", json!({"sessionId": sid, "text": "b"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert!(fin["data"]["result"].as_str().unwrap().contains("resumed after"));
}

#[tokio::test]
async fn daemon_restart_recovers_turns() {
    let mut d = TestDaemon::start().await;
    let (rec, plain, head) = {
        let mut c = d.client().await;
        subscribe(&mut c, json!({})).await;
        let rec = start_agent(&mut c, &d, json!({"prompt": "slow:30", "permissionMode": "full", "recoveryPrompt": "Continue after the restart"})).await;
        let plain = start_agent(&mut c, &d, json!({"prompt": "slow:30", "permissionMode": "full"})).await;
        let (mut seen_rec, mut seen_plain) = (false, false);
        collect_until(&mut c, T, |e| {
            seen_rec |= is(e, "agent.event", &rec);
            seen_plain |= is(e, "agent.event", &plain);
            seen_rec && seen_plain
        })
        .await;
        c.call("session.send", json!({"sessionId": plain, "text": "from the queue", "mode": "queue"})).await.unwrap();
        let st = c.call("server.status", json!({})).await.unwrap();
        assert_eq!(st["sessions"]["working"], 2);
        let head = c.call("events.subscribe", json!({})).await.unwrap()["headSeq"].as_u64().unwrap();
        (rec, plain, head)
    };
    d.crash();
    d.spawn().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({"fromSeq": head})).await;
    let (mut rec_done, mut plain_done) = (false, false);
    let events = collect_until(&mut c, T, |e| {
        rec_done |= is(e, "agent.turn.finished", &rec) && e["data"]["status"] == "succeeded";
        plain_done |= is(e, "session.status", &plain) && e["data"]["status"] == "error";
        rec_done && plain_done
    })
    .await;
    let of = |sid: &str, kinds: &[&str]| -> Vec<Value> {
        events.iter().filter(|e| e["sessionId"] == sid && kinds.iter().any(|k| e["type"] == *k)).cloned().collect()
    };

    let plain_ev = of(&plain, &["agent.turn.finished", "session.status"]);
    let fin = plain_ev.iter().find(|e| e["type"] == "agent.turn.finished").expect("plain: interrupted turn");
    assert!(fin["seq"].as_u64().unwrap() > head);
    assert_eq!(fin["data"]["status"], "interrupted");
    let st = plain_ev.iter().find(|e| e["type"] == "session.status" && e["data"]["status"] == "error").unwrap();
    assert!(st["seq"].as_u64() > fin["seq"].as_u64());
    assert_eq!(st["data"]["reason"], "Interrupted by a hive5-core restart");

    let rec_turns = of(&rec, &["agent.turn.started", "agent.turn.finished"]);
    let summary: Vec<(&Value, &Value)> = rec_turns.iter().map(|e| (&e["type"], e["data"].get("status").unwrap_or_else(|| &e["data"]["mode"]))).collect();
    assert_eq!(rec_turns.len(), 3, "rec: interrupted, recovery start, recovery finish: {summary:?}");
    assert!(rec_turns.iter().all(|e| e["seq"].as_u64().unwrap() > head));
    assert_eq!(rec_turns[0]["type"], "agent.turn.finished");
    assert_eq!(rec_turns[0]["data"]["status"], "interrupted");
    let started = &rec_turns[1];
    assert_eq!(started["type"], "agent.turn.started");
    assert_eq!(started["data"]["mode"], "recovery");
    assert_eq!(started["data"]["input"], "Continue after the restart");
    let fin = &rec_turns[2];
    assert_eq!(fin["type"], "agent.turn.finished");
    assert_eq!(fin["data"]["status"], "succeeded");
    assert!(fin["data"]["result"].as_str().unwrap().contains("resumed after"), "resumed with --resume: {}", fin["data"]["result"]);

    let s = c.call("session.get", json!({"sessionId": plain})).await.unwrap();
    assert_eq!(s["session"]["lifecycle"], "suspended");
    assert_eq!(s["session"]["agent"]["queued"], 1);
    c.call("session.send", json!({"sessionId": plain, "text": "now"})).await.unwrap();
    let fin = wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &plain)).await;
    assert!(fin["data"]["result"].as_str().unwrap().starts_with("Echo: now"));
    let mut trace = vec![];
    let fin = tokio::time::timeout(T, async {
        loop {
            let n = c.next_notification().await.unwrap();
            let e = n["params"]["event"].clone();
            if e["sessionId"] == plain.as_str() {
                trace.push(e.clone());
            }
            if is(&e, "agent.turn.finished", &plain) {
                return e;
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("no queued turn: {trace:#?}\n{}", d.log()));
    assert!(fin["data"]["result"].as_str().unwrap().starts_with("Echo: from the queue"));
}

#[tokio::test]
async fn graceful_stop_suspends_and_restart_resumes() {
    let mut d = TestDaemon::start().await;
    let sid = {
        let mut c = d.client().await;
        subscribe(&mut c, json!({})).await;
        let sid = start_agent(&mut c, &d, json!({"prompt": "slow:1", "permissionMode": "full"})).await;
        c.call("server.stop", json!({"drain": true, "timeoutSec": 20})).await.unwrap();
        let stopping = wait_event(&mut c, T, |e| e["type"] == "server.stopping").await;
        assert_eq!(stopping["data"]["reason"], "stop");
        let fin = wait_event(&mut c, T, finished(&sid)).await;
        assert_eq!(fin["data"]["status"], "succeeded");
        sid
    };
    assert_eq!(d.wait_exit(Duration::from_secs(20)).await, Some(0));
    assert!(!d.socket.exists());
    d.spawn().await;
    let mut c = d.client().await;
    let s = c.call("session.get", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(s["session"]["lifecycle"], "suspended");
    assert_eq!(s["session"]["status"], "done");
    subscribe(&mut c, json!({"sessionIds": [sid]})).await;
    c.call("session.send", json!({"sessionId": sid, "text": "after the restart"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert!(fin["data"]["result"].as_str().unwrap().contains("resumed after 1 turns"), "{}", fin["data"]["result"]);
}

#[tokio::test]
async fn kill_and_remove() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"prompt": "slow:30", "permissionMode": "full"})).await;
    wait_event(&mut c, T, |e| is(e, "agent.event", &sid)).await;
    let r = c.call("session.kill", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(r["session"]["lifecycle"], "exited");
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "cancelled");
    let ex = wait_event(&mut c, T, |e| is(e, "session.exited", &sid)).await;
    assert_eq!(ex["data"]["reason"], "killed");
    let e = rpc_err(c.call("session.send", json!({"sessionId": sid, "text": "x"})).await);
    assert_eq!(e.reason, ErrorReason::SessionExited);
    let l = c.call("session.list", json!({})).await.unwrap();
    assert!(!l["sessions"].as_array().unwrap().iter().any(|s| s["id"] == sid.as_str()));
    let l = c.call("session.list", json!({"includeExited": true})).await.unwrap();
    assert!(l["sessions"].as_array().unwrap().iter().any(|s| s["id"] == sid.as_str()));
    let r = c.call("session.kill", json!({"sessionId": sid, "remove": true})).await.unwrap();
    assert!(r["session"].is_null());
    wait_event(&mut c, T, |e| is(e, "session.removed", &sid)).await;
    assert!(!d.state.join("sessions").join(&sid).exists());
    assert!(!d.state.join("srun").join(&sid).exists(), "the exchange folder goes with the session");
    let e = rpc_err(c.call("session.get", json!({"sessionId": sid})).await);
    assert_eq!(e.reason, ErrorReason::SessionNotFound);
}

#[tokio::test]
async fn start_validation_labels_and_idempotency() {
    let d = TestDaemon::start_with(json!({"maxSessions": 2})).await;
    let mut c = d.client().await;
    let outside = tempfile::tempdir().unwrap();
    let e = rpc_err(c.call("session.start", json!({"kind": "agent", "cwd": outside.path(), "agent": {"permissionMode": "full"}})).await);
    assert_eq!((e.code, e.reason), (-32009, ErrorReason::CwdForbidden));
    let e =
        rpc_err(c.call("session.start", json!({"kind": "agent", "cwd": d.workspace, "env": {"DATABASE_URL": "x"}, "agent": {"permissionMode": "full"}})).await);
    assert_eq!(e.reason, ErrorReason::InvalidEnv);
    let e = rpc_err(c.call("session.start", json!({"kind": "robot", "cwd": d.workspace})).await);
    assert_eq!(e.reason, ErrorReason::InvalidKind);
    let e = rpc_err(
        c.call(
            "session.start",
            json!({"kind": "agent", "cwd": d.workspace, "agent": {"permissionMode": "full", "mcpServers": {"hive5_core": {"type": "stdio", "command": "x"}}}}),
        )
        .await,
    );
    assert_eq!(e.code, -32602);

    let p = json!({"kind": "agent", "cwd": d.workspace, "idempotencyKey": "run-1", "labels": {"hive.runId": "run-1", "hive.source": "server"}, "env": {"GH_TOKEN": "ghp_test"},
        "agent": {"permissionMode": "full", "prompt": "env:GH_TOKEN"}});
    let a = c.call("session.start", p.clone()).await.unwrap();
    assert_eq!(a["created"], true);
    assert!(a["session"]["isolation"]["envKeys"].as_array().unwrap().iter().any(|k| k == "GH_TOKEN"));
    let b = c.call("session.start", p).await.unwrap();
    assert_eq!(b["created"], false);
    assert_eq!(a["session"]["id"], b["session"]["id"]);
    let sid = a["session"]["id"].as_str().unwrap().to_string();
    subscribe(&mut c, json!({"labels": {"hive.source": "server"}, "fromSeq": 0})).await;
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "ghp_test");

    let l = c.call("session.list", json!({"labels": {"hive.runId": "run-1"}})).await.unwrap();
    assert_eq!(l["sessions"].as_array().unwrap().len(), 1);
    let l = c.call("session.list", json!({"labels": {"hive.runId": "other"}})).await.unwrap();
    assert!(l["sessions"].as_array().unwrap().is_empty());
    let u = c.call("session.update", json!({"sessionId": sid, "name": "My agent", "labels": {"hive.runId": null, "x": "y"}})).await.unwrap();
    assert_eq!(u["session"]["name"], "My agent");
    assert!(u["session"]["labels"].get("hive.runId").is_none());
    assert_eq!(u["session"]["labels"]["x"], "y");

    c.call("session.start", json!({"kind": "agent", "cwd": d.workspace, "agent": {"permissionMode": "full"}})).await.unwrap();
    let e = rpc_err(c.call("session.start", json!({"kind": "agent", "cwd": d.workspace, "agent": {"permissionMode": "full"}})).await);
    assert_eq!(e.reason, ErrorReason::MaxSessions);
}

#[tokio::test]
async fn guard_hooks_keep_the_agent_on_task() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.turn.started", "agent.turn.finished"]})).await;
    let guards = json!({
        "todoContinuation": {"enabled": true, "maxPerPrompt": 3},
        "replyGuard": true,
        "reinject": {"enabled": true, "context": "## Task\nFix the payments\n\n## Acceptance criteria\n- tests green"}
    });
    let sid = start_agent(&mut c, &d, json!({"prompt": "todo:never", "permissionMode": "full", "settingSources": [], "guards": guards})).await;
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "Done (objections: 3)");

    c.call("session.send", json!({"sessionId": sid, "text": "todo:fix"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "Done (objections: 1)");

    c.call("session.send", json!({"sessionId": sid, "text": "silent"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "Reply after a reminder (1)");

    c.call("session.send", json!({"sessionId": sid, "text": "compact"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    let text = fin["data"]["result"].as_str().unwrap();
    assert!(text.contains("Fix the payments") && text.contains("Acceptance criteria") && text.contains("- [x] Step 2"), "{text}");

    let argv: Vec<String> = serde_json::from_value(d.fake_invocations()[0]["argv"].clone()).unwrap();
    let pos = |f: &str| argv.iter().position(|a| a == f).unwrap();
    assert_eq!(argv[pos("--setting-sources") + 1], "");
    let settings: Value = serde_json::from_str(&std::fs::read_to_string(&argv[pos("--settings") + 1]).unwrap()).unwrap();
    assert!(settings["hooks"]["Stop"][0]["hooks"][0]["command"].as_str().unwrap().contains(" hook --config "));

    let other = start_agent(&mut c, &d, json!({"prompt": "Hi", "permissionMode": "full"})).await;
    wait_event(&mut c, T, finished(&other)).await;
    let argv: Vec<String> = serde_json::from_value(d.fake_invocations()[1]["argv"].clone()).unwrap();
    assert!(!argv.contains(&"--settings".to_string()));
}

#[tokio::test]
async fn claude_not_found() {
    let d = TestDaemon::start_with(json!({"claudePath": "/nonexistent/claude"})).await;
    let mut c = d.client().await;
    let e = rpc_err(c.call("session.start", json!({"kind": "agent", "cwd": d.workspace, "agent": {"permissionMode": "full", "prompt": "x"}})).await);
    assert_eq!((e.code, e.reason), (-32005, ErrorReason::ClaudeNotFound));
    assert!(e.message.contains("Claude Code CLI (claude) not found"));
    let l = c.call("session.list", json!({"includeExited": true})).await.unwrap();
    assert!(l["sessions"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn attachments_are_delivered() {
    use base64::Engine;
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.turn.started", "agent.turn.finished"]})).await;
    let file = d.path("notes.txt");
    std::fs::write(&file, "content").unwrap();
    let outside_dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(d.path(".hive/attachments")).unwrap();
    std::os::unix::fs::symlink(outside_dir.path(), d.path(".hive/attachments/1")).unwrap();
    let png = base64::engine::general_purpose::STANDARD.encode([0x89u8, b'P', b'N', b'G']);
    let sid = start_agent(
        &mut c,
        &d,
        json!({"prompt": "Read this", "permissionMode": "full", "attachments": [
            {"name": "notes.txt", "mimeType": "text/plain", "path": file},
            {"name": "a.png", "mimeType": "image/png", "dataBase64": png}
        ]}),
    )
    .await;
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    let result = fin["data"]["result"].as_str().unwrap();
    let saved = d.state.join("srun").join(&sid).join("attachments").join("1").join("notes.txt");
    assert!(result.contains("Attachments:") && result.contains(&saved.display().to_string()), "{result}");
    assert_eq!(std::fs::read_to_string(&saved).unwrap(), "content");
    assert_eq!(std::fs::read_dir(outside_dir.path()).unwrap().count(), 0, "nothing goes through a link planted in the workspace");
    let outside = tempfile::NamedTempFile::new().unwrap();
    let e = rpc_err(
        c.call("session.send", json!({"sessionId": sid, "text": "x", "attachments": [{"name": "x", "mimeType": "text/plain", "path": outside.path()}]})).await,
    );
    assert_eq!(e.reason, ErrorReason::CwdForbidden);
}

#[tokio::test]
async fn bwrap_sandbox_hides_the_host() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let st = c.call("server.status", json!({})).await.unwrap();
    if st["isolation"]["sandbox"] != "bwrap" {
        eprintln!("skipped: bwrap unavailable");
        return;
    }
    let secret = d.dir.path().join("secret.txt");
    std::fs::write(&secret, "x").unwrap();
    std::fs::write(d.path("visible.txt"), "x").unwrap();
    subscribe(&mut c, json!({"types": ["agent.turn.finished"]})).await;
    let r = c
        .call("session.start", json!({"kind": "agent", "cwd": d.workspace, "isolation": {"sandbox": "bwrap", "required": true}, "agent": {"permissionMode": "ask_first", "prompt": format!("exists:{}", secret.display())}}))
        .await
        .unwrap();
    assert_eq!(r["session"]["isolation"]["sandbox"], "bwrap");
    let sid = r["session"]["id"].as_str().unwrap().to_string();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "no", "files outside the workspace are invisible");
    c.call("session.send", json!({"sessionId": sid, "text": format!("exists:{}", d.path("visible.txt").display())})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "yes");
    c.call("session.send", json!({"sessionId": sid, "text": "tool:Bash:make"})).await.unwrap();
    let mut c2 = d.client().await;
    subscribe(&mut c2, json!({"types": ["approval.requested"], "fromSeq": 0})).await;
    let req = wait_event(&mut c2, T, |e| e["sessionId"] == sid.as_str()).await;
    c2.call("session.approve", json!({"sessionId": sid, "requestId": req["data"]["approval"]["requestId"], "decision": "allow"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "allowed");
}

#[tokio::test]
async fn a_bwrap_agent_cannot_touch_its_session_store_or_other_sessions() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let st = c.call("server.status", json!({})).await.unwrap();
    if st["isolation"]["sandbox"] != "bwrap" {
        eprintln!("skipped: bwrap unavailable");
        return;
    }
    subscribe(&mut c, json!({"types": ["agent.turn.finished"]})).await;
    let body = json!({"kind": "agent", "cwd": d.workspace, "isolation": {"sandbox": "bwrap", "required": true}, "agent": {"permissionMode": "full"}});
    let other = c.call("session.start", body.clone()).await.unwrap()["session"]["id"].as_str().unwrap().to_string();
    let sid = c.call("session.start", body).await.unwrap()["session"]["id"].as_str().unwrap().to_string();
    let mut ask = async |text: String| {
        c.call("session.send", json!({"sessionId": sid, "text": text})).await.unwrap();
        wait_event(&mut c, T, finished(&sid)).await["data"]["result"].as_str().unwrap().to_string()
    };
    let store = d.state.join("sessions").join(&sid);
    let exchange = d.state.join("srun").join(&sid);
    assert!(store.join("session.json").exists() && exchange.join("mcp.json").exists());
    assert_eq!(ask(format!("trywrite:{}", store.join("session.json").display())).await, "refused");
    assert_eq!(ask(format!("trywrite:{}", exchange.join("mcp.json").display())).await, "refused", "the exchange folder is read-only");
    assert_eq!(ask(format!("trylink:{} /etc/passwd", exchange.join("planted").display())).await, "refused");
    assert_eq!(ask(format!("exists:{}", exchange.join("mcp.json").display())).await, "yes");
    assert_eq!(ask(format!("exists:{}", d.state.join("srun").join(&other).display())).await, "no", "other sessions are invisible");
    assert_eq!(ask(format!("exists:{}", d.state.join("sessions").display())).await, "no");
    assert!(!exchange.join("planted").exists());
}

#[tokio::test]
async fn an_agent_without_a_dropped_uid_exchanges_files_outside_its_session_store() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.turn.finished"]})).await;
    let sid = start_agent(&mut c, &d, json!({"prompt": "hi", "permissionMode": "full"})).await;
    wait_event(&mut c, T, finished(&sid)).await;
    let exchange = d.state.join("srun").join(&sid);
    let store = d.state.join("sessions").join(&sid);
    for f in ["mcp.json", "claude.ndjson"] {
        assert!(exchange.join(f).exists(), "{f} is in the exchange folder");
        assert!(!store.join(f).exists(), "{f} is not in the session store");
    }
    let argv = d.fake_invocations().into_iter().find_map(|e| e.get("argv").cloned()).unwrap();
    let mcp = argv.as_array().unwrap().windows(2).find(|w| w[0] == "--mcp-config").map(|w| w[1].as_str().unwrap().to_string()).unwrap();
    assert_eq!(std::path::Path::new(&mcp), exchange.join("mcp.json"));
}

#[tokio::test]
async fn real_claude_trivial_prompt() {
    if std::env::var("HIVE5_CORE_REAL_CLAUDE").ok().as_deref() != Some("1") {
        eprintln!("skipped (set HIVE5_CORE_REAL_CLAUDE=1)");
        return;
    }
    let claude = std::env::var("HIVE5_CORE_REAL_CLAUDE_PATH").unwrap_or_else(|_| "claude".into());
    let d = TestDaemon::start_with(json!({"claudePath": claude, "env": {}})).await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let model = std::env::var("HIVE5_CORE_REAL_CLAUDE_MODEL").unwrap_or_else(|_| "haiku".into());
    let sid = start_agent(&mut c, &d, json!({"prompt": "Reply with exactly the word: pong", "permissionMode": "read_only", "model": model})).await;
    let events = collect_until(&mut c, Duration::from_secs(120), finished(&sid)).await;
    let fin = events.last().unwrap();
    assert_eq!(fin["data"]["status"], "succeeded", "{fin}");
    assert!(fin["data"]["result"].as_str().unwrap().to_lowercase().contains("pong"));
    assert!(fin["data"]["claudeSessionId"].is_string());
    assert!(events.iter().any(|e| e["type"] == "agent.event" && e["data"]["event"]["type"] == "usage"));

    let sid = start_agent(&mut c, &d, json!({"prompt": "Use the Bash tool to run exactly: echo hive5-core-ok > hive-ok.txt, then reply with the single word done.", "permissionMode": "ask_first", "model": std::env::var("HIVE5_CORE_REAL_CLAUDE_MODEL").unwrap_or_else(|_| "haiku".into())})).await;
    let mut asked = false;
    let fin = loop {
        let ev = wait_event(&mut c, Duration::from_secs(120), |e| {
            e["sessionId"] == sid.as_str() && (e["type"] == "approval.requested" || e["type"] == "agent.turn.finished")
        })
        .await;
        if ev["type"] == "approval.requested" {
            asked = true;
            c.call("session.approve", json!({"sessionId": sid, "requestId": ev["data"]["approval"]["requestId"], "decision": "allow"})).await.unwrap();
        } else {
            break ev;
        }
    };
    assert!(asked, "the real CLI should ask for Bash in ask_first");
    assert_eq!(fin["data"]["status"], "succeeded", "{fin}");
    assert_eq!(std::fs::read_to_string(d.path("hive-ok.txt")).unwrap().trim(), "hive5-core-ok");
}

struct OutsideFiles {
    folder: tempfile::TempDir,
    file: std::path::PathBuf,
}

fn outside_files(d: &TestDaemon) -> OutsideFiles {
    let folder = tempfile::tempdir().unwrap();
    let file = std::fs::canonicalize(folder.path()).unwrap().join("private.txt");
    std::fs::write(&file, "private").unwrap();
    std::os::unix::fs::symlink(&file, d.path("link.txt")).unwrap();
    std::os::unix::fs::symlink(folder.path(), d.path("linked")).unwrap();
    std::fs::write(d.path("inside.txt"), "x").unwrap();
    OutsideFiles { folder, file }
}

#[tokio::test]
async fn without_a_sandbox_reading_outside_the_working_directory_asks() {
    let d = TestDaemon::start().await;
    let outside = outside_files(&d);
    let folder = outside.file.parent().unwrap().to_path_buf();
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.turn.finished", "approval.requested"]})).await;
    let sid = start_agent(&mut c, &d, json!({"prompt": format!("tool:Read:{}", d.path("inside.txt").display()), "permissionMode": "ask_first"})).await;
    let first = wait_event(&mut c, T, |e| e["sessionId"] == sid.as_str()).await;
    assert_eq!((&first["type"], &first["data"]["result"]), (&json!("agent.turn.finished"), &json!("allowed")), "inside there is no question");

    let climbing = format!("{}/../../../../../..{}", d.workspace.display(), outside.file.display());
    let cases = [
        ("Read", outside.file.display().to_string(), "file_path", &outside.file),
        ("Read", climbing, "file_path", &outside.file),
        ("Read", d.path("link.txt").display().to_string(), "file_path", &outside.file),
        ("Read", d.path("linked/private.txt").display().to_string(), "file_path", &outside.file),
        ("Grep", folder.display().to_string(), "path", &folder),
        ("Grep", d.path("linked").display().to_string(), "path", &folder),
        ("Glob", folder.display().to_string(), "path", &folder),
    ];
    for (tool, path, key, real) in cases {
        c.call("session.send", json!({"sessionId": sid, "text": format!("tool:{tool}:{path}")})).await.unwrap();
        let asked = wait_event(&mut c, T, |e| e["sessionId"] == sid.as_str()).await;
        assert_eq!(asked["type"], "approval.requested", "{tool} {path}");
        let approval = &asked["data"]["approval"];
        assert_eq!((&approval["tool"], &approval["input"][key]), (&json!(tool), &json!(real)), "the person sees where {path} leads");
        c.call("session.approve", json!({"sessionId": sid, "requestId": approval["requestId"], "decision": "deny", "message": "No"})).await.unwrap();
        let fin = wait_event(&mut c, T, finished(&sid)).await;
        assert_eq!(fin["data"]["result"], "denied: No");
    }

    for (mode, answer) in [("read_only", "denied: Read-only mode: this path is outside the working directory of the run"), ("full", "allowed")] {
        let sid = start_agent(&mut c, &d, json!({"prompt": format!("tool:Read:{}", outside.file.display()), "permissionMode": mode})).await;
        let next = wait_event(&mut c, T, |e| e["sessionId"] == sid.as_str()).await;
        assert_eq!((&next["type"], &next["data"]["result"]), (&json!("agent.turn.finished"), &json!(answer)), "{mode}");
    }
    drop(outside.folder);
}

#[tokio::test]
async fn without_a_sandbox_an_agent_reads_its_own_folders_without_a_question() {
    use base64::Engine;
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.turn.finished", "approval.requested"]})).await;
    let own_skill = d.home().join(".claude/skills/mine/ref.md");
    std::fs::create_dir_all(own_skill.parent().unwrap()).unwrap();
    std::fs::write(&own_skill, "x").unwrap();
    let notes = base64::engine::general_purpose::STANDARD.encode("notes");
    let sid = start_agent(
        &mut c,
        &d,
        json!({"prompt": "Hi", "permissionMode": "ask_first", "attachments": [{"name": "notes.txt", "mimeType": "text/plain", "dataBase64": notes}]}),
    )
    .await;
    wait_event(&mut c, T, finished(&sid)).await;
    let attachment = d.state.join("srun").join(&sid).join("attachments/1/notes.txt");
    assert!(attachment.is_file());
    for path in [&attachment, &own_skill] {
        c.call("session.send", json!({"sessionId": sid, "text": format!("tool:Read:{}", path.display())})).await.unwrap();
        let next = wait_event(&mut c, T, |e| e["sessionId"] == sid.as_str()).await;
        assert_eq!((&next["type"], &next["data"]["result"]), (&json!("agent.turn.finished"), &json!("allowed")), "{}", path.display());
    }

    let conversation = c.call("session.get", json!({"sessionId": sid})).await.unwrap()["session"]["agent"]["claudeSessionId"].clone();
    let read_attachment = format!("tool:Read:{}", attachment.display());
    let continued = start_agent(&mut c, &d, json!({"prompt": read_attachment, "permissionMode": "ask_first", "resume": conversation})).await;
    let next = wait_event(&mut c, T, |e| e["sessionId"] == continued.as_str()).await;
    assert_eq!(next["data"]["result"], "allowed", "a continued conversation still has its attachments");

    let stranger = start_agent(&mut c, &d, json!({"prompt": read_attachment, "permissionMode": "ask_first"})).await;
    let next = wait_event(&mut c, T, |e| e["sessionId"] == stranger.as_str()).await;
    assert_eq!(next["type"], "approval.requested", "another conversation's attachments are not its own");
    let run_token = d.state.join("srun").join(&sid).join("mcp.json");
    c.call("session.send", json!({"sessionId": sid, "text": format!("tool:Read:{}", run_token.display())})).await.unwrap();
    let next = wait_event(&mut c, T, |e| e["sessionId"] == sid.as_str()).await;
    assert_eq!(next["type"], "approval.requested", "the rest of the exchange folder is not");
}

#[tokio::test]
async fn with_a_sandbox_reading_tools_ask_nothing_new() {
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    if c.call("server.status", json!({})).await.unwrap()["isolation"]["sandbox"] != "bwrap" {
        eprintln!("skipped: bwrap unavailable");
        return;
    }
    subscribe(&mut c, json!({"types": ["agent.turn.finished", "approval.requested"]})).await;
    let agent = json!({"permissionMode": "ask_first", "prompt": "tool:Read:/usr/lib/os-release"});
    let r = c.call("session.start", json!({"kind": "agent", "cwd": d.workspace, "isolation": {"sandbox": "bwrap", "required": true}, "agent": agent})).await;
    let sid = r.unwrap()["session"]["id"].as_str().unwrap().to_string();
    let next = wait_event(&mut c, T, |e| e["sessionId"] == sid.as_str()).await;
    assert_eq!((&next["type"], &next["data"]["result"]), (&json!("agent.turn.finished"), &json!("allowed")));
}

#[tokio::test]
async fn a_file_named_with_an_at_sign_in_a_message_is_not_read_by_the_cli() {
    let d = TestDaemon::start().await;
    let outside = outside_files(&d);
    std::fs::write(d.path("with space.txt"), "x").unwrap();
    std::fs::write(d.path("alice"), "x").unwrap();
    std::fs::write(d.home().join("note.txt"), "x").unwrap();
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.turn.finished"]})).await;
    let texts = [
        "see @inside.txt".to_string(),
        "see @\"with space.txt\"".to_string(),
        format!("see @{}", outside.file.display()),
        "see @link.txt".to_string(),
        "see @linked/private.txt".to_string(),
        "see @~/note.txt".to_string(),
        format!("<task_description>\n@{}\n</task_description>", outside.file.display()),
        "mail bob@example.com, thanks @alice, `@inside.txt`, @types/node".to_string(),
    ];
    let request_env = json!({"CLAUDE_CODE_DISABLE_FILE_MENTIONS": "0"});
    let started = c
        .call("session.start", json!({"kind": "agent", "cwd": d.workspace, "env": request_env, "agent": {"permissionMode": "ask_first", "prompt": "Hi"}}))
        .await
        .unwrap();
    let sid = started["session"]["id"].as_str().unwrap().to_string();
    wait_event(&mut c, T, finished(&sid)).await;
    for text in texts {
        c.call("session.send", json!({"sessionId": sid, "text": text})).await.unwrap();
        let fin = wait_event(&mut c, T, finished(&sid)).await;
        assert_eq!(fin["data"]["result"], format!("Echo: {text}"), "the text reaches the CLI unchanged and nothing is added");
    }
}

#[tokio::test]
async fn a_session_from_before_the_update_does_not_read_named_files_either() {
    let mut d = TestDaemon::start().await;
    let outside = outside_files(&d);
    let sid = {
        let mut c = d.client().await;
        subscribe(&mut c, json!({"types": ["agent.turn.finished"]})).await;
        let sid = start_agent(&mut c, &d, json!({"prompt": "Hi", "permissionMode": "ask_first"})).await;
        wait_event(&mut c, T, finished(&sid)).await;
        sid
    };
    d.crash();
    let saved = d.state.join("sessions").join(&sid).join("session.json");
    let mut file: Value = serde_json::from_slice(&std::fs::read(&saved).unwrap()).unwrap();
    assert!(file["private"]["env"].as_object_mut().unwrap().remove("CLAUDE_CODE_DISABLE_FILE_MENTIONS").is_some());
    std::fs::write(&saved, serde_json::to_vec(&file).unwrap()).unwrap();
    d.spawn().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.turn.finished"]})).await;
    let text = format!("see @{}", outside.file.display());
    c.call("session.send", json!({"sessionId": sid, "text": text})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    let result = fin["data"]["result"].as_str().unwrap();
    assert!(result.starts_with(&format!("Echo: {text}")) && !result.contains("[file "), "{result}");
}
