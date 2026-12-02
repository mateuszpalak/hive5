#![cfg(unix)] // the fake orca CLI is a POSIX shell script
#![allow(clippy::unwrap_used, clippy::expect_used)] // test helpers outside #[test] fns
//! The Orca adapter (docs/HIVE5-CORE.md §17.9, PLQ-544, PLQ-545) against a fake `orca` CLI that
//! answers with output recorded from Orca 1.4.269 (`tests/fixtures/orca/`). The daemon end to end
//! (runner, `device.settings`, `local.read`, `local.attach`) is in `runner.rs`.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use hive5_core::herdr::AttachCommand;
use hive5_core::herdr_live::{LiveEvent, LiveHub, LiveMode};
use hive5_core::workspace::orca::{OrcaEnv, OrcaWorkspace};
use hive5_core::workspace::{orca_live, pass, ExportCandidate, ExternalWorkspace, ImportHub, IntegrationSettings};

fn fake() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fake_orca.sh")
}

/// A launcher for the fake in `mode`, logging every call to `<dir>/calls.log`.
fn launcher(dir: &Path, mode: &str) -> PathBuf {
    let p = dir.join(format!("orca-{mode}"));
    let script = format!("#!/bin/sh\nFAKE_ORCA_MODE={mode} FAKE_ORCA_LOG='{}' exec '{}' \"$@\"\n", dir.join("calls.log").display(), fake().display());
    // written by a child process: an fd of ours open for writing could leak into another test's
    // fork and make exec fail with ETXTBSY ("Text file busy")
    let ok = std::process::Command::new("/bin/sh")
        .args(["-c", "printf '%s' \"$1\" > \"$2\" && chmod 755 \"$2\"", "sh", &script, &p.to_string_lossy()])
        .status()
        .unwrap()
        .success();
    assert!(ok);
    p
}

fn workspace(program: &Path) -> OrcaWorkspace {
    OrcaWorkspace::new(OrcaEnv { configured: Some(program.to_path_buf()), ..OrcaEnv::default() })
}

const IMPORT: IntegrationSettings = IntegrationSettings { export: false, import: true };
const CLAUDE: &str = "orca:local:term_25e1785c-2e01-455a-84a7-60ab1c48f10f";

#[tokio::test]
async fn a_running_orca_is_probed_listed_and_read() {
    let dir = tempfile::tempdir().unwrap();
    let mut w = workspace(&launcher(dir.path(), "up"));
    let out = pass(&mut w, IMPORT, Vec::new).await;
    assert_eq!(out.error, None);
    assert_eq!(w.version().as_deref(), Some("1.4.269"));
    let snap = out.snapshot.unwrap();
    assert!(snap.available);
    let states: Vec<(&str, &str)> = snap.sessions.iter().map(|s| (s.agent.as_deref().unwrap_or(""), s.status.as_str())).collect();
    assert_eq!(states, vec![("claude", "blocked"), ("codex", "done"), ("pi", "unknown")]);
    assert_eq!(out.exported, 0, "the import alone exports nothing");
    assert!(!w.can_export(), "no attach command: no export");

    let text = w.read(CLAUDE, None).await.unwrap();
    assert!(text.starts_with("● I changed the redirect"), "{text}");
    assert!(text.contains("Do you want to run the database migration?"));
    assert!(!text.contains("not sent"), "the composer draft is never part of the screen");
    assert!(w.read("orca:local:--screen", None).await.unwrap_err().contains("Invalid"));

    // the probe is not repeated on every pass while Orca answers
    let _ = pass(&mut w, IMPORT, Vec::new).await;
    let calls = std::fs::read_to_string(dir.path().join("calls.log")).unwrap();
    assert_eq!(calls.lines().filter(|l| *l == "status --json").count(), 1, "{calls}");
}

#[tokio::test]
async fn orca_not_running_or_not_installed_only_means_no_sessions() {
    let dir = tempfile::tempdir().unwrap();
    let mut w = workspace(&launcher(dir.path(), "down"));
    let out = pass(&mut w, IMPORT, Vec::new).await;
    let snap = out.snapshot.unwrap();
    assert!(!snap.available);
    assert!(snap.sessions.is_empty());
    assert_eq!(snap.error.as_deref(), Some("Orca is not running (start the Orca app)"));
    assert_eq!(w.version(), None);
    assert_eq!(w.read(CLAUDE, None).await.unwrap_err(), "Orca is not running (start the Orca app)");
    let calls = std::fs::read_to_string(dir.path().join("calls.log")).unwrap();
    assert!(!calls.contains("agent list"), "no list while the probe says Orca is down: {calls}");

    let mut missing = workspace(&dir.path().join("no-such-orca"));
    let out = pass(&mut missing, IMPORT, Vec::new).await;
    assert!(out.error.unwrap().contains("Orca was not found"));
    assert!(!out.snapshot.unwrap().available);
}

