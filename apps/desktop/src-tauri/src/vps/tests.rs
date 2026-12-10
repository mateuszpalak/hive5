use super::*;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use crate::error::{CommandError, CommandResult, VpsErrorCode};
use crate::ipc::{VpsInstallArgs, VpsInstallResult, VpsLoginCheck};

const ED25519: &str = "AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";

#[test]
fn host_validation() {
    let t = Target::parse("root@vps.example.com").unwrap();
    assert_eq!((t.user.as_deref(), t.host.as_str(), t.port), (Some("root"), "vps.example.com", 22));
    assert_eq!(t.known_hosts_pattern(), "vps.example.com");
    assert_eq!(t.display(), "root@vps.example.com");

    let t = Target::parse("admin@[2001:db8::1]:2222").unwrap();
    assert_eq!((t.host.as_str(), t.port), ("2001:db8::1", 2222));
    assert_eq!(t.known_hosts_pattern(), "[2001:db8::1]:2222");
    assert_eq!(t.display(), "admin@[2001:db8::1]:2222");
    assert_eq!(Target::parse("[fd7a:115c:a1e0::2]").unwrap().known_hosts_pattern(), "fd7a:115c:a1e0::2");

    let t = Target::parse("203.0.113.7:22").unwrap();
    assert_eq!((t.user.as_deref(), t.port, t.known_hosts_pattern()), (None, 22, "203.0.113.7".to_string()));
    assert_eq!(Target::parse("VPS-1").unwrap().host, "vps-1", "MagicDNS short name, lowercased");
    assert_eq!(Target::parse("vps-1.example-b.ts.net:65535").unwrap().port, 65535);
    assert_eq!(Target::parse("deploy.bot@h1").unwrap().user.as_deref(), Some("deploy.bot"));

    for bad in [
        "",
        "-oProxyCommand=touch /tmp/x",
        "root@-oProxyCommand=x",
        "-p",
        "host name",
        "host\tname",
        "host;id",
        "host$(id)",
        "host`id`",
        "a|b",
        "a&b",
        "a>b",
        "'host'",
        "\"host\"",
        "host\\x",
        "host\nx",
        "root@@host",
        "a@b@c",
        "@host",
        "-root@host",
        "host:0",
        "host:65536",
        "host:22a",
        "host:+22",
        "host:",
        "2001:db8::1",
        "[2001:db8::1",
        "[not-ip]:22",
        "[2001:db8::1]22",
        "ho[st]",
        "-host",
        "host-",
        "a..b",
        ".host",
        "under_score.example",
        "1.2.3",
        "999.1.1.1",
        "hóst",
        &"a".repeat(64),
    ] {
        let err = Target::parse(bad).unwrap_err();
        assert!(matches!(err, CommandError::Vps { code: VpsErrorCode::InvalidHost, .. }), "{bad:?} must be rejected, got {err:?}");
    }
}

#[test]
fn quoting_is_posix_single_quotes() {
    assert_eq!(shell_quote("plain"), "'plain'");
    assert_eq!(shell_quote("it's"), "'it'\\''s'");
    assert_eq!(shell_quote(""), "''");
    assert_eq!(shell_quote("$(id) `id` \"x\" ; |"), "'$(id) `id` \"x\" ; |'");
}

#[cfg(unix)]
#[test]
fn quoted_text_round_trips_through_sh() {
    for s in ["it's", "a b", "$(echo pwned)", "`x`", "\\n", "'\"'", "--server=x"] {
        let out = std::process::Command::new("/bin/sh").args(["-c", &format!("printf %s {}", shell_quote(s))]).output().unwrap();
        assert_eq!(String::from_utf8(out.stdout).unwrap(), s);
    }
}

fn args(server: &str, token: &str) -> VpsInstallArgs {
    VpsInstallArgs { server_url: server.into(), pairing_token: token.into(), name: None, tailscale_auth_key: None, install_deps: None }
}

const TOKEN: &str = "hive_rpt_AbCdEf0123456789_-xyz";
const AUTH_KEY: &str = "tskey-auth-kAbc123CNTRL-SecretPart987";

