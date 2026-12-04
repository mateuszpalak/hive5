//! Install the Hive5 server on the person's own Linux server over SSH (PLQ-588, part of PLQ-581,
//! D64): "Set up on your own server (VPS)" in the desktop app's first run, without a terminal.
//!
//! The SSH rules are the ones of `vps.rs` (and reuse its code): the host is validated
//! ([`Target::parse`]), its key must be one the person confirmed (`vps_probe` / `vps_trust_host`,
//! `StrictHostKeyChecking=yes`), login only with keys (`BatchMode=yes`, no passwords), root only
//! through `sudo -n` (D64 e1: a sudo that wants a password stops the install with
//! `sudoPasswordRequired` and the wizard shows the one command to run in a terminal instead).
//!
//! **A fixed remote command.** What runs on the host is [`ServerPlan::remote_script`]: a short `sh`
//! script that stores `server.sh` (the copy this app was built with,
//! [`crate::setup_token_ssh::SERVER_SH`], sent on ssh's stdin) and `compose.yml` (also the app's
//! own copy, [`COMPOSE_YML`], in a here-document) in a private temp dir and runs
//! `server.sh --url URL --compose-file FILE [--install-docker]`. Neither file is downloaded, so the
//! install works before hive5.run serves them and cannot be swapped on the way. The only values
//! from the webview are the public URL (validated, single-quoted) and the "install Docker" tick.
//! No secret goes in either direction: the setup token stays on the host; the app reads it
//! afterwards with `vps_read_setup_token` (PLQ-585), which never shows it.
//!
//! **How this computer reaches the server.** `server.sh` publishes the server on 127.0.0.1:3000
//! of the host only (never plain HTTP on a public interface). The app then needs an HTTPS address:
//!
//! - **Tailscale** (no `public_url`): the host must be in a tailnet with HTTPS certificates
//!   enabled. The script reads the host's certificate name from `tailscale status --json`
//!   (`CertDomains`), installs with `--url https://<name>` and runs
//!   `tailscale serve --bg http://127.0.0.1:<port>`, which terminates TLS with the tailnet's Let's
//!   Encrypt certificate. Only machines in the tailnet reach it; this computer must be one of them.
//!   An existing `tailscale serve` configuration for something else is never replaced.
//! - **Own address** (`public_url`, `https://` only): the person's reverse proxy (Caddy, nginx)
//!   or DNS points at 127.0.0.1:3000 on the host; the app waits until that address answers.
//!
//! The streamed output has any `hive_setup_...` value masked ([`crate::vps::redact`]): server.sh
//! prints the setup link at the end.

use std::ffi::OsString;
use std::path::Path;

use crate::error::{CommandError, CommandResult, VpsErrorCode};
use crate::ipc::{VpsServerInstallArgs, VpsServerInstallResult};
use crate::setup_token_ssh::SERVER_SH;
use crate::vps::{self, shell_quote, vps_err, InstallEvent, Target, VpsManager, EXIT_SUDO_MISSING, EXIT_SUDO_PASSWORD, MARKER, NEWLINE_ESCAPE};

/// `apps/landing/public/compose.yml` (= `deploy/compose.yml`) as this app was built with it
pub const COMPOSE_YML: &str = include_str!("../../../landing/public/compose.yml");

/// the end of the here-document that carries compose.yml (never a line of it: checked in a test)
const COMPOSE_EOF: &str = "HIVE5_COMPOSE_EOF";
/// where server.sh installs by default; the wizard does not change it
const INSTALL_DIR: &str = "/opt/hive5";
/// the marker line with the address the server was set up with (`hive5-desktop: url:https://...`)
const URL_MARKER: &str = "url:";

/// exit codes of the remote script (next to vps.rs's 90-94)
const EXIT_DOCKER_MISSING: i32 = 95;
const EXIT_TAILSCALE_UNAVAILABLE: i32 = 96;
const EXIT_TAILSCALE_HTTPS: i32 = 97;
const EXIT_TAILSCALE_SERVE: i32 = 98;