#[tokio::test]
async fn orca_output_is_bounded_and_checked() {
    let dir = tempfile::tempdir().unwrap();
    let mut stale = workspace(&launcher(dir.path(), "stale"));
    let _ = pass(&mut stale, IMPORT, Vec::new).await;
    assert_eq!(stale.read(CLAUDE, None).await.unwrap_err(), "The Orca terminal is gone");

    let mut huge = workspace(&launcher(dir.path(), "huge"));
    let out = pass(&mut huge, IMPORT, Vec::new).await;
    assert!(out.error.unwrap().contains("printed too much"));

    let mut garbage = workspace(&launcher(dir.path(), "garbage"));
    let out = pass(&mut garbage, IMPORT, Vec::new).await;
    assert!(out.error.unwrap().contains("not JSON"));
}

#[tokio::test]
async fn a_read_needs_the_import_on_and_an_id_the_import_found() {
    let dir = tempfile::tempdir().unwrap();
    let program = launcher(dir.path(), "up");
    let env = OrcaEnv { configured: Some(program.clone()), ..OrcaEnv::default() };
    let hub = ImportHub::new("orca");
    let read = |id: &'static str| hive5_core::workspace::orca::read(&hub, env.clone(), id, None);
    assert!(read(CLAUDE).await.unwrap_err().contains("turned off"));
    hub.set_settings(IMPORT);
    assert!(read(CLAUDE).await.unwrap_err().contains("No such Orca session"));
    let mut w = workspace(&program);
    let out = pass(&mut w, IMPORT, Vec::new).await;
    hub.record(out.snapshot, w.version(), out.error);
    assert!(read(CLAUDE).await.unwrap().contains("esc to cancel"));
    assert!(read("orca:local:term_x y").await.unwrap_err().contains("Invalid"));
}

const EXPORT: IntegrationSettings = IntegrationSettings { export: true, import: false };

fn cmd() -> AttachCommand {
    AttachCommand { exe: "/opt/hive 5/hive5-core".into(), socket: "/s/it's.sock".into(), state_dir: "/s".into() }
}

fn cand(id: &str, cwd: &str) -> ExportCandidate {
    ExportCandidate { id: id.into(), name: format!("Agent {id}"), cwd: cwd.into() }
}

fn calls(dir: &Path) -> Vec<String> {
    std::fs::read_to_string(dir.join("calls.log")).unwrap_or_default().lines().map(str::to_string).collect()
}

/// PLQ-545: a Hive5 session opens as a terminal in the Orca worktree that contains its folder,
/// once; a session outside every worktree Orca knows is left out (and not retried every pass).
#[tokio::test]
async fn sessions_are_exported_into_their_worktree_once() {
    let dir = tempfile::tempdir().unwrap();
    let mut w = workspace(&launcher(dir.path(), "up")).with_export(cmd());
    let sessions = vec![
        cand("s_sub", "/home/user/src/shop/src/auth"),
        cand("s_feature", "/home/user/src/shop-feature"),
        cand("s_elsewhere", "/tmp/elsewhere"),
        cand("s_archived", "/home/user/src/old"),
        cand("s_remote", "/home/user/src/remote"),
    ];
    let out = pass(&mut w, EXPORT, || sessions.clone()).await;
    assert_eq!(out.error, None);
    assert_eq!(out.snapshot, None, "the import is off");
    assert_eq!(out.exported, 2);
    assert_eq!(w.outside_count(), 3);
    let creates: Vec<String> = calls(dir.path()).into_iter().filter(|l| l.starts_with("terminal create")).collect();
    assert_eq!(
        creates,
        vec![
            "terminal create --worktree=path:/home/user/src/shop --title=Hive5: Agent s_sub [s_sub] --command=exec '/opt/hive 5/hive5-core' --state-dir '/s' --socket '/s/it'\\''s.sock' attach 's_sub' --control --json",
            "terminal create --worktree=path:/home/user/src/shop-feature --title=Hive5: Agent s_feature [s_feature] --command=exec '/opt/hive 5/hive5-core' --state-dir '/s' --socket '/s/it'\\''s.sock' attach 's_feature' --control --json",
        ]
    );

    // the next pass opens nothing again and does not even ask Orca
    let before = calls(dir.path()).len();
    let out = pass(&mut w, EXPORT, || sessions.clone()).await;
    assert_eq!(out.exported, 2);
    assert_eq!(calls(dir.path()).len(), before, "{:?}", &calls(dir.path())[before..]);

    // an ended session is forgotten (a new one with the same folder would open again)
    let out = pass(&mut w, EXPORT, || vec![sessions[0].clone()]).await;
    assert_eq!(out.exported, 1);
}

