#![cfg(unix)] // the fake rex CLI is a POSIX shell script
#![allow(clippy::unwrap_used, clippy::expect_used)] // test helpers outside #[test] fns
//! The Rex adapter (docs/HIVE5-CORE.md §17.10, PLQ-547) against a fake `rex` CLI whose answers are
//! SYNTHETIC (`tests/fixtures/rex/`, see `tests/fake_rex.sh`): no real Rex took part. The daemon
//! end to end (runner, `device.settings`, `local.read`, `local.attach`) is in `runner.rs`.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use hive5_core::herdr_live::{LiveEvent, LiveHub, LiveMode, LiveRequest};
use hive5_core::workspace::rex::{self, AttachCommand, RexEnv, RexWorkspace};
use hive5_core::workspace::{pass, ExportCandidate, ExternalWorkspace, ImportHub, IntegrationSettings};

fn fake() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fake_rex.sh")
}

/// A launcher for the fake in `mode`, logging every call to `<dir>/calls.log`, state in `<dir>`.
fn launcher(dir: &Path, mode: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join(format!("rex-{mode}"));
    let script = format!(
        "#!/bin/sh\nFAKE_REX_MODE={mode} FAKE_REX_LOG='{}' FAKE_REX_STATE='{}' exec '{}' \"$@\"\n",
        dir.join("calls.log").display(),
        dir.display(),
        fake().display()
    );
    std::fs::write(&p, script).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    p
}

fn env(program: &Path) -> RexEnv {
    RexEnv { configured: Some(program.to_path_buf()), ..RexEnv::default() }
}

fn cmd() -> AttachCommand {
    AttachCommand { exe: "/opt/hive/hive5-core".into(), socket: "/s/hive5-core.sock".into(), state_dir: "/s".into() }
}

fn calls(dir: &Path) -> String {
    std::fs::read_to_string(dir.join("calls.log")).unwrap_or_default()
}

const IMPORT: IntegrationSettings = IntegrationSettings { export: false, import: true };
const EXPORT: IntegrationSettings = IntegrationSettings { export: true, import: false };
const CLAUDE: &str = "rex:local:01a10d99-0c06-7795-bf67-798ce4c36a33";

#[tokio::test]
async fn a_running_rex_is_probed_listed_and_read() {
    let dir = tempfile::tempdir().unwrap();
    let mut w = RexWorkspace::new(env(&launcher(dir.path(), "up")), None);
    let out = pass(&mut w, IMPORT, Vec::new).await;
    assert_eq!(out.error, None);
    assert_eq!(w.version().as_deref(), Some("0.1.0"));
    let snap = out.snapshot.unwrap();
    assert!(snap.available);
    let found: Vec<(&str, &str, &str)> = snap.sessions.iter().map(|s| (s.pane_id.as_str(), s.agent.as_deref().unwrap_or(""), s.status.as_str())).collect();
    assert_eq!(
        found,
        vec![
            ("01a10d99-0c06-7795-bf67-798ce4c36a33", "claude", "blocked"),
            ("01a10d99-0c06-7795-bf67-798ce4c36a44", "codex", "working"),
            ("01a10d99-0c06-7795-bf67-798ce4c36a88", "pi", "unknown"),
        ],
        "agents only: the shell, cargo and our own exported block are left out"
    );
    let claude = &snap.sessions[0];
    assert_eq!((claude.id.as_str(), claude.source.as_str(), claude.workspace.as_str()), (CLAUDE, "rex", "local"));
    assert_eq!((claude.title.as_deref(), claude.cwd.as_deref()), (Some("Fix the login redirect"), Some("/home/user/src/shop")));
    assert_eq!(claude.herdr_session, None);

    let text = w.read(CLAUDE, Some(3)).await.unwrap();
    assert_eq!(text, "   2. No, and tell Claude what to do differently\n\n   esc to cancel");
    assert!(w.read("rex:local:--help", None).await.unwrap_err().contains("Invalid"));

    // the probe is not repeated on every pass while Rex answers
    let _ = pass(&mut w, IMPORT, Vec::new).await;
    let log = calls(dir.path());
    assert_eq!(log.lines().filter(|l| *l == "server status --json").count(), 1, "{log}");
    for line in log.lines() {
        assert!(
            [
                "server status --json",
                "version --json",
                "block ls -A --json",
                "window ls -A --json",
                "capture -b block:01a10d99-0c06-7795-bf67-798ce4c36a33 --format text --trim"
            ]
            .contains(&line),
            "unexpected rex call: {line}"
        );
    }
}

