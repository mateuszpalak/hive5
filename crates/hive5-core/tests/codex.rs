#![cfg(unix)]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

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
        json!({"provider": "codex", "prompt": "Hi", "permissionMode": "ask_first", "model": "sonnet", "systemPrompt": "You are a Hive5 agent."}),
    )
    .await;
    let events = collect_until(&mut c, T, finished(&sid)).await;
    let evs = agent_events(&events, &sid);
    assert!(evs.iter().any(|e| e["type"] == "text_delta"));
    assert!(evs.iter().any(|e| e["type"] == "message" && e["text"] == "Codex: Hi"));
    assert!(evs.iter().any(|e| e["type"] == "usage" && e["usage"]["inputTokens"] == 1200.0));
    let rl = evs.iter().find(|e| e["type"] == "rate_limit").expect("rate limit");
    assert_eq!(rl["limits"]["provider"], "codex");
    assert_eq!(rl["limits"]["windows"][0]["usedPercent"], 12.0);
    assert!(rl["limits"]["windows"][1]["usedPercent"].is_null(), "unknown stays unknown");
    let fin = events.last().unwrap();
    assert_eq!(fin["data"]["status"], "succeeded");
    assert_eq!(fin["data"]["result"], "Codex: Hi");
    assert_eq!(fin["data"]["claudeSessionId"], "thr_fake", "the Codex thread is the provider session id");
    let got = c.call("session.get", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(got["session"]["agent"]["provider"], "codex");

    let inv = d.fake_invocations();
    let argv: Vec<String> = serde_json::from_value(inv[0]["argv"].clone()).unwrap();
    assert_eq!(&argv[..3], &["app-server", "--listen", "stdio://"]);
    assert!(argv.contains(&"features.hooks=false".to_string()));
    let env: Vec<String> = serde_json::from_value(inv[0]["env"].clone()).unwrap();
    assert!(!env.iter().any(|k| k == "HIVE5_CORE_LOG"), "daemon-only variables must not leak: {env:?}");
    let recv: Vec<&Value> = inv.iter().filter_map(|e| e.get("recv")).collect();
    let start = recv.iter().find(|m| m["method"] == "thread/start").unwrap();
    assert_eq!(start["params"]["approvalPolicy"], "untrusted");
    assert!(start["params"].get("sandbox").is_none(), "the permission profile takes the place of the sandbox mode");
    let profile = format!("hive5_{sid}");
    assert_eq!(start["params"]["config"]["default_permissions"], profile);
    assert_eq!(start["params"]["config"][format!("permissions.{profile}.filesystem")][d.workspace.to_str().unwrap()], "write");
    assert_eq!(start["params"]["developerInstructions"], "You are a Hive5 agent.");
    assert!(start["params"].get("model").is_none(), "a Claude model id is not passed to Codex");
    let turn = recv.iter().find(|m| m["method"] == "turn/start").unwrap();
    assert!(turn["params"].get("sandboxPolicy").is_none(), "a sandbox policy would replace the profile");

    c.call("session.send", json!({"sessionId": sid, "text": "second"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "Codex: second");
    assert_eq!(d.fake_invocations().iter().filter(|e| e.get("argv").is_some()).count(), 1);
}

#[tokio::test]
async fn codex_gets_images_from_the_daemons_attachment_folder() {
    use base64::Engine;
    let d = daemon().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let outside = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(d.path(".hive/attachments/1")).unwrap();
    std::os::unix::fs::symlink(outside.path().join("victim.png"), d.path(".hive/attachments/1/obraz-0.png")).unwrap();
    let png = base64::engine::general_purpose::STANDARD.encode([0x89u8, b'P', b'N', b'G']);
    let sid = start_agent(
        &mut c,
        &d,
        json!({"provider": "codex", "prompt": "Look", "permissionMode": "full", "attachments": [{"name": "a.png", "mimeType": "image/png", "dataBase64": png}]}),
    )
    .await;
    wait_event(&mut c, T, finished(&sid)).await;
    let inv = d.fake_invocations();
    let turn = inv.iter().filter_map(|e| e.get("recv")).find(|m| m["method"] == "turn/start").unwrap();
    let image = turn["params"]["input"].as_array().unwrap().iter().find(|i| i["type"] == "localImage").expect("the image reaches Codex");
    let path = std::path::PathBuf::from(image["path"].as_str().unwrap());
    assert_eq!(path, d.state.join("srun").join(&sid).join("attachments").join("1").join("image-0.png"));
    assert_eq!(std::fs::read(&path).unwrap(), [0x89u8, b'P', b'N', b'G']);
    assert!(!outside.path().join("victim.png").exists(), "nothing goes through a link planted in the workspace");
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
    assert_eq!(approval["title"], "Run command: rm -rf build");
    let s = c.call("session.get", json!({"sessionId": sid})).await.unwrap();
    assert_eq!(s["session"]["status"], "blocked");
    c.call("session.approve", json!({"sessionId": sid, "requestId": approval["requestId"], "decision": "deny", "message": "no"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "I did not get approval.");
    let answer = d
        .fake_invocations()
        .into_iter()
        .filter_map(|e| e.get("recv").cloned())
        .find(|m| m.get("method").is_none() && m["result"].get("decision").is_some())
        .unwrap();
    assert_eq!(answer["result"]["decision"], "decline");

    c.call("session.send", json!({"sessionId": sid, "text": "approve again"})).await.unwrap();
    let req = wait_event(&mut c, T, |e| is(e, "approval.requested", &sid)).await;
    c.call("session.approve", json!({"sessionId": sid, "requestId": req["data"]["approval"]["requestId"], "decision": "allow"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "Done.");
}

#[tokio::test]
async fn codex_read_only_denies_without_asking() {
    let d = daemon().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let sid = start_agent(&mut c, &d, json!({"provider": "codex", "prompt": "approve x", "permissionMode": "read_only"})).await;
    let events = collect_until(&mut c, T, finished(&sid)).await;
    assert!(!events.iter().any(|e| e["type"] == "approval.requested"));
    assert_eq!(events.last().unwrap()["data"]["result"], "I did not get approval.");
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
    assert!(fin["data"]["error"].as_str().unwrap().starts_with("The Codex plan limit"));

    c.call("session.send", json!({"sessionId": sid, "text": "crash now"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "failed");
    let err = fin["data"]["error"].as_str().unwrap();
    assert!(err.contains("The Codex process exited unexpectedly (code 3)") && err.contains("fake codex crashed"), "{err}");

    c.call("session.send", json!({"sessionId": sid, "text": "after the crash"})).await.unwrap();
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["result"], "Codex: after the crash");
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
    assert!(c.hello["features"].as_array().unwrap().iter().any(|f| f == "codex"), "{}", c.hello);
}

async fn ask_to_read(c: &mut hive5_core::client::Client, sid: &str, path: &std::path::Path) -> String {
    c.call("session.send", json!({"sessionId": sid, "text": format!("read {}", path.display())})).await.unwrap();
    let fin = wait_event(c, T, finished(sid)).await;
    fin["data"]["result"].as_str().unwrap_or_default().to_string()
}

#[tokio::test]
async fn without_a_sandbox_codex_reads_inside_the_run_and_nothing_outside_or_behind_a_link() {
    let d = daemon().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let outside = d.home().join("private.txt");
    std::fs::write(&outside, "private").unwrap();
    std::fs::write(d.path("own.txt"), "own").unwrap();
    std::os::unix::fs::symlink(&outside, d.path("link.txt")).unwrap();
    for mode in ["ask_first", "read_only"] {
        let note = {
            use base64::Engine;
            base64::engine::general_purpose::STANDARD.encode("attached")
        };
        let sid = start_agent(
            &mut c,
            &d,
            json!({"provider": "codex", "prompt": "Hi", "permissionMode": mode, "attachments": [{"name": "note.txt", "mimeType": "text/plain", "dataBase64": note}]}),
        )
        .await;
        wait_event(&mut c, T, finished(&sid)).await;
        assert_eq!(ask_to_read(&mut c, &sid, &d.path("own.txt")).await, "own", "{mode}");
        let attached = std::fs::read_dir(d.state.join("srun").join(&sid).join("attachments/1")).unwrap().next().unwrap().unwrap().path();
        assert_eq!(ask_to_read(&mut c, &sid, &attached).await, "attached", "{mode}");
        assert_eq!(ask_to_read(&mut c, &sid, &outside).await, "not found", "{mode}");
        assert_eq!(ask_to_read(&mut c, &sid, &d.path("link.txt")).await, "not found", "{mode}");
        assert_eq!(ask_to_read(&mut c, &sid, &d.state.join("config.json")).await, "not found", "{mode}");
    }
    let sid = start_agent(&mut c, &d, json!({"provider": "codex", "prompt": "Hi", "permissionMode": "full"})).await;
    wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(ask_to_read(&mut c, &sid, &outside).await, "private", "full access is not limited");
}

#[tokio::test]
async fn a_codex_that_ignores_the_read_limits_is_stopped_before_its_first_turn() {
    let d = daemon().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    std::fs::write(d.path("old-codex"), "").unwrap();
    let sid = start_agent(&mut c, &d, json!({"provider": "codex", "prompt": "Hi", "permissionMode": "read_only"})).await;
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "failed");
    assert!(fin["data"]["error"].as_str().unwrap().contains("Update Codex on this device"), "{fin}");
    assert!(!d.fake_invocations().iter().any(|e| e["recv"]["method"] == "turn/start"));

    let sid = start_agent(&mut c, &d, json!({"provider": "codex", "prompt": "Hi", "permissionMode": "full"})).await;
    let fin = wait_event(&mut c, T, finished(&sid)).await;
    assert_eq!(fin["data"]["status"], "succeeded", "full access needs no read limits");
}

#[tokio::test]
async fn where_codex_cannot_sandbox_itself_the_thread_starts_limited_and_without_the_project_doc() {
    let d = daemon().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    std::fs::write(d.path("no-own-sandbox"), "").unwrap();
    let sid = start_agent(&mut c, &d, json!({"provider": "codex", "prompt": "Hi", "permissionMode": "ask_first", "resume": "thr_old"})).await;
    let events = collect_until(&mut c, T, finished(&sid)).await;
    let fin = events.last().unwrap();
    assert_eq!((&fin["data"]["status"], &fin["data"]["claudeSessionId"]), (&json!("succeeded"), &json!("thr_old")), "the conversation is kept");
    let notices = agent_events(&events, &sid);
    assert!(notices.iter().any(|e| e["type"] == "thinking" && e["text"].as_str().unwrap().contains("without the project's AGENTS.md")));
}
