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
            "repo.clone",
            "repo.clone.cancel",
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

#[test]
fn clone_input_is_checked_before_the_daemon_sees_it() {
    for ok in ["https://github.com/o/r.git", "ssh://git@host/o/r", "git@github.com:o/r.git"] {
        assert!(checked_clone_url(ok).is_ok(), "{ok}");
    }
    for bad in ["file:///tmp/r", "ext::sh -c id", "https://u:t@github.com/o/r", "-oProxyCommand=x", "/tmp/r", "github.com:o/r", "https://x/a b"] {
        assert!(checked_clone_url(bad).is_err(), "{bad}");
    }
    for ok in ["shop/api", "/home/u/Hive5/shop/api"] {
        assert!(checked_clone_dir(ok).is_ok(), "{ok}");
    }
    for bad in ["", "../x", "shop/../x", "./x", "/", "a\nb"] {
        assert!(checked_clone_dir(bad).is_err(), "{bad}");
    }
    assert!(checked_branch("release/1.2").is_ok());
    for bad in ["-x", "a..b", "a b", ""] {
        assert!(checked_branch(bad).is_err(), "{bad}");
    }
}

#[cfg(unix)]
#[test]
fn host_binaries_must_be_closed_and_outside_session_folders() {
    use std::os::unix::fs::PermissionsExt;
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(format!("target/trusted-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).unwrap();
    let dir = std::fs::canonicalize(&base).unwrap();
    let mode = |p: &Path, m: u32| std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
    let write = |p: &Path, m: u32| {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, "#!/bin/sh\n").unwrap();
        mode(p, m);
    };
    let brew = dir.join("opt").join("homebrew").join("bin");
    let good = brew.join("claude");
    write(&good, 0o755);
    mode(&brew, 0o775);
    let untrusted = vec![dir.join(".claude")];
    assert_eq!(trusted_binary(&good, &untrusted), Ok(good.clone()), "a group-writable Homebrew-like folder");
    let planted = dir.join(".claude").join("local").join("claude");
    write(&planted, 0o755);
    assert!(trusted_binary(&planted, &untrusted).unwrap_err().contains("HIVE_CLAUDE_BIN"));
    let link = brew.join("claude-link");
    std::os::unix::fs::symlink(&planted, &link).unwrap();
    assert!(trusted_binary(&link, &untrusted).is_err(), "a link into ~/.claude");
    let real = dir.join("share").join("claude").join("versions").join("2.1.0");
    write(&real, 0o755);
    let hop = dir.join(".claude").join("hop");
    std::os::unix::fs::symlink(&real, &hop).unwrap();
    let via_hop = brew.join("claude-hop");
    std::os::unix::fs::symlink(&hop, &via_hop).unwrap();
    assert!(trusted_binary(&via_hop, &untrusted).is_err(), "an intermediate hop in ~/.claude");
    let installed = brew.join("claude-installed");
    std::os::unix::fs::symlink("../../../share/claude/versions/2.1.0", &installed).unwrap();
    assert_eq!(trusted_binary(&installed, &untrusted), Ok(installed.clone()), "the link is what runs");
    let store = dir.join("store");
    write(&store.join("tool"), 0o755);
    mode(&store, 0o1777);
    assert!(trusted_binary(&store.join("tool"), &untrusted).is_ok(), "a sticky folder with an owned entry");
    let open = dir.join("open");
    write(&open.join("tool"), 0o755);
    mode(&open, 0o777);
    assert!(trusted_binary(&open.join("tool"), &untrusted).is_err(), "a world-writable folder");
    let world = brew.join("world");
    write(&world, 0o777);
    assert!(trusted_binary(&world, &untrusted).is_err(), "a world-writable file");
    let shims = dir.join("share").join("mise").join("shims");
    std::fs::create_dir_all(&shims).unwrap();
    std::os::unix::fs::symlink(&real, shims.join("claude")).unwrap();
    assert!(trusted_binary(&shims.join("claude"), &untrusted).unwrap_err().contains("shim"), "a version-manager shim");
    mode(&open, 0o755);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_daemon_path_leaves_out_session_writable_folders() {
    let path = augmented_path();
    let sep = if cfg!(windows) { ';' } else { ':' };
    let untrusted = session_writable_dirs();
    assert!(path.split(sep).all(|p| !in_session_writable_dir(Path::new(p), &untrusted)), "{path}");
    let home = PathBuf::from(std::env::var("HOME").unwrap_or_default());
    assert!(
        !in_session_writable_dir(&home.join(".local").join("bin").join("claude"), std::slice::from_ref(&home)),
        "D125: the program folders stay trusted under a writable HOME"
    );
    assert!(in_session_writable_dir(&home.join("proj").join("claude"), std::slice::from_ref(&home)));
    assert!(in_session_writable_dir(&home.join(".claude").join("local").join("claude"), &[home.clone(), home.join(".claude")]));
    assert!(path.split(sep).all(|p| Path::new(p).is_absolute()), "no relative entry: {path}");
}

#[test]
fn the_stored_device_token_goes_only_to_the_server_it_was_paired_with() {
    let paired = Some("https://hive.example.com");
    assert!(require_token_origin(paired, None, "https://hive.example.com").is_ok());
    assert!(require_token_origin(paired, Some("https://other.example.com"), "https://hive.example.com").is_ok());
    for wanted in ["https://other.example.com", "http://hive.example.com", "https://hive.example.com:8443"] {
        assert!(require_token_origin(paired, Some(wanted), wanted).is_err(), "{wanted}");
    }
}

#[test]
fn a_token_paired_before_the_origin_was_recorded_belongs_to_the_configured_server() {
    assert!(require_token_origin(None, Some("https://hive.example.com/"), "https://hive.example.com").is_ok());
    assert!(require_token_origin(None, Some("https://hive.example.com"), "https://other.example.com").is_err());
    assert!(require_token_origin(None, None, "https://hive.example.com").is_err());
}
