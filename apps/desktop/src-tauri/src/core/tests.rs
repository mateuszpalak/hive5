use super::*;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::json;
use tokio::sync::oneshot;

use crate::error::CommandError;

#[test]
fn parses_versions() {
    assert_eq!(parse_version("hive5-core 0.2.0 (protocol 1)"), Some((0, 2, 0)));
    assert_eq!(parse_version("1.10.3-beta.1"), Some((1, 10, 3)));
    assert_eq!(parse_version("hive5-core 2"), Some((2, 0, 0)));
    assert_eq!(parse_version("nothing"), None);
    assert!(parse_version("0.10.0").unwrap() > parse_version("0.9.9").unwrap());
}

#[test]
fn parses_claude_status() {
    let s = parse_claude_status(r#"{"loggedIn":true,"authMethod":"claude.ai","email":"ala@example.com","subscriptionType":"max","orgName":"Acme"}"#).unwrap();
    assert!(s.logged_in);
    assert_eq!(s.email.as_deref(), Some("ala@example.com"));
    assert_eq!(s.plan.as_deref(), Some("max"));
    assert_eq!(s.organization.as_deref(), Some("Acme"));
    let out = parse_claude_status(r#"{"loggedIn":false,"authMethod":"none"}"#).unwrap();
    assert!(!out.logged_in);
    assert!(parse_claude_status("Not logged in").is_err());
}

#[cfg(unix)]
fn fake_claude(dir: &Path, body: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let bin = dir.join("claude");
    std::fs::write(&bin, format!("#!/bin/sh\necho \"$@\" > \"{}\"\n{body}\n", dir.join("argv").display())).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    bin
}

#[cfg(unix)]
fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("hive-claude-login-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[cfg(unix)]
#[tokio::test]
async fn claude_login_runs_the_fixed_argv() {
    let dir = temp_dir("ok");
    let bin = fake_claude(&dir, "echo 'Login successful.'\nexit 0");
    let (_tx, rx) = oneshot::channel();
    run_claude_login(&bin, Duration::from_secs(10), rx).await.unwrap();
    assert_eq!(std::fs::read_to_string(dir.join("argv")).unwrap().trim(), "auth login");
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[tokio::test]
async fn claude_login_failure_reports_the_last_line_without_urls() {
    let dir = temp_dir("fail");
    let bin = fake_claude(&dir, "echo 'Open https://claude.ai/oauth/authorize?state=abc'\necho 'OAuth error: access denied' >&2\nexit 3");
    let (_tx, rx) = oneshot::channel();
    let err = run_claude_login(&bin, Duration::from_secs(10), rx).await.unwrap_err();
    assert!(matches!(err, CommandError::Io { .. }), "{err:?}");
    assert_eq!(err.message(), "claude auth login failed (exit code 3): OAuth error: access denied");

    let bin = fake_claude(&dir, "echo 'Visit https://claude.ai/oauth/authorize?state=abc'\nexit 1");
    let (_tx, rx) = oneshot::channel();
    let err = run_claude_login(&bin, Duration::from_secs(10), rx).await.unwrap_err();
    assert_eq!(err.message(), "claude auth login failed (exit code 1)");
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[tokio::test]
async fn claude_login_times_out_and_can_be_cancelled() {
    let dir = temp_dir("slow");
    let bin = fake_claude(&dir, "exec sleep 30");
    let (_tx, rx) = oneshot::channel();
    let started = std::time::Instant::now();
    let err = run_claude_login(&bin, Duration::from_millis(300), rx).await.unwrap_err();
    assert!(matches!(err, CommandError::Timeout { .. }), "{err:?}");
    assert!(started.elapsed() < Duration::from_secs(5));

    let (tx, rx) = oneshot::channel();
    let started = std::time::Instant::now();
    let login = tokio::spawn(async move { run_claude_login(&bin, Duration::from_secs(30), rx).await });
    tokio::time::sleep(Duration::from_millis(200)).await;
    tx.send(()).unwrap();
    let err = login.await.unwrap().unwrap_err();
    assert_eq!(err.message(), "Claude login cancelled");
    assert!(started.elapsed() < Duration::from_secs(5));
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[tokio::test]
async fn claude_login_does_not_wait_for_inherited_pipes() {
    let dir = temp_dir("pipes");
    let bin = fake_claude(&dir, "sleep 20 &\nexit 0");
    let (_tx, rx) = oneshot::channel();
    let started = std::time::Instant::now();
    run_claude_login(&bin, Duration::from_secs(10), rx).await.unwrap();
    assert!(started.elapsed() < Duration::from_secs(5));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn claude_login_reports_a_missing_cli() {
    let err = run_claude_login(Path::new("/nonexistent/hive-test/claude"), Duration::from_secs(5), oneshot::channel().1).await.unwrap_err();
    assert!(err.message().starts_with("Could not start claude auth login"), "{err:?}");
}

#[test]
fn allow_lists_methods() {
    let names: Vec<&str> = Method::ALL.iter().map(|m| m.as_str()).collect();
    assert_eq!(
        names,
        [
            "server.hello",
            "server.stop",
            "events.subscribe",
            "session.list",
            "session.start",
            "session.read",
            "session.attach",
            "session.detach",
            "session.approve",
            "terminal.input",
            "terminal.resize",
            "runner.status",
            "runner.configure",
            "runner.disable",
            "herdr.status",
            "herdr.configure",
            "providers.report",
        ]
    );
    for forbidden in ["herdr.read", "session.send", "session.kill", "session.update", "rpc.discover"] {
        assert!(!names.contains(&forbidden), "{forbidden}");
    }
}

#[test]
fn checks_ids_from_the_webview() {
    assert!(checked_id("session", "s_01HXYZ").is_ok());
    assert!(checked_id("session", "").is_err());
    assert!(checked_id("session", &"x".repeat(MAX_ID_LEN + 1)).is_err());
    assert!(checked_id("session", "a\nb").is_err());
}

#[test]
fn decodes_replies_or_reports_a_protocol_error() {
    let ok: TextReply = decode(Method::SessionRead, json!({"format": "transcript", "text": "hej"})).unwrap();
    assert_eq!(ok.text, "hej");
    let err = decode::<TextReply>(Method::SessionRead, json!({"format": "screen"})).err().unwrap();
    assert!(matches!(err, CommandError::Protocol { .. }), "{err:?}");
    assert!(err.message().contains("session.read"));
}

#[test]
fn validates_repo_paths() {
    assert!(validate_repo_path("relative/path").is_err());
    assert!(validate_repo_path("/definitely/not/here").is_err());
    let dir = std::env::temp_dir().join(format!("hive-desktop-test-{}", std::process::id()));
    std::fs::create_dir_all(dir.join(".git")).unwrap();
    assert!(validate_repo_path(dir.to_str().unwrap()).is_ok());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn socket_path_honours_overrides() {
    std::env::set_var("HIVE5_CORE_SOCKET", "/tmp/x.sock");
    assert_eq!(default_socket_path(), PathBuf::from("/tmp/x.sock"));
    std::env::remove_var("HIVE5_CORE_SOCKET");
    std::env::set_var("HIVE5_CORE_STATE_DIR", "/tmp/hcstate");
    assert_eq!(default_socket_path(), PathBuf::from("/tmp/hcstate/run/hive5-core.sock"));
    std::env::remove_var("HIVE5_CORE_STATE_DIR");
}