#[tokio::test]
async fn rex_not_running_or_not_installed_only_means_no_sessions() {
    let dir = tempfile::tempdir().unwrap();
    let mut w = RexWorkspace::new(env(&launcher(dir.path(), "down")), Some(cmd()));
    let out = pass(&mut w, IntegrationSettings { export: true, import: true }, || panic!("no Rex server: nothing to export to")).await;
    let snap = out.snapshot.unwrap();
    assert!(!snap.available && snap.sessions.is_empty());
    assert_eq!(snap.error.as_deref(), Some("Rex is not running (start Rex)"));
    assert_eq!(w.version(), None);
    assert!(!calls(dir.path()).contains("block ls"), "no list while the probe says Rex is down");

    let mut missing = RexWorkspace::new(env(&dir.path().join("no-such-rex")), None);
    let out = pass(&mut missing, IMPORT, Vec::new).await;
    assert!(out.error.unwrap().contains("Rex was not found"));
}

#[tokio::test]
async fn rex_output_is_bounded_and_checked() {
    let dir = tempfile::tempdir().unwrap();
    let mut gone = RexWorkspace::new(env(&launcher(dir.path(), "gone")), None);
    let _ = pass(&mut gone, IMPORT, Vec::new).await;
    assert_eq!(gone.read(CLAUDE, None).await.unwrap_err(), "The Rex block is gone");

    let mut huge = RexWorkspace::new(env(&launcher(dir.path(), "huge")), None);
    let out = pass(&mut huge, IMPORT, Vec::new).await;
    assert!(out.error.unwrap().contains("printed too much"));

    let mut garbage = RexWorkspace::new(env(&launcher(dir.path(), "garbage")), None);
    let out = pass(&mut garbage, IMPORT, Vec::new).await;
    assert!(out.error.unwrap().contains("not JSON"));
}

#[tokio::test]
async fn a_read_needs_the_import_on_and_an_id_the_import_found() {
    let dir = tempfile::tempdir().unwrap();
    let program = launcher(dir.path(), "up");
    let hub = ImportHub::new("rex");
    let read = |id: &'static str| rex::read(&hub, env(&program), id, None);
    assert!(read(CLAUDE).await.unwrap_err().contains("turned off"));
    hub.set_settings(IMPORT);
    assert!(read(CLAUDE).await.unwrap_err().contains("No such Rex session"));
    let mut w = RexWorkspace::new(env(&program), None);
    let out = pass(&mut w, IMPORT, Vec::new).await;
    hub.record(out.snapshot, w.version(), out.error);
    assert!(read(CLAUDE).await.unwrap().contains("esc to cancel"));
    assert!(read("rex:local:a b").await.unwrap_err().contains("Invalid"));
    assert!(!calls(dir.path()).contains("a b"));
}

