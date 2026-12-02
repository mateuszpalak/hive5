#![cfg(unix)] // the fake orca CLI is a POSIX shell script
#![allow(clippy::unwrap_used, clippy::expect_used)] // test helpers outside #[test] fns
//! The Orca adapter (docs/HIVE5-CORE.md §17.9, PLQ-544) against a fake `orca` CLI that answers
//! with output recorded from Orca 1.4.269 (`tests/fixtures/orca/`). The daemon end to end (runner,
//! `device.settings`, `local.read`) is in `runner.rs`.

use std::path::{Path, PathBuf};

use hive5_core::workspace::orca::{OrcaEnv, OrcaWorkspace};
use hive5_core::workspace::{pass, ExternalWorkspace, ImportHub, IntegrationSettings};

fn fake() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fake_orca.sh")
}

/// A launcher for the fake in `mode`, logging every call to `<dir>/calls.log`.
fn launcher(dir: &Path, mode: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join(format!("orca-{mode}"));
    let script = format!("#!/bin/sh\nFAKE_ORCA_MODE={mode} FAKE_ORCA_LOG='{}' exec '{}' \"$@\"\n", dir.join("calls.log").display(), fake().display());
    std::fs::write(&p, script).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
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
    assert_eq!(out.exported, 0, "no export yet (PLQ-545)");
    assert!(!w.can_export());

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