/// The validated install arguments.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerPlan {
    /// the server's own https address; None: publish it on the tailnet
    pub public_url: Option<String>,
    pub install_docker: bool,
}

fn invalid_args(why: &str) -> CommandError {
    vps_err(VpsErrorCode::InvalidArgs, why)
}

/// `https://host[:port]`: what [`vps::validate_server_url`] accepts, https only and without a path
/// (the server is served at the root of its address).
pub fn validate_public_url(raw: &str) -> CommandResult<String> {
    let url = vps::validate_server_url(raw.trim())?;
    let parsed = url::Url::parse(&url).map_err(|e| invalid_args(&format!("the server address is invalid: {e}")))?;
    if parsed.scheme() != "https" {
        return Err(invalid_args("the server address must start with https:// (or use Tailscale)"));
    }
    if parsed.path() != "/" && !parsed.path().is_empty() {
        return Err(invalid_args("the server address must not have a path"));
    }
    Ok(url)
}

impl ServerPlan {
    pub fn from_args(args: VpsServerInstallArgs) -> CommandResult<Self> {
        let public_url = args.public_url.filter(|u| !u.trim().is_empty()).map(|u| validate_public_url(&u)).transpose()?;
        Ok(Self { public_url, install_docker: args.install_docker.unwrap_or(false) })
    }

    /// The POSIX sh script run on the host. Every value is single-quoted or fixed; server.sh comes
    /// on stdin, compose.yml in a quoted here-document (no expansion inside).
    pub fn remote_script(&self) -> String {
        let docker_check = if self.install_docker {
            String::new()
        } else {
            "if ! command -v docker >/dev/null 2>&1 || ! $S docker compose version >/dev/null 2>&1; then say error:dockerMissing; exit @DOCKER@; fi\n"
                .to_string()
        };
        let address = match &self.public_url {
            Some(u) => format!("url={}\n", shell_quote(u)),
            // the host's name in the tailnet's HTTPS certificate (empty when HTTPS is off)
            None => "say step:tailscale
command -v tailscale >/dev/null 2>&1 || { say error:tailscaleUnavailable; exit @TS@; }
ts=$($S tailscale status --json 2>/dev/null | tr -d '[:space:]' || true)
case $ts in *'\"BackendState\":\"Running\"'*) ;; *) say error:tailscaleUnavailable; exit @TS@ ;; esac
name=$(printf '%s' \"$ts\" | sed -n 's/.*\"CertDomains\":\\[\"\\([A-Za-z0-9.-]*\\)\".*/\\1/p')
case $name in '' | *[!A-Za-z0-9.-]*) say error:tailscaleHttpsDisabled; exit @HTTPS@ ;; esac
url=\"https://$name\"
"
            .to_string(),
        };
        let publish = if self.public_url.is_some() {
            String::new()
        } else {
            // publish 127.0.0.1:<port> on the tailnet over HTTPS; never replace another serve config
            "say step:publish
p=$($S sed -n 's/^HIVE_PORT=//p' @DIR@/.env 2>/dev/null | tail -n 1)
case $p in '' | *[!0-9]*) p=3000 ;; esac
cur=$($S tailscale serve status 2>/dev/null || true)
case $cur in
  *\"127.0.0.1:$p\"* | *\"localhost:$p\"*) ;;
  *'://'*) say error:tailscaleServeBusy; exit @SERVE@ ;;
  *)
    T=''
    if command -v timeout >/dev/null 2>&1; then T='timeout 120'; fi
    $S $T tailscale serve --bg \"http://127.0.0.1:$p\" </dev/null || { say error:tailscaleServeFailed; exit @SERVE@; }
    ;;
esac
"
            .to_string()
        };
        let docker_flag = if self.install_docker { " --install-docker" } else { "" };
        let script = "set -eu
