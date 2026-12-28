#![cfg(unix)]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::io::BufRead;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use common::*;
use hive5_core::client::Client;
use serde_json::{json, Value};

const TURN: Duration = Duration::from_secs(60);
const SECRET: &str = "made-up-secret";

struct Model(Child);

impl Drop for Model {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn scripted_model() -> (Model, u16) {
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fake_responses_api.py");
    let mut child = Command::new(script).stdout(Stdio::piped()).spawn().unwrap();
    let mut line = String::new();
    std::io::BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
    (Model(child), line.trim().parse().unwrap())
}

async fn turn(c: &mut Client, sid: &str, text: &str, decision: &str) -> (String, usize) {
    c.call("session.send", json!({"sessionId": sid, "text": text})).await.unwrap();
    let mut questions = 0;
    loop {
        let e = wait_event(c, TURN, |e| is(e, "approval.requested", sid) || is(e, "agent.turn.finished", sid)).await;
        if e["type"] == "agent.turn.finished" {
            assert_eq!(e["data"]["status"], "succeeded", "{e}");
            return (e["data"]["result"].as_str().unwrap_or_default().to_string(), questions);
        }
        questions += 1;
        let request = &e["data"]["approval"]["requestId"];
        c.call("session.approve", json!({"sessionId": sid, "requestId": request, "decision": decision})).await.unwrap();
    }
}

async fn session(c: &mut Client, d: &TestDaemon, agent: Value) -> (String, String) {
    let sid = start_agent(c, d, agent).await;
    let fin = wait_event(c, TURN, |e| is(e, "agent.turn.finished", &sid)).await;
    assert_eq!(fin["data"]["status"], "succeeded", "{fin}");
    (sid, fin["data"]["claudeSessionId"].as_str().unwrap().to_string())
}

#[tokio::test]
#[ignore = "needs a real Codex CLI: HIVE5_REAL_CODEX=<path to codex>; no account, the model is scripted"]
async fn a_real_codex_reads_outside_its_working_directory_only_after_an_approval() {
    let codex = std::env::var("HIVE5_REAL_CODEX").expect("HIVE5_REAL_CODEX");
    let (_model, port) = scripted_model();
    let d = TestDaemon::start_with(json!({"codexPath": codex})).await;
    let codex_home = d.home().join(".codex");
    std::fs::create_dir_all(codex_home.join("skills/mine")).unwrap();
    std::fs::write(codex_home.join("skills/mine/notes.md"), "cli-skill").unwrap();
    let provider = format!("name = \"scripted\"\nbase_url = \"http://127.0.0.1:{port}/v1\"\nwire_api = \"responses\"\nrequires_openai_auth = false\n");
    let config = format!("sandbox_mode = \"workspace-write\"\nmodel = \"scripted\"\nmodel_provider = \"scripted\"\n[model_providers.scripted]\n{provider}");
    std::fs::write(codex_home.join("config.toml"), config).unwrap();
    let secret = d.home().join("secret.txt");
    std::fs::write(&secret, SECRET).unwrap();
    std::fs::write(d.path("own.txt"), "own-file").unwrap();
    std::os::unix::fs::symlink(&secret, d.path("link.txt")).unwrap();
    let secret = secret.display().to_string();

    let mut c = d.client().await;
    subscribe(&mut c, json!({})).await;
    let mut thread = None;
    for mode in ["ask_first", "read_only"] {
        let (sid, id) = session(&mut c, &d, json!({"provider": "codex", "prompt": "hello", "permissionMode": mode, "resume": thread})).await;
        let own = turn(&mut c, &sid, &format!("run: cat own.txt {}/skills/mine/notes.md", codex_home.display()), "allow").await.0;
        assert!(own.contains("own-file") && own.contains("cli-skill"), "{mode}: {own}");
        for text in
            [format!("run: cat {secret}"), "run: cat link.txt".into(), format!("run: grep -r made-up {}", d.home().display()), format!("image: {secret}")]
        {
            let out = turn(&mut c, &sid, &text, "allow").await.0;
            assert!(!out.contains(SECRET), "{mode}, {text}: {out}");
        }
        let (out, questions) = turn(&mut c, &sid, &format!("escalate: cat {secret}"), "deny").await;
        assert!(!out.contains(SECRET), "{mode}: {out}");
        assert_eq!(questions, usize::from(mode == "ask_first"), "{mode}: {out}");
        let write = turn(&mut c, &sid, &format!("run: echo x > {mode}.txt; f=$(mktemp) && echo temp-works > $f && cat $f"), "allow").await.0;
        assert!(mode == "read_only" || write.contains("temp-works"), "{mode}: {write}");
        assert_eq!(d.path(&format!("{mode}.txt")).exists(), mode == "ask_first", "only an agent that asks may write: {write}");
        thread.get_or_insert(id);
    }

    let (sid, _) = session(&mut c, &d, json!({"provider": "codex", "prompt": "hello", "permissionMode": "ask_first"})).await;
    let (out, questions) = turn(&mut c, &sid, &format!("escalate: cat {secret}"), "allow").await;
    assert!(out.contains(SECRET) && questions == 1, "an approved read outside works: {out}");

    git(&d, &["init", "-q", "main"]);
    git(&d, &["-C", "main", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "first-commit"]);
    git(&d, &["-C", "main", "worktree", "add", "-q", "../wt"]);
    let started = c
        .call("session.start", json!({"kind": "agent", "cwd": d.path("wt"), "agent": {"provider": "codex", "prompt": "hello", "permissionMode": "read_only"}}))
        .await
        .unwrap();
    let sid = started["session"]["id"].as_str().unwrap().to_string();
    wait_event(&mut c, TURN, |e| is(e, "agent.turn.finished", &sid)).await;
    let log = turn(&mut c, &sid, "run: git log --oneline", "deny").await.0;
    assert!(log.contains("first-commit"), "git works in a linked worktree: {log}");
}

fn git(d: &TestDaemon, args: &[&str]) {
    assert!(Command::new("git").args(args).current_dir(&d.workspace).status().unwrap().success(), "git {args:?}");
}
