use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use crate::error::{CommandError, CommandResult, VpsErrorCode};
use crate::vps::{self, shell_quote, vps_err, Target, EXIT_SUDO_MISSING, EXIT_SUDO_PASSWORD, MARKER, NEWLINE_ESCAPE};

pub const SERVER_SH: &str = include_str!("../../../landing/public/server.sh");

pub const READ_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_OUTPUT: u64 = 64 * 1024;
const DETAIL_LINES: usize = 4;

const EXIT_USAGE: i32 = 2;
const EXIT_NO_SERVER: i32 = 3;
const EXIT_ALREADY_SET_UP: i32 = 4;
const EXIT_NO_TOKEN: i32 = 5;
const EXIT_SEVERAL: i32 = 6;
const EXIT_NOT_READY: i32 = 7;

const SETUP_PREFIX: &str = "hive_setup_";

pub fn valid_setup_token(t: &str) -> bool {
    t.strip_prefix(SETUP_PREFIX).is_some_and(|r| (22..=189).contains(&r.len()) && r.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
}

pub fn validate_dir(raw: &str) -> CommandResult<String> {
    let dir = raw.trim();
    let ok = dir.starts_with('/')
        && dir.len() <= 255
        && dir.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '+' | '@' | '-'))
        && !dir.split('/').any(|part| part == "..");
    if !ok {
        return Err(vps_err(VpsErrorCode::InvalidArgs, "the install directory must be an absolute path such as /opt/hive5 (letters, digits and / . _ + @ -)"));
    }
    let trimmed = dir.trim_end_matches('/');
    Ok(if trimmed.is_empty() { "/".into() } else { trimmed.into() })
}