umask 077
say() { printf '@MARKER@%s@NL@' \"$1\"; }
say step:check
if [ \"$(id -u)\" = 0 ]; then S=''
else
  command -v sudo >/dev/null 2>&1 || { say error:sudoMissing; exit @NOSUDO@; }
  sudo -n true 2>/dev/null || { say error:sudoPasswordRequired; exit @SUDO@; }
  S='sudo -n'
fi
@DOCKER_CHECK@@ADDRESS@d=$(mktemp -d)
trap 'rm -rf \"$d\"' EXIT
cat >\"$d/server.sh\"
cat >\"$d/compose.yml\" <<'@EOF@'
@COMPOSE@@EOF@
chmod 755 \"$d\"
chmod 644 \"$d/server.sh\" \"$d/compose.yml\"
say step:server
$S sh \"$d/server.sh\" --url \"$url\" --compose-file \"$d/compose.yml\"@DOCKER_FLAG@
@PUBLISH@say \"@URL_MARKER@$url\"
say step:done
";
        let compose = if COMPOSE_YML.ends_with('\n') { COMPOSE_YML.to_string() } else { format!("{COMPOSE_YML}\n") };
        // the placeholders of the parts first, then the values they use
        script
            .replace("@DOCKER_CHECK@", &docker_check)
            .replace("@ADDRESS@", &address)
            .replace("@PUBLISH@", &publish)
            .replace("@DOCKER_FLAG@", docker_flag)
            .replace("@MARKER@", MARKER)
            .replace("@NL@", NEWLINE_ESCAPE)
            .replace("@NOSUDO@", &EXIT_SUDO_MISSING.to_string())
            .replace("@SUDO@", &EXIT_SUDO_PASSWORD.to_string())
            .replace("@DOCKER@", &EXIT_DOCKER_MISSING.to_string())
            .replace("@TS@", &EXIT_TAILSCALE_UNAVAILABLE.to_string())
            .replace("@HTTPS@", &EXIT_TAILSCALE_HTTPS.to_string())
            .replace("@SERVE@", &EXIT_TAILSCALE_SERVE.to_string())
            .replace("@DIR@", INSTALL_DIR)
            .replace("@URL_MARKER@", URL_MARKER)
            .replace("@EOF@", COMPOSE_EOF)
            // last: compose.yml is data and is never scanned for placeholders
            .replace("@COMPOSE@", &compose)
    }

    /// The remote command ssh sends: the script under `sh -c`, whatever the login shell.
    pub fn remote_command(&self) -> String {
        format!("sh -c {}", shell_quote(&self.remote_script()))
    }

    /// The address the script reported (`hive5-desktop: url:...` in the output), checked: https,
    /// the public URL that was asked for, or a tailnet (`*.ts.net`) name.
    pub fn server_url(&self, tail: &[String]) -> CommandResult<String> {
        let prefix = format!("{MARKER}{URL_MARKER}");
        let reported = tail
            .iter()
            .rev()
            .find_map(|l| l.trim().strip_prefix(&prefix))
            .ok_or_else(|| vps_err(VpsErrorCode::InstallFailed, "the installer did not report the server address"))?;
        let url = validate_public_url(reported)
            .map_err(|_| vps_err(VpsErrorCode::InstallFailed, format!("the installer reported an unexpected server address: {reported}")))?;
        let ok = match &self.public_url {
            Some(want) => &url == want,
            None => url::Url::parse(&url).ok().and_then(|u| u.host_str().map(|h| h.ends_with(".ts.net"))).unwrap_or(false),
        };
        if !ok {
            return Err(vps_err(VpsErrorCode::InstallFailed, format!("the installer reported an unexpected server address: {url}")));
        }
        Ok(url)
    }
}

