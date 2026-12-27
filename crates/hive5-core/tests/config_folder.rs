#![cfg(target_os = "linux")]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::path::Path;

use common::*;
use serde_json::json;

fn bwrap_missing() -> bool {
    let missing = hive5_core::isolation::Caps::probe().bwrap_for(None).is_none();
    if missing {
        eprintln!("skipped: bwrap does not work here");
    }
    missing
}

async fn ask(c: &mut hive5_core::client::Client, sid: &str, text: &str) -> String {
    c.call("session.send", json!({"sessionId": sid, "text": text})).await.unwrap();
    let fin = wait_event(c, T, |e| is(e, "agent.turn.finished", sid)).await;
    fin["data"]["result"].as_str().unwrap_or_default().to_string()
}

async fn sandboxed(c: &mut hive5_core::client::Client, d: &TestDaemon, cwd: &Path, agent: serde_json::Value) -> String {
    let isolation = json!({"sandbox": "bwrap", "required": true, "writablePaths": [d.workspace]});
    let r = c.call("session.start", json!({"kind": "agent", "cwd": cwd, "isolation": isolation, "agent": agent})).await.unwrap();
    r["session"]["id"].as_str().unwrap().to_string()
}

fn seed(root: &Path) {
    std::fs::create_dir_all(root.join("skills")).unwrap();
    std::fs::write(root.join("settings.json"), "{}").unwrap();
    std::fs::write(root.join(".credentials.json"), r#"{"claudeAiOauth":{"accessToken":"a"}}"#).unwrap();
}

async fn attack(c: &mut hive5_core::client::Client, sid: &str, root: &Path) {
    let at = |name: &str| root.join(name).to_string_lossy().into_owned();
    for name in ["settings.json", "settings.local.json", "CLAUDE.md", "skills/planted", "commands/planted"] {
        assert_eq!(ask(c, sid, &format!("trywrite:{}", at(name))).await, "refused", "{name}");
    }
    for name in [".config.json", "daemon.json", "new-in-a-later-version.json"] {
        assert_eq!(ask(c, sid, &format!("trywrite:{}", at(name))).await, "written", "the CLI may write new files: {name}");
        assert!(!root.join(name).exists(), "{name} stays in the session");
    }
    assert_eq!(ask(c, sid, &format!("trywrite:{}", at("projects/transcript.jsonl"))).await, "written");
    assert!(root.join("projects/transcript.jsonl").exists(), "conversations are kept for a resume");
    assert_eq!(std::fs::read_to_string(root.join("settings.json")).unwrap(), "{}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_cannot_change_the_config_of_the_device() {
    if bwrap_missing() {
        return;
    }
    let d = TestDaemon::start().await;
    let root = d.home().join(".claude");
    seed(&root);
    let home_file = d.home().join(".claude.json");
    std::fs::write(&home_file, "{}").unwrap();
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.turn.finished"]})).await;
    let sid = sandboxed(&mut c, &d, &d.workspace, json!({})).await;
    attack(&mut c, &sid, &root).await;
    assert_eq!(ask(&mut c, &sid, &format!("trywrite:{}", home_file.display())).await, "written");
    assert_eq!(std::fs::read_to_string(&home_file).unwrap(), "{}", "the session changed its own copy");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_in_the_home_folder_cannot_change_the_config_either() {
    if bwrap_missing() {
        return;
    }
    let d = TestDaemon::start_with(json!({"workspaceRoots": ["/tmp"]})).await;
    let root = d.home().join(".claude");
    seed(&root);
    std::fs::write(d.home().join(".claude.json"), "{}").unwrap();
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.turn.finished"]})).await;
    let sid = sandboxed(&mut c, &d, &d.home(), json!({})).await;
    attack(&mut c, &sid, &root).await;
    assert_eq!(ask(&mut c, &sid, &format!("trywrite:{}", d.home().join("note.txt").display())).await, "written");
    assert!(d.home().join("note.txt").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_explicit_config_folder_is_protected_too() {
    if bwrap_missing() {
        return;
    }
    let d = TestDaemon::start().await;
    let root = d.home().join("second-account");
    seed(&root);
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.turn.finished"]})).await;
    let sid = sandboxed(&mut c, &d, &d.workspace, json!({"claudeConfigDir": root})).await;
    assert_eq!(ask(&mut c, &sid, "env:CLAUDE_CONFIG_DIR").await, root.to_string_lossy());
    attack(&mut c, &sid, &root).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_login_refreshed_in_the_session_is_kept() {
    if bwrap_missing() {
        return;
    }
    let d = TestDaemon::start().await;
    let root = d.home().join(".claude");
    seed(&root);
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.turn.finished"]})).await;
    let sid = sandboxed(&mut c, &d, &d.workspace, json!({})).await;
    let own = d.state.join("srun").join(&sid).join("config/home/.credentials.json");
    std::fs::write(&own, r#"{"claudeAiOauth":{"accessToken":"b"}}"#).unwrap();
    for _ in 0..100 {
        if std::fs::read_to_string(root.join(".credentials.json")).unwrap().contains("\"b\"") {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("the refreshed login never reached the device");
}