#[tokio::test]
async fn hive5_sessions_open_once_in_a_rex_session_of_their_own() {
    let dir = tempfile::tempdir().unwrap();
    let program = launcher(dir.path(), "up");
    let cand = |id: &str, name: &str| ExportCandidate { id: id.into(), name: name.into(), cwd: "/repo".into() };
    let mut w = RexWorkspace::new(env(&program), Some(cmd()));
    let out = pass(&mut w, EXPORT, || vec![cand("s_1", "--Fix login"), cand("s_2", "Docs")]).await;
    assert_eq!((out.error, out.exported), (None, 2));
    let log = calls(dir.path());
    let opened: Vec<&str> = log.lines().filter(|l| l.starts_with("new ") || l.starts_with("window new")).collect();
    assert_eq!(
        opened,
        vec![
            "new Hive5 -- /opt/hive/hive5-core --socket /s/hive5-core.sock --state-dir /s attach s_1 --control --json",
            "window new -s session:01a10cf3-2655-7e48-9b9c-43dd6612bef6 --focus=false -c /repo Docs [s_2] -- /opt/hive/hive5-core --socket /s/hive5-core.sock --state-dir /s attach s_2 --control --json",
        ]
    );
    // a second pass opens nothing (a window the person closes stays closed)
    let out = pass(&mut w, EXPORT, || vec![cand("s_1", "Fix login"), cand("s_2", "Docs")]).await;
    assert_eq!(out.exported, 2);
    assert_eq!(calls(dir.path()).lines().filter(|l| l.starts_with("new ") || l.starts_with("window new")).count(), 2);

    // after a daemon restart: the "Hive5" session exists, its `[s_existing]` window counts as shown
    let mut again = RexWorkspace::new(env(&program), Some(cmd()));
    let out = pass(&mut again, EXPORT, || vec![cand("s_existing", "Fix session"), cand("s_3", "New")]).await;
    assert_eq!((out.error, out.exported), (None, 2));
    let log = calls(dir.path());
    assert!(!log.contains("attach s_existing"), "{log}");
    assert!(log.contains("--focus=false -c /repo New [s_3] -- /opt/hive/hive5-core"), "{log}");
}

#[tokio::test]
async fn a_live_view_polls_the_block_and_types_only_on_control() {
    let dir = tempfile::tempdir().unwrap();
    let program = launcher(dir.path(), "up");
    let hub = ImportHub::new("rex");
    hub.set_settings(IMPORT);
    let mut w = RexWorkspace::new(env(&program), None);
    let out = pass(&mut w, IMPORT, Vec::new).await;
    hub.record(out.snapshot, w.version(), out.error);
    let live = Arc::new(LiveHub::default());

    let req = |mode| LiveRequest { mode, cols: 80, rows: 5, keep_size: false };
    let (info, mut rx) = rex::attach_live(&hub, &live, &env(&program), CLAUDE, req(LiveMode::Control), "runner").await.unwrap();
    assert!(!info.resizable);
    let first = tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.unwrap().unwrap();
    let LiveEvent::Output(bytes) = first else { panic!("a first paint") };
    let painted = String::from_utf8(bytes).unwrap();
    assert!(painted.contains("esc to cancel") && !painted.contains("$ claude"), "the last 5 rows only: {painted}");

    live.input("runner", &info.attachment_id, b"1\r".to_vec()).unwrap();
    let sent = dir.path().join("sent");
    for _ in 0..50 {
        if sent.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(std::fs::read(&sent).unwrap(), b"1\r", "the person's keys reach `rex send` on stdin");
    live.detach("runner", &info.attachment_id).unwrap();

    // watch-only views never type
    let (info, _rx) = rex::attach_live(&hub, &live, &env(&program), CLAUDE, req(LiveMode::Observe), "runner").await.unwrap();
    assert!(live.input("runner", &info.attachment_id, b"x".to_vec()).unwrap_err().message.contains("watch-only"));
    // the import switched off ends every Rex view
    assert_eq!(live.close_source("rex:"), 1);

    // only ids the import found, and a block that is gone ends the view
    assert!(rex::attach_live(&hub, &live, &env(&program), "rex:local:00000000", req(LiveMode::Observe), "runner").await.is_err());
    let gone = launcher(dir.path(), "gone");
    assert!(rex::attach_live(&hub, &live, &env(&gone), CLAUDE, req(LiveMode::Observe), "runner").await.unwrap_err().message.contains("gone"));
}