/// PLQ-545: after a daemon restart the export finds the terminals it opened before by their title
/// and opens no duplicate; those terminals are never imported as Orca agents.
#[tokio::test]
async fn exported_terminals_are_recognised_after_a_restart_and_not_imported() {
    let dir = tempfile::tempdir().unwrap();
    let mut w = workspace(&launcher(dir.path(), "exported")).with_export(cmd());
    let out = pass(&mut w, IntegrationSettings { export: true, import: true }, || vec![cand("s_restarted", "/home/user/src/shop")]).await;
    assert_eq!(out.error, None);
    assert_eq!(out.exported, 1);
    assert!(!calls(dir.path()).iter().any(|l| l.starts_with("terminal create")), "{:?}", calls(dir.path()));
    let ids: Vec<String> = out.snapshot.unwrap().sessions.into_iter().map(|s| s.id).collect();
    assert!(!ids.iter().any(|i| i.contains("term_e1e36828")), "our own terminal is not an Orca agent: {ids:?}");
    assert_eq!(ids.len(), 3);
}

#[tokio::test]
async fn nothing_is_exported_while_orca_does_not_answer() {
    let dir = tempfile::tempdir().unwrap();
    let mut w = workspace(&launcher(dir.path(), "down")).with_export(cmd());
    let out = pass(&mut w, EXPORT, || panic!("no target: candidates are not even listed")).await;
    assert_eq!(out.error.as_deref(), Some("Orca is not running (start the Orca app)"));
    assert_eq!(calls(dir.path()), vec!["status --json"]);
}