#[test]
fn install_args_validation() {
    let ok = InstallPlan::from_args(args("https://hive.example.com/", TOKEN)).unwrap();
    assert_eq!(ok.server_url, "https://hive.example.com");
    assert_eq!(InstallPlan::from_args(args("https://hive.example.com:8443/base", TOKEN)).unwrap().server_url, "https://hive.example.com:8443/base");
    for url in [
        "http://100.101.102.103:3000",
        "http://hive.example-b.ts.net",
        "http://[fd7a:115c:a1e0::5]:3000",
        "http://192.168.1.2:3000",
        "http://10.0.0.5",
        "http://hive:3560",
        "http://hive.internal:3560",
    ] {
        assert!(InstallPlan::from_args(args(url, TOKEN)).is_ok(), "{url}");
    }
    for url in [
        "http://hive.example.com",
        "http://8.8.8.8:3000",
        "ftp://hive.example.com",
        "https://user:pw@hive.example.com",
        "https://hive.example.com/?x=1",
        "https://hive.example.com/#x",
        "https://hive.example.com/a b",
        "https://hive.example.com/$(id)",
        "https://hive.example.com/it's",
        "hive.example.com",
        "",
    ] {
        let err = InstallPlan::from_args(args(url, TOKEN)).unwrap_err();
        assert!(matches!(err, CommandError::Vps { code: VpsErrorCode::InvalidArgs, .. }), "{url}: {err:?}");
    }
    for token in ["hive_rpt_short", "hive_dev_AbCdEf0123456789xyz", "hive_rpt_AbCdEf0123456789'x", "hive_rpt_AbCdEf0123456789 x", ""] {
        assert!(InstallPlan::from_args(args("https://h.example.com", token)).is_err(), "{token}");
    }
    let mut a = args("https://h.example.com", TOKEN);
    a.name = Some("  vps 1.prod_x  ".into());
    a.tailscale_auth_key = Some(AUTH_KEY.into());
    let plan = InstallPlan::from_args(a).unwrap();
    assert_eq!(plan.name.as_deref(), Some("vps 1.prod_x"));
    let mut a = args("https://h.example.com", TOKEN);
    a.name = Some("n".repeat(80));
    assert!(InstallPlan::from_args(a).is_ok(), "80 characters, as RUNNER_DEVICE_NAME_RE");
    for name in ["a'b", "a;b", "a$b", "a\tb", &"n".repeat(81)] {
        let mut a = args("https://h.example.com", TOKEN);
        a.name = Some(name.into());
        assert!(InstallPlan::from_args(a).is_err(), "{name}");
    }
    for key in ["tskey-api-abcdefghij", "tskey-auth-", "tskey-auth-abc def12", "tskey-auth-abc'def12"] {
        let mut a = args("https://h.example.com", TOKEN);
        a.tailscale_auth_key = Some(key.into());
        assert!(InstallPlan::from_args(a).is_err(), "{key}");
    }
    assert!(serde_json::from_value::<VpsInstallArgs>(serde_json::json!({"serverUrl": "https://h", "pairingToken": TOKEN, "command": "id"})).is_err());
}