pub fn remote_script(dir: Option<&str>) -> String {
    let dir_arg = dir.map(|d| format!(" --dir {}", shell_quote(d))).unwrap_or_default();
    format!(
        "set -eu
umask 077
say() {{ printf '{marker}%s{nl}' \"$1\"; }}
if [ \"$(id -u)\" = 0 ]; then S=''
elif ! command -v docker >/dev/null 2>&1 || docker info >/dev/null 2>&1; then S=''
else
  command -v sudo >/dev/null 2>&1 || {{ say error:sudoMissing; exit {nosudo}; }}
  sudo -n true 2>/dev/null || {{ say error:sudoPasswordRequired; exit {sudo}; }}
  S='sudo -n'
fi
d=$(mktemp -d)
trap 'rm -rf \"$d\"' EXIT
cat >\"$d/server.sh\"
$S sh \"$d/server.sh\" --print-setup-token{dir_arg}
",
        marker = MARKER,
        nl = NEWLINE_ESCAPE,
        nosudo = EXIT_SUDO_MISSING,
        sudo = EXIT_SUDO_PASSWORD,
    )
}

pub fn remote_command(dir: Option<&str>) -> String {
    format!("sh -c {}", shell_quote(&remote_script(dir)))
}

pub fn parse_token(stdout: &str) -> Option<String> {
    let mut found: Option<&str> = None;
    for line in stdout.lines().map(str::trim).filter(|l| !l.starts_with(MARKER)) {
        if valid_setup_token(line) {
            match found {
                Some(f) if f != line => return None,
                _ => found = Some(line),
            }
        }
    }
    found.map(str::to_string)
}

pub fn read_failure(code: Option<i32>, stdout: &str, stderr: &str) -> CommandError {
    let detail = vps::tail_lines(stderr, &[], DETAIL_LINES).unwrap_or_else(|| "no output".into());
    let marker = stdout.lines().filter_map(|l| l.trim().strip_prefix(MARKER)).find_map(|m| match m {
        "error:sudoPasswordRequired" => Some(VpsErrorCode::SudoPasswordRequired),
        "error:sudoMissing" => Some(VpsErrorCode::SudoMissing),
        _ => None,
    });
    if let Some(m) = marker {
        return vps_err(m, detail);
    }
    let lower = stderr.to_ascii_lowercase();
    if ["a password is required", "a terminal is required", "interactive authentication is required"].iter().any(|p| lower.contains(p)) {
        return vps_err(VpsErrorCode::SudoPasswordRequired, detail);
    }
    match code {
        Some(0) => vps_err(VpsErrorCode::SetupTokenNotFound, "the server printed no setup token"),
        Some(EXIT_USAGE) => vps_err(VpsErrorCode::InvalidArgs, detail),
        Some(EXIT_NO_SERVER) => vps_err(VpsErrorCode::NoHive5Server, detail),
        Some(EXIT_ALREADY_SET_UP) => vps_err(VpsErrorCode::AlreadySetUp, detail),
        Some(EXIT_NO_TOKEN) => vps_err(VpsErrorCode::SetupTokenNotFound, detail),
        Some(EXIT_SEVERAL) => vps_err(VpsErrorCode::SeveralServers, detail),
        Some(EXIT_NOT_READY) => vps_err(VpsErrorCode::ServerNotReady, detail),
        Some(EXIT_SUDO_PASSWORD) => vps_err(VpsErrorCode::SudoPasswordRequired, detail),
        Some(EXIT_SUDO_MISSING) => vps_err(VpsErrorCode::SudoMissing, detail),
        Some(255) => vps_err(vps::classify_ssh(stderr), detail),
        Some(c) => vps_err(VpsErrorCode::SshFailed, format!("reading the setup token exited with code {c}: {detail}")),
        None => vps_err(VpsErrorCode::SshFailed, format!("reading the setup token was stopped by a signal: {detail}")),
    }
}

pub async fn run_read(bin: &Path, args: &[OsString], timeout: Duration) -> CommandResult<String> {
    let out = vps::run_capture(bin, args, Some(SERVER_SH.as_bytes().to_vec()), timeout, MAX_OUTPUT).await.map_err(|e| match e {
        CommandError::Timeout { message } => vps_err(VpsErrorCode::Timeout, message),
        other => other,
    })?;
    match (out.code, parse_token(&out.stdout)) {
        (Some(0), Some(token)) => Ok(token),
        (code, _) => Err(read_failure(code, &out.stdout, &out.stderr)),
    }
}

pub async fn read_setup_token(host: &str, dir: Option<String>, app_known_hosts: &Path) -> CommandResult<String> {
    let target = Target::parse(host)?;
    let dir = dir.filter(|d| !d.trim().is_empty()).map(|d| validate_dir(&d)).transpose()?;
    let bin = vps::ssh_bin()?;
    let args = vps::ssh_args(&target, app_known_hosts, &remote_command(dir.as_deref()))?;
    log::info!("ssh: reading the setup token of the Hive5 server on {}", target.display());
    let result = run_read(&bin, &args, READ_TIMEOUT).await;
    match &result {
        Ok(_) => log::info!("ssh: read the setup token of the server on {}", target.display()),
        Err(e) => log::warn!("ssh: reading the setup token on {} failed: {}", target.display(), vps::redact(e.message(), &[])),
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "hive_setup_0123456789abcdef0123456789abcdef";

    #[test]
    fn tokens_are_checked() {
        assert!(valid_setup_token(TOKEN));
        assert!(valid_setup_token(&format!("hive_setup_{}", "a".repeat(189))));
        for bad in [
            "",
            "hive_setup_",
            "hive_setup_short",
            "hive_rpt_0123456789abcdef0123456789",
            "hive_setup_0123456789abcdef01234567;id",
            " hive_setup_0123456789abcdef0123456789",
        ] {
            assert!(!valid_setup_token(bad), "{bad:?}");
        }
        assert!(!valid_setup_token(&format!("hive_setup_{}", "a".repeat(190))));
    }

    #[test]
    fn the_token_is_the_one_token_line() {
        assert_eq!(parse_token(&format!("{TOKEN}\n")).as_deref(), Some(TOKEN));
        assert_eq!(parse_token(&format!("noise\n{TOKEN}\n{TOKEN}\n")).as_deref(), Some(TOKEN));
        assert_eq!(parse_token(&format!("{TOKEN}\nhive_setup_ffffffffffffffffffffffffffffff\n")), None, "two different tokens");
        assert_eq!(parse_token(&format!("{MARKER}{TOKEN}\n")), None, "a marker line is never the token");
        assert_eq!(parse_token("token: hive_setup_0123456789abcdef0123456789abcdef\n"), None, "only a whole line");
        assert_eq!(parse_token(""), None);
    }

    #[test]
    fn install_directories_are_validated() {
        assert_eq!(validate_dir("/opt/hive5/").unwrap(), "/opt/hive5");
        assert_eq!(validate_dir(" /home/alice/hive5 ").unwrap(), "/home/alice/hive5");
        assert_eq!(validate_dir("/").unwrap(), "/");
        for bad in [
            "",
            "opt/hive5",
            "~/hive",
            "/opt/hive 5",
            "/opt/$(id)",
            "/opt/`id`",
            "/opt/a;b",
            "/opt/'x'",
            "/opt/../etc",
            "/opt/\nx",
            &format!("/{}", "a".repeat(255)),
        ] {
            let err = validate_dir(bad).unwrap_err();
            assert!(matches!(err, CommandError::Vps { code: VpsErrorCode::InvalidArgs, .. }), "{bad:?}");
        }
    }

    #[test]
    fn the_remote_command_is_fixed() {
        let script = remote_script(None);
        assert!(script.contains("--print-setup-token\n"));
        assert!(!script.contains("--dir"));
        assert!(script.contains("sudo -n true"));
        assert!(!script.contains("curl"), "server.sh comes on stdin, not from the network");
        assert!(remote_script(Some("/home/alice/hive5")).contains("--print-setup-token --dir '/home/alice/hive5'\n"));
        assert!(remote_command(None).starts_with("sh -c '"));
        assert!(SERVER_SH.contains("print_setup_token()"), "the bundled server.sh knows --print-setup-token");
    }

    #[test]
    fn failures_map_to_codes() {
        let code = |c: Option<i32>, out: &str, err: &str| match read_failure(c, out, err) {
            CommandError::Vps { code, .. } => code,
            other => panic!("{other:?}"),
        };
        assert_eq!(code(Some(3), "", "hive5: no running Hive5 server found"), VpsErrorCode::NoHive5Server);
        assert_eq!(code(Some(4), "", "already"), VpsErrorCode::AlreadySetUp);
        assert_eq!(code(Some(5), "", "none"), VpsErrorCode::SetupTokenNotFound);
        assert_eq!(code(Some(6), "", "several"), VpsErrorCode::SeveralServers);
        assert_eq!(code(Some(7), "", "down"), VpsErrorCode::ServerNotReady);
        assert_eq!(code(Some(2), "", "usage"), VpsErrorCode::InvalidArgs);
        assert_eq!(code(Some(90), &format!("{MARKER}error:sudoPasswordRequired\n"), ""), VpsErrorCode::SudoPasswordRequired);
        assert_eq!(code(Some(1), "", "sudo: a password is required"), VpsErrorCode::SudoPasswordRequired);
        assert_eq!(code(Some(93), &format!("{MARKER}error:sudoMissing\n"), ""), VpsErrorCode::SudoMissing);
        assert_eq!(code(Some(255), "", "Host key verification failed."), VpsErrorCode::HostKeyUnknown);
        assert_eq!(code(Some(255), "", "Permission denied (publickey)."), VpsErrorCode::AuthFailed);
        assert_eq!(code(Some(1), "", "boom"), VpsErrorCode::SshFailed);
        assert_eq!(code(Some(0), "nothing", ""), VpsErrorCode::SetupTokenNotFound);
    }

    #[test]
    fn error_details_never_carry_a_setup_token() {
        let err = read_failure(Some(1), "", &format!("leaked {TOKEN} here"));
        assert!(!err.message().contains("0123456789abcdef"), "{}", err.message());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn reads_the_token_through_sh() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("hive5-setup-ssh-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let docker = dir.join("docker");
        std::fs::write(
            &docker,
            "#!/bin/sh\ncase $1 in\n  info) exit 0 ;;\n  ps) printf 'c1\\n' ;;\n  exec) case $3 in node) printf '%s\\n' \"$FAKE_NEEDS\" ;; esac ;;\n  inspect) case $3 in *Config.Env*) printf 'HIVE_SETUP_TOKEN=%s\\n' \"$FAKE_TOKEN\" ;; esac ;;\nesac\nexit 0\n",
        )
        .unwrap();
        std::fs::set_permissions(&docker, std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = format!("{}:{}", dir.display(), std::env::var("PATH").unwrap_or_default());
        let run = |needs: &str| {
            let args: Vec<OsString> = vec![
                format!("PATH={path}").into(),
                format!("FAKE_NEEDS={needs}").into(),
                format!("FAKE_TOKEN={TOKEN}").into(),
                "sh".into(),
                "-c".into(),
                remote_script(None).into(),
            ];
            async move { run_read(Path::new("/usr/bin/env"), &args, Duration::from_secs(30)).await }
        };
        assert_eq!(run("yes").await.unwrap(), TOKEN);
        match run("no").await.unwrap_err() {
            CommandError::Vps { code, message } => {
                assert_eq!(code, VpsErrorCode::AlreadySetUp);
                assert!(!message.contains(TOKEN));
            }
            other => panic!("{other:?}"),
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    #[ignore = "needs a throwaway SSH host: apps/desktop/src-tauri/scripts/e2e-setup-token-ssh.sh"]
    async fn e2e_reads_the_token_over_ssh() {
        use sha2::Digest as _;
        let env = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("{k} is not set"));
        let host = env("HIVE5_E2E_HOST");
        let known_hosts = std::path::PathBuf::from(env("HIVE5_E2E_KNOWN_HOSTS"));
        let probe = vps::probe(&host, &known_hosts).await.expect("probe");
        if !probe.trusted {
            let fingerprint = env("HIVE5_E2E_FINGERPRINT");
            assert!(probe.keys.iter().any(|k| k.fingerprint == fingerprint), "the host offers the confirmed key");
            vps::trust_host(&host, &fingerprint, &known_hosts).await.expect("trust");
            let again = vps::probe(&host, &known_hosts).await.expect("probe after trust");
            assert!(again.trusted);
        }
        let dir = std::env::var("HIVE5_E2E_DIR").ok().filter(|d| !d.is_empty());
        let result = read_setup_token(&host, dir, &known_hosts).await;
        let expect = env("HIVE5_E2E_EXPECT");
        match (expect.split_once(':'), result) {
            (Some(("sha256", want)), Ok(token)) => {
                assert!(valid_setup_token(&token));
                let got: String = sha2::Sha256::digest(token.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
                assert_eq!(got, want, "the token read over ssh is the server's");
            }
            (Some(("error", want)), Err(CommandError::Vps { code, message })) => {
                let got = serde_json::to_value(code).unwrap();
                assert_eq!(got, serde_json::Value::String(want.into()), "{message}");
                assert!(!message.contains("hive_setup_") || message.contains("hive_setup_***"), "{message}");
            }
            (_, other) => panic!("expected {expect}, got {:?}", other.map(|_| "a token")),
        }
    }
}