/// PLQ-545 (D38): the live view reads the screen through the CLI and sends a person's keys with
/// `terminal send --text=` (text that starts with `-` stays text).
#[tokio::test]
async fn a_live_view_reads_the_screen_and_sends_keys() {
    let dir = tempfile::tempdir().unwrap();
    let program = launcher(dir.path(), "up");
    let env = OrcaEnv { configured: Some(program.clone()), ..OrcaEnv::default() };
    let hub = ImportHub::new("orca");
    hub.set_settings(IMPORT);
    let mut w = workspace(&program);
    let out = pass(&mut w, IMPORT, Vec::new).await;
    hub.record(out.snapshot, w.version(), out.error);

    let live = Arc::new(LiveHub::default());
    let (view, mut rx) = orca_live::attach(&live, &hub, &env, CLAUDE, LiveMode::Control, "runner").await.unwrap();
    let Some(LiveEvent::Output(first)) = rx.recv().await else { panic!("a first paint") };
    assert!(String::from_utf8_lossy(&first).contains("Do you want to run the database migration?"));
    live.input("runner", &view.attachment_id, b"-n yes".to_vec()).unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !calls(dir.path()).iter().any(|l| l.starts_with("terminal send")) {
        assert!(std::time::Instant::now() < deadline, "no send: {:?}", calls(dir.path()));
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    live.detach("runner", &view.attachment_id).unwrap();
    let sends: Vec<String> = calls(dir.path()).into_iter().filter(|l| l.starts_with("terminal send")).collect();
    assert_eq!(sends, vec!["terminal send --terminal term_25e1785c-2e01-455a-84a7-60ab1c48f10f --text=-n yes --json"]);

    // a terminal Orca no longer knows ends the view as `exited`
    let stale = OrcaEnv { configured: Some(launcher(dir.path(), "stale")), ..OrcaEnv::default() };
    let err = orca_live::attach(&live, &hub, &stale, CLAUDE, LiveMode::Observe, "runner").await.unwrap_err();
    assert!(err.message.contains("gone"), "{}", err.message);
}

/// Against the real Orca app (not run by default, it opens and closes a terminal in your Orca):
/// `HIVE5_REAL_ORCA_WORKTREE=<a worktree Orca knows> cargo test --test orca -- --ignored`.
/// A terminal running `cat` is opened, watched live and typed into through the CLI, then closed.
#[tokio::test]
#[ignore = "needs a running Orca app and HIVE5_REAL_ORCA_WORKTREE"]
async fn real_orca_live_view_round_trip() {
    let Ok(worktree) = std::env::var("HIVE5_REAL_ORCA_WORKTREE") else { return };
    let program = OrcaEnv::from_process(None).locate().expect("the orca CLI");
    let call = |args: Vec<String>| {
        let program = program.clone();
        async move {
            let args: Vec<&str> = args.iter().map(String::as_str).collect();
            hive5_core::workspace::orca::call(&program, &args).await
        }
    };
    let created =
        call(vec!["terminal".into(), "create".into(), format!("--worktree=path:{worktree}"), "--title=Hive5 test (PLQ-545)".into(), "--command=cat".into()])
            .await
            .unwrap();
    let handle = created.pointer("/terminal/handle").and_then(serde_json::Value::as_str).unwrap().to_string();
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    let live = Arc::new(LiveHub::default());
    let id = format!("orca:local:{handle}");
    let result = async {
        let (view, mut rx) = orca_live::attach_to(&live, Arc::new(orca_live::Cli(program.clone())), &id, handle.clone(), LiveMode::Control, "test")
            .await
            .map_err(|e| e.message)?;
        live.input("test", &view.attachment_id, b"-hello-live\r".to_vec()).map_err(|e| e.message)?;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(15);
        loop {
            match tokio::time::timeout_at(deadline, rx.recv()).await {
                Ok(Some(LiveEvent::Output(b))) if String::from_utf8_lossy(&b).matches("-hello-live").count() >= 2 => break Ok(()),
                Ok(Some(_)) => {}
                other => break Err(format!("no echo from cat: {other:?}")),
            }
        }
    }
    .await;
    let _ = call(vec!["terminal".into(), "close".into(), "--terminal".into(), handle, "--tab".into()]).await;
    result.unwrap();
}

// ---- handoff (PLQ-546) ----------------------------------------------------------------------------

use hive5_core::workspace::orca_handoff::{self, CreateRequest};

const WORKTREE: &str = "11111111-1111-4111-8111-111111111111::/home/user/orca/workspaces/shop/hive-12-fix-the-login";
const PANE: &str = "7dcf7e3c-a658-475c-846f-150e5168c063:3d848529-779e-49ff-94c0-db9889a9994e";

#[tokio::test]
async fn a_task_is_handed_over_and_its_result_read_back() {
    let dir = tempfile::tempdir().unwrap();
    let orca = launcher(dir.path(), "up");
    let opts = orca_handoff::options(&orca).await.unwrap();
    assert_eq!(opts["repos"].as_array().unwrap().len(), 1, "only this computer's repositories: {opts}");
    assert_eq!(opts["repos"][0]["remote"], "github.com/acme/shop");
    assert_eq!(opts["agents"][1]["id"], "codex");

    let req = CreateRequest::from_json(&serde_json::json!({
        "repoId": "11111111-1111-4111-8111-111111111111", "name": "HIVE-12 Fix the login", "agent": "claude",
        "prompt": "Fix the login redirect (HIVE-12).", "linearIssue": "PLQ-546"
    }))
    .unwrap();
    let created = orca_handoff::create(&orca, &req).await.unwrap();
    assert_eq!(created["worktreeId"], WORKTREE);
    assert_eq!(created["branch"], "hive-12-fix-the-login");
    assert_eq!(created["paneKey"], PANE);
    assert_eq!(created["linearIssue"], "PLQ-546");

    let status = orca_handoff::status(&orca, WORKTREE, Some(PANE)).await.unwrap();
    assert_eq!(status["state"], "done");
    assert_eq!(status["agent"], "claude");
    let transcript = status["transcript"].as_array().unwrap();
    assert_eq!(transcript.len(), 2, "tool-only entries are left out: {status}");
    let last = transcript[1]["text"].as_str().unwrap();
    assert!(last.starts_with("The redirect is fixed."));
    assert!(!last.contains('\u{1b}'), "no control characters reach the server");

    let calls = std::fs::read_to_string(dir.path().join("calls.log")).unwrap();
    let create = calls.lines().find(|l| l.starts_with("worktree create")).unwrap();
    assert_eq!(
        create,
        "worktree create --repo=id:11111111-1111-4111-8111-111111111111 --name=hive-12-fix-the-login --no-parent --agent=claude --prompt=Fix the login redirect (HIVE-12). --linear-issue=PLQ-546 --json"
    );
    assert!(calls.contains("agent read orca_session_id:6c416138-4e76-449d-8e4f-735a325b327a --limit 40 --json"));
}

#[tokio::test]
async fn a_handoff_refuses_what_orca_does_not_list_and_waits_while_the_agent_works() {
    let dir = tempfile::tempdir().unwrap();
    let orca = launcher(dir.path(), "up");
    let remote =
        CreateRequest::from_json(&serde_json::json!({"repoId": "33333333-3333-4333-8333-333333333333", "name": "x", "agent": "claude", "prompt": "p"}))
            .unwrap();
    assert!(orca_handoff::create(&orca, &remote).await.unwrap_err().contains("does not know this repository"));
    let unknown =
        CreateRequest::from_json(&serde_json::json!({"repoId": "11111111-1111-4111-8111-111111111111", "name": "x", "agent": "gemini", "prompt": "p"}))
            .unwrap();
    assert!(orca_handoff::create(&orca, &unknown).await.unwrap_err().contains("not installed"));
    let calls = std::fs::read_to_string(dir.path().join("calls.log")).unwrap();
    assert!(!calls.contains("worktree create"), "{calls}");
    assert!(orca_handoff::status(&orca, "../x", None).await.is_err());

    let working = launcher(dir.path(), "working");
    let status = orca_handoff::status(&working, WORKTREE, Some(PANE)).await.unwrap();
    assert_eq!(status["state"], "working");
    assert!(status.get("transcript").is_none(), "nothing is read before the agent is done");

    let down = launcher(dir.path(), "down");
    assert_eq!(orca_handoff::options(&down).await.unwrap_err(), "Orca is not running (start the Orca app)");
}

/// PLQ-546 against a real Orca: hand a tiny task to Claude in a throwaway repository Orca knows
/// (`HIVE5_REAL_ORCA_REPO` = its Orca repo id), wait for `done`, read the transcript back, remove
/// the worktree and its branch. Starts a real agent on the developer's own account.
#[tokio::test]
#[ignore = "needs a running Orca app, Claude in Orca and HIVE5_REAL_ORCA_REPO"]
async fn real_orca_handoff_round_trip() {
    let Ok(repo) = std::env::var("HIVE5_REAL_ORCA_REPO") else { return };
    let program = OrcaEnv::from_process(None).locate().expect("the orca CLI");
    let opts = orca_handoff::options(&program).await.unwrap();
    assert!(opts["repos"].as_array().unwrap().iter().any(|r| r["id"] == repo.as_str()), "{opts}");
    let req = CreateRequest::from_json(&serde_json::json!({
        "repoId": repo, "name": "HIVE5-1 handoff test", "agent": "claude",
        "prompt": "Reply with the single word OK and nothing else. Do not use any tools.", "linearIssue": "PLQ-546"
    }))
    .unwrap();
    let created = orca_handoff::create(&program, &req).await.unwrap();
    let worktree = created["worktreeId"].as_str().unwrap().to_string();
    assert_eq!(created["linearIssue"], "PLQ-546");
    let pane = created["paneKey"].as_str().map(str::to_string);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(180);
    let status = loop {
        let s = orca_handoff::status(&program, &worktree, pane.as_deref()).await.unwrap();
        if s["state"] == "done" && s.get("transcript").is_some() {
            break s;
        }
        assert!(std::time::Instant::now() < deadline, "the agent never finished: {s}");
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    };
    let selector = format!("--worktree=id:{worktree}");
    let removed = hive5_core::workspace::orca::call(&program, &["worktree", "rm", &selector, "--force", "--delete-branch"]).await;
    let transcript = status["transcript"].as_array().unwrap();
    assert!(transcript.iter().any(|e| e["role"] == "assistant" && e["text"].as_str().unwrap().contains("OK")), "{status}");
    removed.unwrap();
}