#[test]
fn remote_command_keeps_secrets_out_of_argv() {
    let mut a = args("https://hive.example.com", TOKEN);
    a.name = Some("vps 1".into());
    a.tailscale_auth_key = Some(AUTH_KEY.into());
    let plan = InstallPlan::from_args(a).unwrap();
    let cmd = plan.remote_command();
    assert!(!cmd.contains(TOKEN) && !cmd.contains(AUTH_KEY), "secrets go over stdin");
    assert!(cmd.starts_with("sh -c '"));
    let script = plan.remote_script();
    assert!(script.contains("--server 'https://hive.example.com' --name 'vps 1' --token-stdin --tailscale-auth-key-stdin\n"), "{script}");
    assert!(script.contains("printf '%s\\n%s\\n' \"$t\" \"$k\" | $S sh \"$d/runner.sh\""), "{script}");
    assert!(script.contains("curl -fsSL --proto '=https' --tlsv1.2 'https://hive5.run/runner.sh'"));
    assert!(script.contains("sudo -n true"));
    assert!(script.contains("say step:tailscale"));
    assert!(!script.contains("tailscale up") && !script.contains("tailscale.com"), "runner.sh joins the tailnet itself");
    assert_eq!(script.matches('\\').count(), 3, "only the printf newlines: {script}");
    assert_eq!(plan.stdin(), format!("{TOKEN}\n{AUTH_KEY}\n").into_bytes());
    let plain = InstallPlan::from_args(args("https://hive.example.com", TOKEN)).unwrap();
    let plain_script = plain.remote_script();
    assert!(!plain_script.contains("tailscale"), "{plain_script}");
    assert!(plain_script.contains("printf '%s\\n' \"$t\" | $S sh \"$d/runner.sh\" --server 'https://hive.example.com' --token-stdin\n"), "{plain_script}");
    assert!(plain_script.contains("say step:runner"));
    assert_eq!(plain.stdin(), format!("{TOKEN}\n\n").into_bytes());
    assert!(!plain_script.contains("--install-deps"), "{plain_script}");
    assert!(plain_script.contains("-o \"$d/runner.sh\" || { say error:installerUnavailable; exit 94; }\n"), "{plain_script}");
    let mut a = args("https://hive.example.com", TOKEN);
    a.install_deps = Some(true);
    let deps = InstallPlan::from_args(a).unwrap().remote_script();
    assert!(deps.contains("| $S sh \"$d/runner.sh\" --server 'https://hive.example.com' --token-stdin --install-deps\n"), "{deps}");
    let wire: VpsInstallArgs =
        serde_json::from_value(serde_json::json!({"serverUrl": "https://h.example.com", "pairingToken": TOKEN, "installDeps": true})).unwrap();
    assert_eq!(wire.install_deps, Some(true));
}

#[test]
fn ssh_argv_is_strict() {
    let t = Target::parse("ops@[2001:db8::1]:2222").unwrap();
    let args: Vec<String> =
        ssh_args(&t, Path::new("/data/Application Support/hive/ssh/known_hosts"), "true").unwrap().into_iter().map(|a| a.into_string().unwrap()).collect();
    let joined = args.join(" ");
    for o in ["BatchMode=yes", "StrictHostKeyChecking=yes", "PasswordAuthentication=no", "UpdateHostKeys=no", "ConnectTimeout=15"] {
        assert!(args.iter().any(|a| a == o), "{o} in {joined}");
    }
    assert!(args.contains(&"UserKnownHostsFile=\"/data/Application Support/hive/ssh/known_hosts\" ~/.ssh/known_hosts".to_string()));
    assert_eq!(args[args.len() - 7..], ["-p", "2222", "-l", "ops", "--", "2001:db8::1", "true"]);
    assert!(ssh_args(&t, Path::new("/x\"y/known_hosts"), "true").is_err());
}

#[test]
fn fingerprints_and_key_lines() {
    let fp = fingerprint("ssh-ed25519", ED25519).unwrap();
    assert!(valid_fingerprint(&fp), "{fp}");
    assert_eq!(fingerprint("ssh-rsa", ED25519), None, "type must match the blob");
    assert_eq!(fingerprint("ssh-ed25519", "not base64!"), None);

    let scan = format!("# vps.example.com:22 SSH-2.0-OpenSSH_9.6\nvps.example.com ssh-ed25519 {ED25519}\nother.example.com ssh-ed25519 {ED25519}\nvps.example.com ssh-rsa AAAAbroken\n");
    let keys = parse_host_keys(&scan, "vps.example.com");
    assert_eq!(keys.len(), 1);
    assert_eq!(keys[0].fingerprint, fp);
    assert!(parse_host_keys(&scan, "[vps.example.com]:2222").is_empty());
    assert_eq!(parse_host_keys(&format!("a,vps.example.com ssh-ed25519 {ED25519} comment\n"), "vps.example.com").len(), 1);

    assert!(!valid_fingerprint("SHA256:short"));
    assert!(!valid_fingerprint("MD5:aa:bb"));
    assert!(!valid_fingerprint(&format!("{fp}x")));
}