/// Run the server install `bin args` (ssh in the app; `sh` in tests) with `server_sh` on stdin.
#[allow(clippy::too_many_arguments)] // one call site plus tests, like `vps::run_install`
pub async fn run_server_install(
    plan: &ServerPlan,
    bin: &Path,
    args: &[OsString],
    server_sh: &str,
    install_id: &str,
    cancel: std::sync::Arc<tokio::sync::Notify>,
    timeout: std::time::Duration,
    emit: &(dyn Fn(InstallEvent) + Send + Sync),
) -> CommandResult<VpsServerInstallResult> {
    // runner.sh lines are server.sh's host runner (PLQ-590): a warning there, not a failed install
    let done = vps::run_install_with(bin, args, server_sh.as_bytes().to_vec(), &[], install_id, cancel, timeout, false, emit).await?;
    let server_url = plan.server_url(&done.tail)?;
    Ok(VpsServerInstallResult { install_id: done.install_id, server_url, tail: done.tail })
}

/// Install the Hive5 server on `host` (`[user@]host[:port]`, its key trusted before).
pub async fn install_server(
    mgr: &VpsManager,
    host: &str,
    install_id: &str,
    args: VpsServerInstallArgs,
    app_known_hosts: &Path,
    emit: &(dyn Fn(InstallEvent) + Send + Sync),
) -> CommandResult<VpsServerInstallResult> {
    if !vps::valid_install_id(install_id) {
        return Err(CommandError::invalid("installId: 1-64 letters, digits, - or _"));
    }
    let target = Target::parse(host)?;
    let plan = ServerPlan::from_args(args)?;
    let bin = vps::ssh_bin()?;
    let ssh = vps::ssh_args(&target, app_known_hosts, &plan.remote_command())?;
    let (_running, cancel) = mgr.begin(install_id)?;
    log::info!(
        "ssh: installing the Hive5 server on {} ({}, docker install {})",
        target.display(),
        plan.public_url.as_deref().unwrap_or("tailnet address"),
        if plan.install_docker { "on" } else { "off" }
    );
    let result = run_server_install(&plan, &bin, &ssh, SERVER_SH, install_id, cancel, vps::INSTALL_TIMEOUT, emit).await;
    match &result {
        Ok(r) => log::info!("ssh: Hive5 server installed on {} at {}", target.display(), r.server_url),
        Err(e) => log::warn!("ssh: server install on {} failed: {}", target.display(), vps::redact(e.message(), &[])),
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vps::InstallStep;

    fn plan(public_url: Option<&str>, install_docker: bool) -> ServerPlan {
        ServerPlan::from_args(VpsServerInstallArgs { public_url: public_url.map(str::to_string), install_docker: Some(install_docker) }).unwrap()
    }

    #[test]
    fn public_urls_are_https_without_a_path() {
        assert_eq!(validate_public_url("https://hive.example.com/").unwrap(), "https://hive.example.com");
        assert_eq!(validate_public_url(" https://hive.example.com:8443 ").unwrap(), "https://hive.example.com:8443");
        for bad in [
            "http://hive.example.com",
            "http://100.101.1.2:3000",
            "https://hive.example.com/app",
            "https://user:pw@hive.example.com",
            "https://hive.example.com/?x=1",
            "https://hive.example.com/#setup=x",
            "https://hive.example.com/$(id)",
            "ftp://hive.example.com",
            "hive.example.com",
        ] {
            let err = validate_public_url(bad).unwrap_err();
            assert!(matches!(err, CommandError::Vps { code: VpsErrorCode::InvalidArgs, .. }), "{bad:?}");
        }
        assert_eq!(ServerPlan::from_args(VpsServerInstallArgs { public_url: Some("  ".into()), install_docker: None }).unwrap(), plan(None, false));
    }

    #[test]
    fn the_remote_command_is_fixed() {
        // the script without the compose file it carries (data, checked below)
        let tailnet = plan(None, false).remote_script().replace(COMPOSE_YML, "");
        assert!(tailnet.contains("sudo -n true"));
        assert!(tailnet.contains("say error:dockerMissing"), "Docker is checked when it may not be installed");
        assert!(!tailnet.contains("--install-docker"), "--install-docker only when ticked");
        assert!(tailnet.contains("$S sh \"$d/server.sh\" --url \"$url\" --compose-file \"$d/compose.yml\"\n"));
        assert!(tailnet.contains("tailscale serve --bg \"http://127.0.0.1:$p\""));
        assert!(tailnet.contains("\"CertDomains\""));
        assert!(!tailnet.contains("curl") && !tailnet.contains("wget"), "nothing is downloaded by the script itself");
        assert!(!tailnet.contains('@'), "every placeholder is filled: {}", tailnet.lines().find(|l| l.contains('@')).unwrap_or_default());

        let own = plan(Some("https://hive.example.com"), true).remote_script();
        assert!(own.contains("url='https://hive.example.com'\n"));
        assert!(own.contains("--compose-file \"$d/compose.yml\" --install-docker\n"));
        assert!(!own.contains("say error:dockerMissing"));
        assert!(!own.contains("tailscale"), "an own address never touches Tailscale");
        assert!(plan(None, false).remote_command().starts_with("sh -c '"));
    }

    #[test]
    fn compose_yml_travels_unchanged() {
        assert!(COMPOSE_YML.contains("ghcr.io/mateuszpalak/hive5-server"));
        assert!(!COMPOSE_YML.lines().any(|l| l.trim() == COMPOSE_EOF), "the here-document cannot end early");
        let script = plan(None, false).remote_script();
        let start = script.find(&format!("<<'{COMPOSE_EOF}'\n")).unwrap() + COMPOSE_EOF.len() + 5;
        let end = script.rfind(&format!("\n{COMPOSE_EOF}\n")).unwrap() + 1;
        assert_eq!(&script[start..end], COMPOSE_YML);
        assert!(SERVER_SH.contains("--compose-file) "), "the bundled server.sh knows --compose-file");
    }

    #[test]
    fn the_reported_address_is_checked() {
        let line = |u: &str| vec!["noise".to_string(), format!("{MARKER}{URL_MARKER}{u}")];
        assert_eq!(plan(None, false).server_url(&line("https://hive.example-a.ts.net")).unwrap(), "https://hive.example-a.ts.net");
        assert!(plan(None, false).server_url(&line("https://evil.example.com")).is_err());
        assert!(plan(None, false).server_url(&line("http://hive.example-a.ts.net")).is_err());
        let own = plan(Some("https://hive.example.com"), false);
        assert_eq!(own.server_url(&line("https://hive.example.com")).unwrap(), "https://hive.example.com");
        assert!(own.server_url(&line("https://other.example.com")).is_err());
        assert!(own.server_url(&["no marker".to_string()]).is_err());
    }

    /// The real script through a real `sh` with fake `sudo`, `docker` and `tailscale` on PATH and a
    /// fake server.sh on stdin (the real one is tested in `installers.test.ts` and end to end).
    #[cfg(unix)]
    #[tokio::test]
    async fn runs_through_sh() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::{Arc, Mutex};
        let dir = std::env::temp_dir().join(format!("hive5-server-ssh-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let bin = |name: &str, body: &str| {
            let p = dir.join(name);
            std::fs::write(&p, format!("#!/bin/sh\n{body}")).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        let log = dir.join("log");
        bin("sudo", "[ \"$1\" = -n ] && shift\nexec \"$@\"\n");
        bin("docker", "[ \"$FAKE_DOCKER\" = yes ] || exit 1\nexit 0\n");
        bin(
            "tailscale",
            &format!(
                "case $1 in\n  status) [ \"$FAKE_TS\" = https ] && printf '{{\\n  \"BackendState\": \"Running\",\\n  \"CertDomains\": [\\n    \"hive.example-a.ts.net\"\\n  ]\\n}}\\n' || printf '{{\"BackendState\":\"Running\",\"CertDomains\":null}}' ;;\n  serve) [ \"$2\" = status ] && {{ printf '%s' \"$FAKE_SERVE\"; exit 0; }}; echo \"serve $*\" >>{log} ;;\nesac\n",
                log = log.display()
            ),
        );
        // like server.sh when the host runner's hive5-core download fails (PLQ-591): runner.sh's
        // error, then server.sh's warning, and still exit 0 with the server running
        let fake_server_sh = format!(
            "echo \"server.sh $*\" >>{}\necho 'hive5: could not read https://hive5.run/download/core/LATEST' >&2\necho 'hive5: warning: the runner on this host was not set up (runner.sh exit 1; see above).' >&2\necho '  setup link:   https://x/#setup=hive_setup_0123456789abcdef0123456789abcdef'\n",
            log.display()
        );
        let path = format!("{}:{}", dir.display(), std::env::var("PATH").unwrap_or_default());
        let run = |p: ServerPlan, env: Vec<(&'static str, &'static str)>| {
            let path = path.clone();
            let fake = fake_server_sh.clone();
            async move {
                let mut args: Vec<OsString> = vec![format!("PATH={path}").into()];
                args.extend(env.iter().map(|(k, v)| OsString::from(format!("{k}={v}"))));
                args.extend(["sh".into(), "-c".into(), p.remote_script().into()]);
                let events = Arc::new(Mutex::new(Vec::new()));
                let sink = events.clone();
                let emit = move |e: InstallEvent| sink.lock().unwrap().push(e);
                let r = run_server_install(
                    &p,
                    Path::new("/usr/bin/env"),
                    &args,
                    &fake,
                    "t1",
                    Arc::new(tokio::sync::Notify::new()),
                    std::time::Duration::from_secs(30),
                    &emit,
                )
                .await;
                let events = events.lock().unwrap().clone();
                (r, events)
            }
        };

        // a tailnet with HTTPS: installs with the certificate name, publishes it with tailscale serve
        let (r, events) = run(plan(None, false), vec![("FAKE_DOCKER", "yes"), ("FAKE_TS", "https"), ("FAKE_SERVE", "No serve config")]).await;
        assert_eq!(r.unwrap().server_url, "https://hive.example-a.ts.net");
        let logged = std::fs::read_to_string(&log).unwrap();
        assert!(logged.contains("server.sh --url https://hive.example-a.ts.net --compose-file /"), "{logged}");
        assert!(logged.contains("serve serve --bg http://127.0.0.1:3000"), "{logged}");
        let steps: Vec<InstallStep> = events.iter().filter_map(|e| if let InstallEvent::Step { step, .. } = e { Some(*step) } else { None }).collect();
        assert_eq!(steps, [InstallStep::Connect, InstallStep::Check, InstallStep::Tailscale, InstallStep::Server, InstallStep::Publish, InstallStep::Done]);
        for e in &events {
            if let InstallEvent::Line { text, .. } = e {
                assert!(!text.contains("0123456789abcdef"), "the setup token is masked: {text}");
            }
        }

        // already published by an earlier run: not published again
        std::fs::remove_file(&log).unwrap();
        let (r, _) = run(
            plan(None, false),
            vec![("FAKE_DOCKER", "yes"), ("FAKE_TS", "https"), ("FAKE_SERVE", "https://hive.example-a.ts.net\n|-- / proxy http://127.0.0.1:3000")],
        )
        .await;
        assert!(r.is_ok());
        assert!(!std::fs::read_to_string(&log).unwrap().contains("serve serve"));

        let code = |r: CommandResult<VpsServerInstallResult>| match r {
            Err(CommandError::Vps { code, .. }) => code,
            other => panic!("{other:?}"),
        };
        // something else is published: never replaced
        let (r, _) = run(
            plan(None, false),
            vec![("FAKE_DOCKER", "yes"), ("FAKE_TS", "https"), ("FAKE_SERVE", "https://hive.example-a.ts.net\n|-- / proxy http://127.0.0.1:8080")],
        )
        .await;
        assert_eq!(code(r), VpsErrorCode::TailscaleServeBusy);
        let (r, _) = run(plan(None, false), vec![("FAKE_DOCKER", "yes"), ("FAKE_TS", "nohttps")]).await;
        assert_eq!(code(r), VpsErrorCode::TailscaleHttpsDisabled);
        let (r, _) = run(plan(None, false), vec![("FAKE_DOCKER", "no"), ("FAKE_TS", "https")]).await;
        assert_eq!(code(r), VpsErrorCode::DockerMissing);

        // an own address with --install-docker: no Docker check, no Tailscale
        std::fs::remove_file(&log).unwrap();
        let (r, _) = run(plan(Some("https://hive.example.com"), true), vec![("FAKE_DOCKER", "no")]).await;
        assert_eq!(r.unwrap().server_url, "https://hive.example.com");
        let logged = std::fs::read_to_string(&log).unwrap();
        assert!(logged.contains("server.sh --url https://hive.example.com --compose-file /") && logged.contains("--install-docker"), "{logged}");
        assert!(!logged.contains("serve serve"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// End to end over a real ssh against a throwaway host (scripts/e2e-server-install-ssh.sh
    /// starts one): confirm the host key, install the server with the bundled server.sh, read the
    /// setup token. Never point it at a real server.
    ///
    /// HIVE5_E2E_HOST `user@host:port`; HIVE5_E2E_FINGERPRINT the host key to confirm;
    /// HIVE5_E2E_KNOWN_HOSTS the app's known_hosts file for the test; HIVE5_E2E_PUBLIC_URL the
    /// https address to install with (empty: the tailnet); HIVE5_E2E_INSTALL_DOCKER `1` to tick
    /// "install Docker"; HIVE5_E2E_EXPECT `ok` (then the setup token is read and its SHA-256, never
    /// the token, written to HIVE5_E2E_TOKEN_OUT), `ok-tailnet` (a `*.ts.net` address) or
    /// `error:<code>`.
    #[tokio::test]
    #[ignore = "needs a throwaway SSH host: apps/desktop/src-tauri/scripts/e2e-server-install-ssh.sh"]
    async fn e2e_installs_the_server_over_ssh() {
        use sha2::Digest as _;
        let env = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("{k} is not set"));
        let host = env("HIVE5_E2E_HOST");
        let known_hosts = std::path::PathBuf::from(env("HIVE5_E2E_KNOWN_HOSTS"));
        let probe = vps::probe(&host, &known_hosts).await.expect("probe");
        if !probe.trusted {
            let fingerprint = env("HIVE5_E2E_FINGERPRINT");
            assert!(probe.keys.iter().any(|k| k.fingerprint == fingerprint), "the host offers the confirmed key");
            vps::trust_host(&host, &fingerprint, &known_hosts).await.expect("trust");
        }
        let public_url = std::env::var("HIVE5_E2E_PUBLIC_URL").ok().filter(|u| !u.is_empty());
        let args =
            VpsServerInstallArgs { public_url: public_url.clone(), install_docker: Some(std::env::var("HIVE5_E2E_INSTALL_DOCKER").as_deref() == Ok("1")) };
        let mgr = VpsManager::default();
        let emit = |e: InstallEvent| {
            if let InstallEvent::Line { text, .. } = &e {
                assert!(!text.contains("hive_setup_") || text.contains("hive_setup_***"), "{text}");
                println!("  | {text}");
            }
        };
        let result = install_server(&mgr, &host, "e2e", args, &known_hosts, &emit).await;
        match (env("HIVE5_E2E_EXPECT").as_str(), result) {
            ("ok-tailnet", Ok(done)) => assert!(done.server_url.starts_with("https://") && done.server_url.ends_with(".ts.net"), "{}", done.server_url),
            ("ok", Ok(done)) => {
                assert_eq!(Some(done.server_url), public_url);
                let token = crate::setup_token_ssh::read_setup_token(&host, None, &known_hosts).await.expect("read the setup token");
                let sha: String = sha2::Sha256::digest(token.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
                std::fs::write(env("HIVE5_E2E_TOKEN_OUT"), sha).unwrap();
            }
            (want, Err(CommandError::Vps { code, message })) if want.starts_with("error:") => {
                assert_eq!(serde_json::to_value(code).unwrap(), serde_json::Value::String(want["error:".len()..].into()), "{message}");
            }
            (want, other) => panic!("expected {want}, got {:?}", other.map(|d| d.server_url)),
        }
    }
}