#[cfg(unix)]
#[test]
fn fingerprint_matches_ssh_keygen() {
    let Some(keygen) = find_bin("ssh-keygen", &[]) else { return };
    let dir = std::env::temp_dir().join(format!("hive-vps-fp-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("k.pub");
    std::fs::write(&file, format!("ssh-ed25519 {ED25519} test\n")).unwrap();
    let out = std::process::Command::new(keygen).args(["-l", "-E", "sha256", "-f"]).arg(&file).output().unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    let printed = String::from_utf8(out.stdout).unwrap();
    assert!(printed.contains(&fingerprint("ssh-ed25519", ED25519).unwrap()), "{printed}");
}

#[test]
fn known_hosts_keeps_other_entries_and_replaces_the_same_type() {
    let key = HostKey { key_type: "ssh-ed25519".into(), blob: ED25519.into(), fingerprint: fingerprint("ssh-ed25519", ED25519).unwrap() };
    let existing = "vps.example.com ssh-ed25519 AAAAold\nvps.example.com ssh-rsa AAAArsa\nother ssh-ed25519 AAAAother\n\n";
    let text = known_hosts_with(existing, "vps.example.com", &key);
    assert_eq!(text, format!("vps.example.com ssh-rsa AAAArsa\nother ssh-ed25519 AAAAother\nvps.example.com ssh-ed25519 {ED25519}\n"));
    assert_eq!(parse_host_keys(&text, "vps.example.com"), vec![key.clone()]);

    let dir = std::env::temp_dir().join(format!("hive-vps-kh-{}", std::process::id()));
    let path = dir.join("ssh").join("known_hosts");
    write_private(&path, &text).unwrap();
    assert_eq!(read_known_hosts(&path).unwrap(), text);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::metadata(path.parent().unwrap()).unwrap().permissions().mode() & 0o777, 0o700);
    }
    assert_eq!(read_known_hosts(&dir.join("missing")).unwrap(), "");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn redaction() {
    let line = format!("pairing with {TOKEN} and {AUTH_KEY}; other hive_rpt_zzzzzzzzzzzzzzzzzzzz tskey-auth-other-123 end");
    let red = redact(&line, &[TOKEN, AUTH_KEY]);
    assert!(!red.contains(TOKEN) && !red.contains(AUTH_KEY) && !red.contains("zzzz") && !red.contains("other-123"), "{red}");
    assert_eq!(redact("hive_rpt_ alone", &[]), "hive_rpt_ alone");
    assert_eq!(redact("x hive_rpt_abc.y", &[]), "x hive_rpt_***.y");
    assert_eq!(redact("secret hive_host_0123456789abcdef end", &[]), "secret hive_host_*** end");
    assert_eq!(redact("short", &["ab"]), "short");
    let long = "x".repeat(MAX_LINE + 50);
    assert!(bound_line(&long).ends_with(" [...]"));
    assert_eq!(tail_lines(&format!("a\n{TOKEN}\n\nb\n"), &[TOKEN], 2).as_deref(), Some("***\nb"));
}

#[test]
fn ssh_errors_are_classified() {
    assert_eq!(classify_ssh("root@h: Permission denied (publickey)."), VpsErrorCode::AuthFailed);
    assert_eq!(
        classify_ssh("No ED25519 host key is known for h and you have requested strict checking.\nHost key verification failed."),
        VpsErrorCode::HostKeyUnknown
    );
    assert_eq!(classify_ssh("@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed."), VpsErrorCode::HostKeyMismatch);
    assert_eq!(classify_ssh("ssh: Could not resolve hostname nope: Name or service not known"), VpsErrorCode::HostUnreachable);
    assert_eq!(classify_ssh("ssh: connect to host h port 22: Connection refused"), VpsErrorCode::HostUnreachable);
    assert_eq!(classify_ssh("ssh: connect to host h port 22: Connection timed out"), VpsErrorCode::HostUnreachable);
    assert_eq!(classify_ssh("something odd"), VpsErrorCode::SshFailed);

    let code = |e: CommandError| match e {
        CommandError::Vps { code, .. } => code,
        other => panic!("{other:?}"),
    };
    assert_eq!(code(install_failure(Some(1), None, "sudo: a password is required", "")), VpsErrorCode::SudoPasswordRequired);
    assert_eq!(code(install_failure(Some(90), Some(VpsErrorCode::SudoPasswordRequired), "", "")), VpsErrorCode::SudoPasswordRequired);
    assert_eq!(code(install_failure(Some(4), None, "rejected", "")), VpsErrorCode::PairingTokenRejected);
    assert_eq!(code(install_failure(Some(5), None, "hive5: could not join the tailnet", "")), VpsErrorCode::TailscaleJoinFailed);
    assert_eq!(code(install_failure(Some(255), None, "Permission denied (publickey).", "")), VpsErrorCode::AuthFailed);
    assert_eq!(code(install_failure(Some(1), None, "", "boom")), VpsErrorCode::InstallFailed);
    assert_eq!(code(install_failure(None, None, "", "")), VpsErrorCode::InstallFailed);
}

#[test]
fn events_serialize_for_the_webview() {
    let step = serde_json::to_value(InstallEvent::Step { install_id: "i1".into(), step: InstallStep::Download }).unwrap();
    assert_eq!(step, serde_json::json!({"type": "step", "installId": "i1", "step": "download"}));
    let line = serde_json::to_value(InstallEvent::Line { install_id: "i1".into(), stream: Stream::Stderr, text: "x".into() }).unwrap();
    assert_eq!(line, serde_json::json!({"type": "line", "installId": "i1", "stream": "stderr", "text": "x"}));
    let err = serde_json::to_value(CommandError::vps(VpsErrorCode::SudoPasswordRequired, "m")).unwrap();
    assert_eq!(err, serde_json::json!({"kind": "Vps", "code": "sudoPasswordRequired", "message": "m"}));
    assert!(valid_install_id("4f1c-aa_1") && !valid_install_id("") && !valid_install_id("a b") && !valid_install_id(&"a".repeat(65)));
}

#[test]
fn one_install_at_a_time() {
    let mgr = VpsManager::default();
    let (running, notify) = mgr.begin("a").unwrap();
    assert!(matches!(mgr.begin("b"), Err(CommandError::Vps { code: VpsErrorCode::AlreadyRunning, .. })));
    assert!(!mgr.cancel("b"));
    assert!(mgr.cancel("a"));
    drop(notify);
    drop(running);
    assert!(mgr.begin("b").is_ok());
}

#[cfg(unix)]
mod streaming {
    use super::*;
    use std::sync::Mutex;

    async fn run_sh(script: &str, timeout: Duration, cancel_after: Option<Duration>) -> (CommandResult<VpsInstallResult>, Vec<InstallEvent>) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let emit = move |e: InstallEvent| sink.lock().unwrap().push(e);
        let cancel = Arc::new(tokio::sync::Notify::new());
        if let Some(after) = cancel_after {
            let c = cancel.clone();
            tokio::spawn(async move {
                tokio::time::sleep(after).await;
                c.notify_one();
            });
        }
        let stdin = format!("{TOKEN}\n{AUTH_KEY}\n").into_bytes();
        let result = run_install(Path::new("/bin/sh"), &["-c".into(), script.into()], stdin, &[TOKEN, AUTH_KEY], "t1", cancel, timeout, &emit).await;
        let ev = events.lock().unwrap().clone();
        (result, ev)
    }

    fn lines(ev: &[InstallEvent]) -> Vec<String> {
        ev.iter()
            .filter_map(|e| match e {
                InstallEvent::Line { text, .. } => Some(text.clone()),
                InstallEvent::Step { .. } => None,
            })
            .collect()
    }

    #[tokio::test]
    async fn streams_steps_and_masks_secrets() {
        let script = "IFS= read -r t; IFS= read -r k; printf 'hive5-desktop: step:download\\n'; echo \"got $t\"; echo \"key $k\" >&2; printf 'hive5-desktop: step:done\\n'";
        let (result, ev) = run_sh(script, Duration::from_secs(20), None).await;
        let ok = result.unwrap();
        assert_eq!(ok.install_id, "t1");
        let all = lines(&ev);
        assert!(all.contains(&"got ***".to_string()) && all.contains(&"key ***".to_string()), "{all:?}");
        let steps: Vec<InstallStep> = ev
            .iter()
            .filter_map(|e| match e {
                InstallEvent::Step { step, .. } => Some(*step),
                InstallEvent::Line { .. } => None,
            })
            .collect();
        assert_eq!(steps, [InstallStep::Connect, InstallStep::Download, InstallStep::Done]);
        assert!(ok.tail.iter().all(|l| !l.contains(TOKEN)));
    }

    #[tokio::test]
    async fn maps_failures() {
        let (r, _) = run_sh("printf 'hive5-desktop: error:sudoPasswordRequired\\n'; exit 90", Duration::from_secs(20), None).await;
        assert!(matches!(r, Err(CommandError::Vps { code: VpsErrorCode::SudoPasswordRequired, .. })), "{r:?}");
        let (r, _) = run_sh("echo 'hive5: the server rejected the pairing token' >&2; exit 4", Duration::from_secs(20), None).await;
        assert!(matches!(r, Err(CommandError::Vps { code: VpsErrorCode::PairingTokenRejected, .. })), "{r:?}");
        let (r, _) = run_sh(&format!("echo 'failed with {TOKEN}' >&2; exit 3"), Duration::from_secs(20), None).await;
        let Err(CommandError::Vps { code: VpsErrorCode::InstallFailed, message }) = r else { panic!("{r:?}") };
        assert!(message.contains("code 3") && !message.contains(TOKEN), "{message}");
        let (r, _) = run_sh("printf 'hive5-desktop: error:installerUnavailable\\n'; exit 94", Duration::from_secs(20), None).await;
        assert!(matches!(r, Err(CommandError::Vps { code: VpsErrorCode::InstallerUnavailable, .. })), "{r:?}");
        let (r, _) = run_sh("echo 'hive5: could not read https://hive5.run/download/core/LATEST' >&2; exit 1", Duration::from_secs(20), None).await;
        assert!(matches!(r, Err(CommandError::Vps { code: VpsErrorCode::InstallerUnavailable, .. })), "{r:?}");
        let (r, _) = run_sh(
            "echo 'hive5: download failed: https://hive5.run/download/core/0.3.0/hive5-core-x86_64-unknown-linux-musl' >&2; exit 1",
            Duration::from_secs(20),
            None,
        )
        .await;
        assert!(matches!(r, Err(CommandError::Vps { code: VpsErrorCode::InstallerUnavailable, .. })), "{r:?}");
    }

    #[tokio::test]
    async fn runner_sh_tailnet_lines_move_the_steps_on() {
        let script = "printf 'hive5-desktop: step:tailscale\\n'; echo 'Hive5: joined the tailnet as 100.64.0.9'; printf 'hive5-desktop: step:done\\n'";
        let (result, ev) = run_sh(script, Duration::from_secs(20), None).await;
        result.unwrap();
        let steps: Vec<InstallStep> = ev
            .iter()
            .filter_map(|e| match e {
                InstallEvent::Step { step, .. } => Some(*step),
                InstallEvent::Line { .. } => None,
            })
            .collect();
        assert_eq!(steps, [InstallStep::Connect, InstallStep::Tailscale, InstallStep::Runner, InstallStep::Done]);
        assert!(lines(&ev).contains(&"Hive5: joined the tailnet as 100.64.0.9".to_string()));
        let (r, _) = run_sh("echo 'hive5: could not join the tailnet' >&2; exit 5", Duration::from_secs(20), None).await;
        assert!(matches!(r, Err(CommandError::Vps { code: VpsErrorCode::TailscaleJoinFailed, .. })), "{r:?}");
    }

    #[tokio::test]
    async fn cancel_and_timeout_kill_the_process_group() {
        let started = std::time::Instant::now();
        let (r, ev) = run_sh("echo before; sleep 30 & wait", Duration::from_secs(60), Some(Duration::from_millis(500))).await;
        assert!(matches!(r, Err(CommandError::Vps { code: VpsErrorCode::Cancelled, .. })), "{r:?}");
        assert!(started.elapsed() < Duration::from_secs(10));
        assert!(lines(&ev).contains(&"before".to_string()));
        let (r, _) = run_sh("sleep 30", Duration::from_millis(300), None).await;
        assert!(matches!(r, Err(CommandError::Vps { code: VpsErrorCode::Timeout, .. })), "{r:?}");
    }

    #[tokio::test]
    async fn bounds_lines() {
        let (r, ev) =
            run_sh("i=0; while [ $i -lt 5100 ]; do echo line$i; i=$((i+1)); done; head -c 20000 /dev/zero | tr '\\0' x", Duration::from_secs(30), None).await;
        assert!(r.is_ok());
        let all = lines(&ev);
        assert_eq!(all.len(), MAX_LINES);
        assert!(all.iter().all(|l| l.chars().count() <= MAX_LINE + 6));
    }

    #[tokio::test]
    async fn remote_script_runs_with_fake_tools() {
        let dir = std::env::temp_dir().join(format!("hive-vps-remote-{}-{}", std::process::id(), crate::local_server::random_hex(4).unwrap()));
        let bin = dir.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let write = |name: &str, body: &str| {
            use std::os::unix::fs::PermissionsExt;
            let p = bin.join(name);
            std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        write(
            "curl",
            r#"[ "${FAKE_CURL:-ok}" = 404 ] && { echo 'curl: (22) The requested URL returned error: 404' >&2; exit 22; }
out=''; url=''; while [ $# -gt 0 ]; do case $1 in -o) out=$2; shift 2;; -*) shift;; *) url=$1; shift;; esac; done
cat > "$out" <<'EOF'
data=$(head -c 8192)
tok=$(printf '%s\n' "$data" | sed -n 1p)
key=$(printf '%s\n' "$data" | sed -n 2p)
printf 'runner args:'; for a in "$@"; do printf ' [%s]' "$a"; done; printf '\n'
[ "$tok" = "$EXPECT_TOKEN" ] && echo 'runner got the token' || echo 'runner token mismatch'
case " $* " in *' --tailscale-auth-key-stdin '*) [ "$key" = "$EXPECT_KEY" ] && echo 'Hive5: joined the tailnet as 100.64.0.9' || echo 'runner key mismatch';; esac
EOF
echo "fetched $url""#,
        );
        write(
            "sudo",
            r#"[ "$1" = -n ] || exit 64; shift; if [ "${FAKE_SUDO:-ok}" = deny ]; then echo 'sudo: a password is required' >&2; exit 1; fi; exec "$@""#,
        );
        let mut a = args("https://hive.example.com/base", TOKEN);
        a.name = Some("vps 1".into());
        a.tailscale_auth_key = Some(AUTH_KEY.into());
        let plan = InstallPlan::from_args(a).unwrap();
        let run = |sudo: &'static str, curl: &'static str| {
            let shell = format!(
                "PATH={}:$PATH FAKE_SUDO={sudo} FAKE_CURL={curl} EXPECT_TOKEN={TOKEN} EXPECT_KEY={AUTH_KEY}; export PATH FAKE_SUDO FAKE_CURL EXPECT_TOKEN EXPECT_KEY; {}",
                bin.display(),
                plan.remote_command()
            );
            let plan = plan.clone();
            async move {
                let events = Arc::new(Mutex::new(Vec::new()));
                let sink = events.clone();
                let emit = move |e: InstallEvent| sink.lock().unwrap().push(e);
                let cancel = Arc::new(tokio::sync::Notify::new());
                let r = run_install(
                    Path::new("/bin/sh"),
                    &["-c".into(), shell.into()],
                    plan.stdin(),
                    &plan.secrets(),
                    "r1",
                    cancel,
                    Duration::from_secs(30),
                    &emit,
                )
                .await;
                let ev = events.lock().unwrap().clone();
                (r, ev)
            }
        };
        let (r, ev) = run("ok", "ok").await;
        let all = lines(&ev);
        assert!(r.is_ok(), "{r:?} {all:?}");
        assert!(
            all.contains(&"runner args: [--server] [https://hive.example.com/base] [--name] [vps 1] [--token-stdin] [--tailscale-auth-key-stdin]".to_string()),
            "{all:?}"
        );
        assert!(all.contains(&"runner got the token".to_string()) && all.contains(&"Hive5: joined the tailnet as 100.64.0.9".to_string()), "{all:?}");
        assert!(all.contains(&"fetched https://hive5.run/runner.sh".to_string()), "{all:?}");
        let steps: Vec<InstallStep> = ev
            .iter()
            .filter_map(|e| match e {
                InstallEvent::Step { step, .. } => Some(*step),
                InstallEvent::Line { .. } => None,
            })
            .collect();
        assert_eq!(steps, [InstallStep::Connect, InstallStep::Check, InstallStep::Download, InstallStep::Tailscale, InstallStep::Runner, InstallStep::Done]);

        let is_root = std::process::Command::new("id").arg("-u").output().map(|o| o.stdout.starts_with(b"0\n")).unwrap_or(false);
        if !is_root {
            let (r, _) = run("deny", "ok").await;
            assert!(matches!(r, Err(CommandError::Vps { code: VpsErrorCode::SudoPasswordRequired, .. })), "{r:?}");
        }
        let (r, ev) = run("ok", "404").await;
        assert!(matches!(r, Err(CommandError::Vps { code: VpsErrorCode::InstallerUnavailable, .. })), "{r:?}");
        assert!(!lines(&ev).iter().any(|l| l.contains("runner got the token")), "{:?}", lines(&ev));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[tokio::test]
#[ignore = "needs a reachable SSH host"]
async fn real_probe_trust_login() {
    let host = std::env::var("HIVE_VPS_IT_HOST").expect("HIVE_VPS_IT_HOST");
    let dir = std::env::temp_dir().join(format!("hive-vps-it-{}", std::process::id()));
    let kh = dir.join("ssh").join("known_hosts");
    let first = probe(&host, &kh).await.unwrap();
    println!("first probe: {first:?}");
    let fp = first.keys[0].fingerprint.clone();
    let key = trust_host(&host, &fp, &kh).await.unwrap();
    println!("trusted: {key:?}\nfile: {}", std::fs::read_to_string(&kh).unwrap());
    let again = probe(&host, &kh).await.unwrap();
    println!("second probe: {again:?}");
    assert!(again.trusted);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
#[ignore = "needs a throwaway sshd with fake curl and sudo"]
async fn real_install_against_a_fake_remote() {
    let host = std::env::var("HIVE_VPS_IT_FAKE_REMOTE").expect("HIVE_VPS_IT_FAKE_REMOTE");
    let dir = std::env::temp_dir().join(format!("hive-vps-it-install-{}", std::process::id()));
    let kh = dir.join("ssh").join("known_hosts");
    let first = probe(&host, &kh).await.unwrap();
    trust_host(&host, &first.keys[0].fingerprint, &kh).await.unwrap();
    let again = probe(&host, &kh).await.unwrap();
    println!("login: {:?}", again.login);
    assert_eq!(again.login, VpsLoginCheck::Ok);
    let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = events.clone();
    let emit = move |e: InstallEvent| sink.lock().unwrap().push(e);
    let mgr = VpsManager::default();
    let mut a = args("https://hive.example.com", TOKEN);
    a.name = Some("it box".into());
    let result = install_runner(&mgr, &host, "it-1", a, &kh, &emit).await;
    for e in events.lock().unwrap().iter() {
        println!("event: {}", serde_json::to_string(e).unwrap());
    }
    println!("result: {result:?}");
    let _ = std::fs::remove_dir_all(&dir);
    let ok = result.unwrap();
    assert!(ok.tail.iter().any(|l| l == "pairing with ***"), "{:?}", ok.tail);
    assert!(ok.tail.iter().all(|l| !l.contains(TOKEN)));
}

#[tokio::test]
#[ignore = "needs a throwaway sshd with curl, sudo and internet"]
async fn real_install_from_hive5_run() {
    let host = std::env::var("HIVE_VPS_IT_REAL_REMOTE").expect("HIVE_VPS_IT_REAL_REMOTE");
    let dir = std::env::temp_dir().join(format!("hive-vps-it-real-{}", std::process::id()));
    let kh = dir.join("ssh").join("known_hosts");
    let first = probe(&host, &kh).await.unwrap();
    trust_host(&host, &first.keys[0].fingerprint, &kh).await.unwrap();
    assert_eq!(probe(&host, &kh).await.unwrap().login, VpsLoginCheck::Ok);
    let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = events.clone();
    let emit = move |e: InstallEvent| sink.lock().unwrap().push(e);
    let mut a = args("https://hive.example.com", TOKEN);
    a.install_deps = Some(true);
    let result = install_runner(&VpsManager::default(), &host, "it-real", a, &kh, &emit).await;
    for e in events.lock().unwrap().iter() {
        println!("event: {}", serde_json::to_string(e).unwrap());
    }
    println!("result: {result:?}");
    let _ = std::fs::remove_dir_all(&dir);
    let Err(CommandError::Vps { code, message }) = result else { panic!("{result:?}") };
    assert!(matches!(code, VpsErrorCode::InstallerUnavailable | VpsErrorCode::PairingTokenRejected), "{code:?}: {message}");
    assert!(!message.contains(TOKEN));
    assert!(events.lock().unwrap().iter().all(|e| !serde_json::to_string(e).unwrap().contains(TOKEN)));
}
