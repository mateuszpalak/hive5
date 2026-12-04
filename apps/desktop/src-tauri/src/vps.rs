//! Install the Hive5 runner on a VPS over the system `ssh` (PLQ-533, part of "Add VPS", PLQ-507).
//!
//! Flow: `vps_probe` scans the host keys (`ssh-keyscan`) and shows their SHA256 fingerprints; the
//! user compares one with the VPS and confirms it; `vps_trust_host` stores exactly that key in the
//! app's own known_hosts; `vps_probe` again checks that key login works; `vps_install_runner` runs
//! the installer and streams its output.
//!
//! Security rules (AGENTS.md §6, D27):
//!
//! - **No local shell.** `ssh`, `ssh-keyscan` and `ssh-keygen` run with a direct argv, never
//!   `sh -c`. The host is validated strictly ([`Target::parse`]): `[user@]host[:port]` with a
//!   hostname, IPv4, `[IPv6]` or MagicDNS name; nothing that starts with `-`, no whitespace or
//!   shell metacharacters. ssh gets `--` before the host on top of that.
//! - **Host keys.** Always `StrictHostKeyChecking=yes`. `UserKnownHostsFile` is the app's file
//!   (`<app data>/ssh/known_hosts`) plus the user's `~/.ssh/known_hosts`, so a host the user already
//!   trusts works too, and ssh never writes to either (`UpdateHostKeys=no`). The app writes only the
//!   keyscan line whose fingerprint the user confirmed. Host names in the app's file are **not
//!   hashed**: the app reads the file back to tell "trusted" from "key changed", and the hosts are
//!   the ones the user typed into the app anyway. The file is mode 0600 in a 0700 directory.
//! - **No passwords.** `BatchMode=yes`, `PasswordAuthentication=no`,
//!   `KbdInteractiveAuthentication=no`: login uses ssh-agent / `~/.ssh` keys / `~/.ssh/config` /
//!   Tailscale SSH. Root only through `sudo -n`; when sudo wants a password the install stops with
//!   `sudoPasswordRequired` and the UI shows the copy-paste command instead.
//! - **Secrets over stdin.** The remote command is built only from validated values, each in POSIX
//!   single quotes ([`shell_quote`]). The pairing token and the Tailscale auth key never appear in
//!   an argv (local or remote): they are the first two lines on ssh's stdin, read by the remote
//!   script and piped into `runner.sh --token-stdin [--tailscale-auth-key-stdin]` (the flags of
//!   `runnerInstallStdinFlags` in `packages/contracts/src/runner-install.ts`); runner.sh itself
//!   joins the tailnet before pairing (PLQ-532). Because `runner.sh` then reads the secrets from
//!   stdin, the script downloads `runner.sh` to a private temp dir instead of `curl ... | sh`
//!   (whose stdin is the script itself).
//! - Output lines streamed to the webview are bounded and have the token, the auth key and any
//!   `hive_rpt_...` / `tskey-...` value masked. Cancel and the overall timeout kill the local process
//!   group (ssh and a `ProxyCommand`); the remote installer is safe to run again.
//!
//! - **Installer not published.** When the VPS cannot download `runner.sh` (or runner.sh cannot
//!   download `hive5-core`) from hive5.run, the install stops with `installerUnavailable` before
//!   the pairing token is used (PLQ-584; publishing is PLQ-579). The app does not upload a
//!   `runner.sh` of its own: it ships no Linux `hive5-core`, so runner.sh would fail on the next
//!   download anyway.
//!
//! The remote side runs `sh -c '<script>'` through the user's login shell, which must accept POSIX
//! single quotes (sh, bash, zsh, dash, fish). A host that is only an alias in `~/.ssh/config`
//! cannot be scanned (ssh-keyscan does not read the config): use its real name or address.

use std::ffi::OsString;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use serde::Serialize;
use sha2::Digest as _;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};

use crate::error::{CommandError, CommandResult, VpsErrorCode};
use crate::ipc::{VpsHostKey, VpsInstallArgs, VpsInstallResult, VpsLoginCheck, VpsProbe};

/// the installer every install runs (PLQ-506); `runner.sh` itself downloads `hive5-core`
pub const RUNNER_URL: &str = "https://hive5.run/runner.sh";
/// Tauri event with [`InstallEvent`]s
pub const INSTALL_EVENT: &str = "vps://install";

const KEYSCAN_TIMEOUT: Duration = Duration::from_secs(20);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(40);
const KEYGEN_TIMEOUT: Duration = Duration::from_secs(10);
pub const INSTALL_TIMEOUT: Duration = Duration::from_secs(20 * 60);
const CONNECT_TIMEOUT_SECS: u32 = 15;
const MAX_CAPTURE: u64 = 256 * 1024;
/// one streamed line at most (characters)
const MAX_LINE: usize = 2000;
/// streamed lines per install at most; the rest is read and dropped
const MAX_LINES: usize = 5000;
/// lines kept for the result / error message
const TAIL_LINES: usize = 20;
/// exit codes of the remote script (before runner.sh runs)
pub(crate) const EXIT_SUDO_PASSWORD: i32 = 90;
const EXIT_CURL_MISSING: i32 = 92;
pub(crate) const EXIT_SUDO_MISSING: i32 = 93;
/// runner.sh could not be downloaded (PLQ-584: hive5.run does not serve it yet, or is unreachable)
const EXIT_INSTALLER_UNAVAILABLE: i32 = 94;
/// runner.sh: the server rejected the pairing token
const EXIT_TOKEN_REJECTED: i32 = 4;
/// runner.sh: joining the tailnet failed (PLQ-532)
const EXIT_TAILSCALE_FAILED: i32 = 5;
/// prefix of the remote script's own status lines (`hive5-desktop: step:download`)
pub(crate) const MARKER: &str = "hive5-desktop: ";

pub(crate) fn vps_err(code: VpsErrorCode, message: impl Into<String>) -> CommandError {
    CommandError::vps(code, message)
}

// ---------------------------------------------------------------------------------------------
// processes
// ---------------------------------------------------------------------------------------------

/// `name` (with `.exe` on Windows) in PATH plus the usual install locations, then `extra`.
pub fn find_bin(name: &str, extra: &[PathBuf]) -> Option<PathBuf> {
    let exts: &[&str] = if cfg!(windows) { &[".exe", ""] } else { &[""] };
    let mut dirs = crate::local_server::search_dirs();
    if cfg!(windows) {
        let root = std::env::var("SystemRoot").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| r"C:\Windows".into());
        dirs.push(PathBuf::from(root).join("System32").join("OpenSSH"));
    }
    dirs.iter().flat_map(|d| exts.iter().map(move |e| d.join(format!("{name}{e}")))).chain(extra.iter().cloned()).find(|p| p.is_file())
}

#[derive(Debug)]
pub struct Output {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

async fn read_bounded<R: AsyncRead + Unpin>(reader: Option<R>, max: u64) -> Vec<u8> {
    let Some(mut reader) = reader else { return Vec::new() };
    let mut buf = Vec::new();
    let _ = (&mut reader).take(max).read_to_end(&mut buf).await;
    let _ = tokio::io::copy(&mut reader, &mut tokio::io::sink()).await;
    buf
}

fn command(bin: &Path, args: &[OsString]) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(bin);
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    if let Ok(path) = std::env::join_paths(crate::local_server::search_dirs()) {
        cmd.env("PATH", path);
    }
    // a GUI app has no terminal; make sure ssh never tries a password prompt helper either
    cmd.env_remove("SSH_ASKPASS").env_remove("SSH_ASKPASS_REQUIRE").env_remove("DISPLAY");
    #[cfg(unix)]
    cmd.process_group(0);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Kill `child` and everything in its process group (ssh plus a `ProxyCommand`).
async fn kill_tree(child: &mut tokio::process::Child) {
    if let Some(pid) = child.id() {
        #[cfg(unix)]
        let _ = tokio::process::Command::new("kill").args(["-KILL", "--", &format!("-{pid}")]).stdin(Stdio::null()).output().await;
        #[cfg(windows)]
        let _ = tokio::process::Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).stdin(Stdio::null()).output().await;
    }
    let _ = child.kill().await;
}

/// Run with a direct argv (no shell), optional stdin, `timeout`, output bounded to `max` bytes.
pub async fn run_capture(bin: &Path, args: &[OsString], stdin: Option<Vec<u8>>, timeout: Duration, max: u64) -> CommandResult<Output> {
    let mut cmd = command(bin, args);
    cmd.stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() });
    let mut child = cmd.spawn().map_err(|e| CommandError::io(format!("could not run {}: {e}", bin.display())))?;
    if let (Some(data), Some(mut pipe)) = (stdin, child.stdin.take()) {
        tokio::spawn(async move {
            let _ = pipe.write_all(&data).await;
        });
    }
    let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
    let waited = tokio::time::timeout(timeout, async { tokio::join!(read_bounded(stdout, max), read_bounded(stderr, max), child.wait()) }).await;
    match waited {
        Ok((out, err, status)) => Ok(Output {
            code: status.map_err(|e| CommandError::io(e.to_string()))?.code(),
            stdout: String::from_utf8_lossy(&out).into_owned(),
            stderr: String::from_utf8_lossy(&err).into_owned(),
        }),
        Err(_) => {
            kill_tree(&mut child).await;
            let name = bin.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            Err(CommandError::timeout(format!("{name} did not finish within {} s", timeout.as_secs())))
        }
    }
}

// ---------------------------------------------------------------------------------------------
// redaction
// ---------------------------------------------------------------------------------------------

/// Mask every secret (8+ characters) and any `hive_rpt_...` / `tskey-...` / `hive_setup_...` /
/// `hive_host_...` value in `text` (the host secret is never printed by server.sh or runner.sh; masked
/// anyway, PLQ-591).
pub fn redact(text: &str, secrets: &[&str]) -> String {
    let mut out = text.to_string();
    for s in secrets.iter().filter(|s| s.len() >= 8) {
        out = out.replace(s, "***");
    }
    for prefix in ["hive_rpt_", "tskey-", "hive_setup_", "hive_host_"] {
        let mut result = String::with_capacity(out.len());
        let mut rest = out.as_str();
        while let Some(i) = rest.find(prefix) {
            let after = &rest[i + prefix.len()..];
            let len = after.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-')).unwrap_or(after.len());
            result.push_str(&rest[..i + prefix.len()]);
            if len > 0 {
                result.push_str("***");
            }
            rest = &after[len..];
        }
        result.push_str(rest);
        out = result;
    }
    out
}

/// At most `max` characters of `line` (marked when cut).
fn bound_line(line: &str) -> String {
    let line = line.trim_end_matches(['\r', '\n']);
    if line.chars().count() <= MAX_LINE {
        return line.to_string();
    }
    let mut cut: String = line.chars().take(MAX_LINE).collect();
    cut.push_str(" [...]");
    cut
}

/// The last `n` non-empty lines of `text`, secrets masked; None when there are none.
pub fn tail_lines(text: &str, secrets: &[&str], n: usize) -> Option<String> {
    let lines: Vec<String> = text.lines().map(str::trim).filter(|l| !l.is_empty()).map(|l| bound_line(&redact(l, secrets))).collect();
    let tail = lines[lines.len().saturating_sub(n)..].join("\n");
    (!tail.is_empty()).then_some(tail)
}

// ---------------------------------------------------------------------------------------------
// host validation
// ---------------------------------------------------------------------------------------------

/// A validated SSH destination.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub user: Option<String>,
    /// hostname, IPv4 or IPv6 (without brackets)
    pub host: String,
    pub port: u16,
    ipv6: bool,
    port_given: bool,
}

fn invalid_host(why: &str) -> CommandError {
    vps_err(VpsErrorCode::InvalidHost, format!("Invalid host: {why}. Use [user@]host[:port], e.g. root@vps.example.com or admin@[2001:db8::1]:2222"))
}

fn valid_user(u: &str) -> bool {
    (1..=32).contains(&u.len())
        && u.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
        && u.chars().next().is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// RFC 1123 host name (letters, digits, hyphens; dot-separated labels), also single-label MagicDNS names.
fn valid_hostname(h: &str) -> bool {
    !h.is_empty()
        && h.len() <= 253
        && h.split('.').all(|l| {
            (1..=63).contains(&l.len()) && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') && !l.starts_with('-') && !l.ends_with('-')
        })
        // all-numeric names that are not IPv4 (`1.2.3`) are refused
        && !h.split('.').all(|l| l.chars().all(|c| c.is_ascii_digit()))
}

fn parse_port(p: &str) -> Option<u16> {
    if p.is_empty() || p.len() > 5 || !p.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    p.parse::<u16>().ok().filter(|p| *p >= 1)
}

impl Target {
    pub fn parse(input: &str) -> CommandResult<Self> {
        if input.is_empty() || input.len() > 300 {
            return Err(invalid_host("empty or too long"));
        }
        if input.starts_with('-') {
            return Err(invalid_host("it must not start with '-'"));
        }
        if let Some(c) = input.chars().find(|c| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '@' | ':' | '[' | ']'))) {
            return Err(invalid_host(&format!("character {c:?} is not allowed")));
        }
        let (user, rest) = match input.split_once('@') {
            Some((u, r)) => {
                if !valid_user(u) {
                    return Err(invalid_host("invalid user name"));
                }
                (Some(u.to_string()), r)
            }
            None => (None, input),
        };
        if rest.contains('@') || rest.contains('_') {
            return Err(invalid_host("invalid host name"));
        }
        let (host, port, ipv6) = if let Some(inner) = rest.strip_prefix('[') {
            let (addr, after) = inner.split_once(']').ok_or_else(|| invalid_host("missing ']'"))?;
            let ip: Ipv6Addr = addr.parse().map_err(|_| invalid_host("invalid IPv6 address"))?;
            let port = match after {
                "" => None,
                p => Some(p.strip_prefix(':').and_then(parse_port).ok_or_else(|| invalid_host("invalid port"))?),
            };
            (ip.to_string(), port, true)
        } else {
            if rest.contains('[') || rest.contains(']') {
                return Err(invalid_host("brackets only around an IPv6 address"));
            }
            let (h, port) = match rest.split_once(':') {
                Some((_, p)) if p.contains(':') => return Err(invalid_host("put an IPv6 address in brackets")),
                Some((h, p)) => (h, Some(parse_port(p).ok_or_else(|| invalid_host("invalid port (1-65535)"))?)),
                None => (rest, None),
            };
            if h.parse::<Ipv4Addr>().is_err() && !valid_hostname(h) {
                return Err(invalid_host("not a host name or IPv4 address"));
            }
            (h.to_ascii_lowercase(), port, false)
        };
        if host.starts_with('-') {
            return Err(invalid_host("it must not start with '-'"));
        }
        Ok(Self { user, host, port: port.unwrap_or(22), ipv6, port_given: port.is_some() })
    }

    /// `host`, or `[host]:port` for another port than 22 (how ssh writes known_hosts)
    pub fn known_hosts_pattern(&self) -> String {
        if self.port == 22 {
            self.host.clone()
        } else {
            format!("[{}]:{}", self.host, self.port)
        }
    }

    /// back to `[user@]host[:port]`
    pub fn display(&self) -> String {
        let host = if self.ipv6 { format!("[{}]", self.host) } else { self.host.clone() };
        let user = self.user.as_ref().map(|u| format!("{u}@")).unwrap_or_default();
        if self.port_given {
            format!("{user}{host}:{}", self.port)
        } else {
            format!("{user}{host}")
        }
    }
}

// ---------------------------------------------------------------------------------------------
// host keys
// ---------------------------------------------------------------------------------------------

/// A host key line (`<pattern> <type> <base64>`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostKey {
    pub key_type: String,
    pub blob: String,
    pub fingerprint: String,
}

impl HostKey {
    fn public(&self) -> VpsHostKey {
        VpsHostKey { key_type: self.key_type.clone(), fingerprint: self.fingerprint.clone() }
    }
}

fn valid_key_type(t: &str) -> bool {
    (3..=64).contains(&t.len()) && t.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '@'))
}

/// `SHA256:<base64 without padding>` of the key blob; None when `b64` is not a key of `key_type`.
pub fn fingerprint(key_type: &str, b64: &str) -> Option<String> {
    let blob = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    // the blob starts with the key type as an SSH string (u32 length + bytes)
    let len = u32::from_be_bytes(blob.get(..4)?.try_into().ok()?) as usize;
    if blob.get(4..4 + len)? != key_type.as_bytes() {
        return None;
    }
    let digest = sha2::Sha256::digest(&blob);
    Some(format!("SHA256:{}", base64::engine::general_purpose::STANDARD_NO_PAD.encode(digest)))
}

/// Host key lines of `text` for `pattern` (ssh-keyscan output or a known_hosts file). Comments,
/// markers (`@revoked`), hashed and other hosts' lines and broken keys are skipped.
pub fn parse_host_keys(text: &str, pattern: &str) -> Vec<HostKey> {
    let mut keys: Vec<HostKey> = Vec::new();
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with('@')) {
        let mut parts = line.split_whitespace();
        let (Some(hosts), Some(key_type), Some(blob)) = (parts.next(), parts.next(), parts.next()) else { continue };
        if !hosts.split(',').any(|h| h == pattern) || !valid_key_type(key_type) {
            continue;
        }
        if let Some(fingerprint) = fingerprint(key_type, blob) {
            let key = HostKey { key_type: key_type.into(), blob: blob.into(), fingerprint };
            if !keys.contains(&key) {
                keys.push(key);
            }
        }
    }
    keys
}

/// What ssh-keygen / ssh print: `SHA256:` and 43 base64 characters.
pub fn valid_fingerprint(f: &str) -> bool {
    f.strip_prefix("SHA256:").is_some_and(|b| b.len() == 43 && b.chars().all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '/'))
}

/// The app's known_hosts text with `key` trusted for `pattern`: an older key of the same type for
/// that host is replaced, everything else is kept.
pub fn known_hosts_with(existing: &str, pattern: &str, key: &HostKey) -> String {
    let mut out = String::new();
    for line in existing.lines() {
        let mut parts = line.split_whitespace();
        let same = matches!((parts.next(), parts.next()), (Some(h), Some(t)) if h == pattern && t == key.key_type);
        if !same && !line.trim().is_empty() {
            out.push_str(line);
            out.push('\n');
        }
    }
    out.push_str(&format!("{pattern} {} {}\n", key.key_type, key.blob));
    out
}

/// `<app data>/ssh/known_hosts`
pub fn known_hosts_path(app: &tauri::AppHandle) -> CommandResult<PathBuf> {
    use tauri::Manager;
    Ok(app.path().app_data_dir().map_err(|e| CommandError::io(e.to_string()))?.join("ssh").join("known_hosts"))
}

fn read_known_hosts(path: &Path) -> CommandResult<String> {
    match std::fs::read_to_string(path) {
        Ok(t) => Ok(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(CommandError::io(format!("could not read {}: {e}", path.display()))),
    }
}

/// Replace the file atomically (temp file + rename), mode 0600 in a 0700 directory.
fn write_private(path: &Path, text: &str) -> CommandResult<()> {
    use std::io::Write;
    let dir = path.parent().ok_or_else(|| CommandError::io("known_hosts has no directory"))?;
    std::fs::create_dir_all(dir).map_err(|e| CommandError::io(format!("could not create {}: {e}", dir.display())))?;
    let tmp = dir.join(format!(".known_hosts.{}.tmp", std::process::id()));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp).map_err(|e| CommandError::io(format!("could not write {}: {e}", tmp.display())))?;
    file.write_all(text.as_bytes())?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&tmp, path).map_err(|e| CommandError::io(format!("could not replace {}: {e}", path.display())))?;
    Ok(())
}

async fn keyscan(target: &Target) -> CommandResult<Vec<HostKey>> {
    let bin = find_bin("ssh-keyscan", &[]).ok_or_else(|| vps_err(VpsErrorCode::KeyscanMissing, "ssh-keyscan (OpenSSH) was not found on this computer"))?;
    let args: Vec<OsString> = ["-T", "10", "-p", &target.port.to_string(), "-t", "ed25519,ecdsa,rsa", "--", &target.host].iter().map(OsString::from).collect();
    let out = run_capture(&bin, &args, None, KEYSCAN_TIMEOUT, MAX_CAPTURE).await.map_err(|e| {
        if matches!(e, CommandError::Timeout { .. }) {
            vps_err(VpsErrorCode::HostUnreachable, e.message())
        } else {
            e
        }
    })?;
    let keys = parse_host_keys(&out.stdout, &target.known_hosts_pattern());
    if keys.is_empty() {
        let detail = tail_lines(&out.stderr, &[], 2).map(|d| format!(": {d}")).unwrap_or_default();
        return Err(vps_err(VpsErrorCode::HostUnreachable, format!("{} offered no SSH host key{detail}", target.display())));
    }
    Ok(keys)
}

/// Keys the user's `~/.ssh/known_hosts` has for `pattern` (hashed entries too, via `ssh-keygen -F`).
async fn user_file_keys(pattern: &str) -> Vec<HostKey> {
    let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) else { return Vec::new() };
    let file = PathBuf::from(home).join(".ssh").join("known_hosts");
    let Some(bin) = find_bin("ssh-keygen", &[]).filter(|_| file.is_file()) else { return Vec::new() };
    let args: Vec<OsString> = vec!["-F".into(), pattern.into(), "-f".into(), file.into()];
    let Ok(out) = run_capture(&bin, &args, None, KEYGEN_TIMEOUT, MAX_CAPTURE).await else { return Vec::new() };
    // hashed lines print the hash as host: compare the keys only
    let any_host: String = out
        .stdout
        .lines()
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| l.split_once(char::is_whitespace).map(|(_, rest)| format!("{pattern} {}\n", rest.trim())))
        .collect();
    parse_host_keys(&any_host, pattern)
}

// ---------------------------------------------------------------------------------------------
// ssh
// ---------------------------------------------------------------------------------------------

pub(crate) fn ssh_bin() -> CommandResult<PathBuf> {
    find_bin("ssh", &[]).ok_or_else(|| vps_err(VpsErrorCode::SshMissing, "ssh (OpenSSH client) was not found on this computer"))
}

/// `UserKnownHostsFile` value: the app's file (quoted: paths may contain spaces) and the user's default.
fn known_hosts_option(app_file: &Path) -> CommandResult<String> {
    let path = app_file.to_string_lossy();
    if path.contains(['"', '\'', '\n', '\r']) {
        return Err(CommandError::io("the app data directory has quotes in its path; ssh cannot be pointed at it"));
    }
    // Windows OpenSSH takes forward slashes; backslashes would be escape characters here
    let path = if cfg!(windows) { path.replace('\\', "/") } else { path.into_owned() };
    Ok(format!("UserKnownHostsFile=\"{path}\" ~/.ssh/known_hosts"))
}

/// ssh options for every connection, then `-- host` and the remote command.
pub fn ssh_args(target: &Target, app_known_hosts: &Path, remote: &str) -> CommandResult<Vec<OsString>> {
    let mut args: Vec<String> = vec!["-T".into()];
    let opts = [
        "BatchMode=yes".to_string(),
        "StrictHostKeyChecking=yes".into(),
        known_hosts_option(app_known_hosts)?,
        "UpdateHostKeys=no".into(),
        "PasswordAuthentication=no".into(),
        "KbdInteractiveAuthentication=no".into(),
        format!("ConnectTimeout={CONNECT_TIMEOUT_SECS}"),
        "ServerAliveInterval=15".into(),
        "ServerAliveCountMax=4".into(),
        "ForwardAgent=no".into(),
        "ForwardX11=no".into(),
        "ClearAllForwardings=yes".into(),
        "PermitLocalCommand=no".into(),
        "RequestTTY=no".into(),
    ];
    for o in opts {
        args.push("-o".into());
        args.push(o);
    }
    args.push("-p".into());
    args.push(target.port.to_string());
    if let Some(u) = &target.user {
        args.push("-l".into());
        args.push(u.clone());
    }
    args.push("--".into());
    args.push(target.host.clone());
    args.push(remote.into());
    Ok(args.into_iter().map(OsString::from).collect())
}

/// Why ssh failed, from its stderr (exit 255).
pub fn classify_ssh(stderr: &str) -> VpsErrorCode {
    let s = stderr.to_ascii_lowercase();
    if s.contains("remote host identification has changed") || (s.contains("host key for") && s.contains("has changed")) {
        VpsErrorCode::HostKeyMismatch
    } else if s.contains("host key verification failed") || s.contains("host key is known") {
        VpsErrorCode::HostKeyUnknown
    } else if s.contains("permission denied") || s.contains("too many authentication failures") {
        VpsErrorCode::AuthFailed
    } else if [
        "could not resolve hostname",
        "connection refused",
        "timed out",
        "no route to host",
        "network is unreachable",
        "connection closed by",
        "connection reset",
    ]
    .iter()
    .any(|p| s.contains(p))
    {
        VpsErrorCode::HostUnreachable
    } else {
        VpsErrorCode::SshFailed
    }
}

fn ssh_error(stderr: &str, secrets: &[&str]) -> CommandError {
    let code = classify_ssh(stderr);
    let detail = tail_lines(stderr, secrets, 3).unwrap_or_else(|| "ssh failed".into());
    vps_err(code, detail)
}

async fn check_login(target: &Target, app_known_hosts: &Path) -> VpsLoginCheck {
    let result = async {
        let bin = ssh_bin()?;
        let out = run_capture(&bin, &ssh_args(target, app_known_hosts, "true")?, None, LOGIN_TIMEOUT, MAX_CAPTURE).await?;
        match out.code {
            Some(0) => Ok(()),
            _ => Err(ssh_error(&out.stderr, &[])),
        }
    }
    .await;
    match result {
        Ok(()) => VpsLoginCheck::Ok,
        Err(CommandError::Vps { code, message }) => VpsLoginCheck::Failed { code, message },
        Err(CommandError::Timeout { message }) => VpsLoginCheck::Failed { code: VpsErrorCode::Timeout, message },
        Err(e) => VpsLoginCheck::Failed { code: VpsErrorCode::SshFailed, message: e.message().to_string() },
    }
}

/// Scan the host keys, compare them with the app's and the user's known_hosts and, for a trusted
/// host, check that key login works.
pub async fn probe(host: &str, app_known_hosts: &Path) -> CommandResult<VpsProbe> {
    let target = Target::parse(host)?;
    let pattern = target.known_hosts_pattern();
    let keys = keyscan(&target).await?;
    let stored = parse_host_keys(&read_known_hosts(app_known_hosts)?, &pattern);
    let user_keys = user_file_keys(&pattern).await;
    let trusted = keys.iter().any(|k| stored.contains(k));
    let trusted_by_user_file = keys.iter().any(|k| user_keys.contains(k));
    let key_changed = !stored.is_empty() && !trusted;
    let login = if trusted || trusted_by_user_file { check_login(&target, app_known_hosts).await } else { VpsLoginCheck::NotChecked };
    Ok(VpsProbe {
        target: target.display(),
        host_pattern: pattern,
        keys: keys.iter().map(HostKey::public).collect(),
        trusted,
        trusted_by_user_file,
        key_changed,
        login,
    })
}

/// Store the host key whose fingerprint the user confirmed. The keys are scanned again here: the
/// webview only names a fingerprint, never a key line.
pub async fn trust_host(host: &str, confirmed: &str, app_known_hosts: &Path) -> CommandResult<VpsHostKey> {
    let target = Target::parse(host)?;
    if !valid_fingerprint(confirmed) {
        return Err(CommandError::invalid("the fingerprint must look like SHA256:<43 characters>"));
    }
    let keys = keyscan(&target).await?;
    let key = keys.iter().find(|k| k.fingerprint == confirmed).ok_or_else(|| {
        vps_err(VpsErrorCode::HostKeyMismatch, format!("{} does not offer a key with the fingerprint {confirmed} any more", target.display()))
    })?;
    let pattern = target.known_hosts_pattern();
    let text = known_hosts_with(&read_known_hosts(app_known_hosts)?, &pattern, key);
    write_private(app_known_hosts, &text)?;
    log::info!("vps: trusted the {} host key {} of {pattern}", key.key_type, key.fingerprint);
    Ok(key.public())
}

// ---------------------------------------------------------------------------------------------
// install
// ---------------------------------------------------------------------------------------------

/// The validated install arguments.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallPlan {
    pub server_url: String,
    pub pairing_token: String,
    pub name: Option<String>,
    pub tailscale_auth_key: Option<String>,
    /// `--install-deps` (PLQ-584: "this host as a runner" installs git, bubblewrap and Claude Code)
    pub install_deps: bool,
}

fn invalid_args(why: &str) -> CommandError {
    vps_err(VpsErrorCode::InvalidArgs, why)
}

/// A private-network host: a tailnet address or MagicDNS name (WireGuard encrypts it), a
/// private / loopback address, a single-label name (`http://hive:3560`) or a local-only domain.
/// The contract (`RUNNER_SERVER_URL_RE`) and runner.sh allow `http://` "on a private network";
/// the desktop refuses plain http to a public host so the pairing token never crosses the
/// internet unencrypted.
fn is_private_host(host: &url::Host<&str>) -> bool {
    match host {
        url::Host::Ipv4(ip) => {
            let o = ip.octets();
            (o[0] == 100 && (64..128).contains(&o[1])) || ip.is_private() || ip.is_loopback() || ip.is_link_local()
        }
        url::Host::Ipv6(ip) => ip.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0] || (ip.segments()[0] & 0xfe00) == 0xfc00 || ip.is_loopback(),
        url::Host::Domain(d) => !d.contains('.') || [".ts.net", ".local", ".internal", ".lan", ".home.arpa"].iter().any(|s| d.ends_with(s)),
    }
}

/// `https://...`, or `http://` to a private-network host; no credentials, query or fragment;
/// characters runner.sh accepts. Returned without a trailing slash.
pub fn validate_server_url(raw: &str) -> CommandResult<String> {
    if raw.len() > 300 || raw.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(invalid_args("the server URL is too long or has whitespace"));
    }
    let url = url::Url::parse(raw).map_err(|e| invalid_args(&format!("the server URL is invalid: {e}")))?;
    let host = url.host().ok_or_else(|| invalid_args("the server URL has no host"))?;
    match url.scheme() {
        "https" => {}
        "http" if is_private_host(&host) => {}
        "http" => return Err(invalid_args("the server URL must use https:// (http:// only on a private network or a tailnet)")),
        _ => return Err(invalid_args("the server URL must start with https://")),
    }
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err(invalid_args("the server URL must not contain credentials, a query or a fragment"));
    }
    let text = url.as_str().trim_end_matches('/').to_string();
    let path_ok = url.path().chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '~' | '/' | '-'));
    if !path_ok || !text.is_ascii() {
        return Err(invalid_args("the server URL has unexpected characters"));
    }
    Ok(text)
}

pub fn valid_pairing_token(t: &str) -> bool {
    t.strip_prefix("hive_rpt_").is_some_and(|r| (16..=190).contains(&r.len()) && r.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
}

pub fn valid_auth_key(k: &str) -> bool {
    k.strip_prefix("tskey-auth-").is_some_and(|r| (8..=200).contains(&r.len()) && r.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
}

/// `RUNNER_DEVICE_NAME_RE` of the contract (after trimming): 1-80 of letters, digits, spaces and
/// `. _ -`, not starting with a space.
fn valid_device_name(n: &str) -> bool {
    (1..=80).contains(&n.len()) && n.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ' ' | '-')) && !n.starts_with(' ')
}

impl InstallPlan {
    pub fn from_args(args: VpsInstallArgs) -> CommandResult<Self> {
        let server_url = validate_server_url(&args.server_url)?;
        if !valid_pairing_token(&args.pairing_token) {
            return Err(invalid_args("the pairing token must be hive_rpt_ followed by 16-190 letters, digits, _ or -"));
        }
        let name = args.name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
        if name.as_deref().is_some_and(|n| !valid_device_name(n)) {
            return Err(invalid_args("the device name may contain letters, digits, spaces and . _ - (at most 80)"));
        }
        let tailscale_auth_key = args.tailscale_auth_key.filter(|k| !k.is_empty());
        if tailscale_auth_key.as_deref().is_some_and(|k| !valid_auth_key(k)) {
            return Err(invalid_args("the Tailscale auth key must look like tskey-auth-..."));
        }
        Ok(Self { server_url, pairing_token: args.pairing_token, name, tailscale_auth_key, install_deps: args.install_deps.unwrap_or(false) })
    }

    fn secrets(&self) -> Vec<&str> {
        let mut s = vec![self.pairing_token.as_str()];
        if let Some(k) = &self.tailscale_auth_key {
            s.push(k);
        }
        s
    }

    /// What goes to ssh's stdin: the token, then the auth key (or an empty line).
    pub fn stdin(&self) -> Vec<u8> {
        format!("{}\n{}\n", self.pairing_token, self.tailscale_auth_key.as_deref().unwrap_or("")).into_bytes()
    }

    /// The POSIX sh script run on the VPS. Values are single-quoted; secrets come from stdin and
    /// go on to runner.sh's stdin (the token line, then the auth key line, as
    /// `runnerInstallStdin` of the contract), with the flags of `runnerInstallStdinFlags`.
    pub fn remote_script(&self) -> String {
        let mut runner_args = format!("--server {}", shell_quote(&self.server_url));
        if let Some(n) = &self.name {
            runner_args.push_str(&format!(" --name {}", shell_quote(n)));
        }
        runner_args.push_str(" --token-stdin");
        if self.install_deps {
            runner_args.push_str(" --install-deps");
        }
        // runner.sh joins the tailnet first (exit 5 when that fails); its "joined" line moves the
        // progress on to `runner` (`runner_line_step`)
        let (step, secrets) = if self.tailscale_auth_key.is_some() {
            runner_args.push_str(" --tailscale-auth-key-stdin");
            ("tailscale", format!("printf '%s{nl}%s{nl}' \"$t\" \"$k\"", nl = NEWLINE_ESCAPE))
        } else {
            ("runner", format!("printf '%s{nl}' \"$t\"", nl = NEWLINE_ESCAPE))
        };
        format!(
            "set -eu
umask 077
t=''
k=''
IFS= read -r t || true
IFS= read -r k || true
say() {{ printf '{marker}%s{nl}' \"$1\"; }}
say step:check
if [ \"$(id -u)\" = 0 ]; then S=''; else S='sudo -n'; fi
command -v curl >/dev/null 2>&1 || {{ say error:curlMissing; exit {curl}; }}
if [ -n \"$S\" ]; then
  command -v sudo >/dev/null 2>&1 || {{ say error:sudoMissing; exit {nosudo}; }}
  sudo -n true 2>/dev/null || {{ say error:sudoPasswordRequired; exit {sudo}; }}
fi
d=$(mktemp -d)
trap 'rm -rf \"$d\"' EXIT
say step:download
curl -fsSL --proto '=https' --tlsv1.2 {runner} -o \"$d/runner.sh\" || {{ say error:installerUnavailable; exit {unavailable}; }}
say step:{step}
{secrets} | $S sh \"$d/runner.sh\" {runner_args}
say step:done
",
            marker = MARKER,
            nl = NEWLINE_ESCAPE,
            curl = EXIT_CURL_MISSING,
            nosudo = EXIT_SUDO_MISSING,
            sudo = EXIT_SUDO_PASSWORD,
            unavailable = EXIT_INSTALLER_UNAVAILABLE,
            runner = shell_quote(RUNNER_URL),
        )
    }

    /// The remote command ssh sends: the script under `sh -c`, whatever the login shell.
    pub fn remote_command(&self) -> String {
        format!("sh -c {}", shell_quote(&self.remote_script()))
    }
}

/// `\n` inside printf's format: the only backslash in the script (fish's single quotes keep it
/// as is, like POSIX sh).
pub(crate) const NEWLINE_ESCAPE: &str = "\\n";

/// POSIX single quotes: `'` + text with every `'` as `'\''` + `'`.
pub fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Phase of the remote install (the script's `hive5-desktop: step:<name>` lines).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallStep {
    Connect,
    Check,
    Download,
    Tailscale,
    Runner,
    /// the server install over SSH (PLQ-588, `server_ssh.rs`): `server.sh` runs
    Server,
    /// the server install: `tailscale serve` publishes it on the tailnet over HTTPS
    Publish,
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stream {
    Stdout,
    Stderr,
}

/// What the webview hears on [`INSTALL_EVENT`] (zod schema in apps/web/src/platform/vps.ts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum InstallEvent {
    Step { install_id: String, step: InstallStep },
    Line { install_id: String, stream: Stream, text: String },
}

/// runner.sh's own error when it cannot download `hive5-core` from hive5.run (`could not read
/// .../download/core/LATEST`, `download failed: ...`): before pairing, so the token is unused.
fn runner_line_unavailable(line: &str) -> bool {
    (line.starts_with("hive5: could not read ") && line.contains("/download/core/")) || line.starts_with("hive5: download failed: ")
}

/// runner.sh's own line after the tailnet step (`Hive5: joined the tailnet ...`, or the machine
/// was in a tailnet already): the install goes on with the runner itself.
fn runner_line_step(line: &str) -> Option<InstallStep> {
    (line.starts_with("Hive5: joined the tailnet") || line.starts_with("Hive5: this machine is in a tailnet already")).then_some(InstallStep::Runner)
}

fn parse_marker(line: &str) -> Option<Result<InstallStep, VpsErrorCode>> {
    let rest = line.strip_prefix(MARKER)?;
    Some(match rest {
        "step:check" => Ok(InstallStep::Check),
        "step:download" => Ok(InstallStep::Download),
        "step:tailscale" => Ok(InstallStep::Tailscale),
        "step:runner" => Ok(InstallStep::Runner),
        "step:server" => Ok(InstallStep::Server),
        "step:publish" => Ok(InstallStep::Publish),
        "step:done" => Ok(InstallStep::Done),
        "error:sudoPasswordRequired" => Err(VpsErrorCode::SudoPasswordRequired),
        "error:sudoMissing" => Err(VpsErrorCode::SudoMissing),
        "error:curlMissing" => Err(VpsErrorCode::CurlMissing),
        "error:installerUnavailable" => Err(VpsErrorCode::InstallerUnavailable),
        // the server install over SSH (PLQ-588, `server_ssh.rs`)
        "error:dockerMissing" => Err(VpsErrorCode::DockerMissing),
        "error:tailscaleUnavailable" => Err(VpsErrorCode::TailscaleUnavailable),
        "error:tailscaleHttpsDisabled" => Err(VpsErrorCode::TailscaleHttpsDisabled),
        "error:tailscaleServeBusy" => Err(VpsErrorCode::TailscaleServeBusy),
        "error:tailscaleServeFailed" => Err(VpsErrorCode::TailscaleServeFailed),
        _ => return None,
    })
}

/// The error for a finished install that did not exit 0.
pub fn install_failure(code: Option<i32>, marker: Option<VpsErrorCode>, stderr_tail: &str, all_tail: &str) -> CommandError {
    let lower = stderr_tail.to_ascii_lowercase();
    let detail = if all_tail.is_empty() { "no output".to_string() } else { all_tail.to_string() };
    if let Some(m) = marker {
        return vps_err(m, detail);
    }
    if ["a password is required", "a terminal is required", "interactive authentication is required"].iter().any(|p| lower.contains(p)) {
        return vps_err(VpsErrorCode::SudoPasswordRequired, detail);
    }
    match code {
        Some(EXIT_SUDO_PASSWORD) => vps_err(VpsErrorCode::SudoPasswordRequired, detail),
        Some(EXIT_INSTALLER_UNAVAILABLE) => vps_err(VpsErrorCode::InstallerUnavailable, detail),
        Some(EXIT_TOKEN_REJECTED) => vps_err(VpsErrorCode::PairingTokenRejected, detail),
        Some(EXIT_TAILSCALE_FAILED) => vps_err(VpsErrorCode::TailscaleJoinFailed, detail),
        Some(255) => vps_err(classify_ssh(stderr_tail), detail),
        Some(c) => vps_err(VpsErrorCode::InstallFailed, format!("the installer exited with code {c}: {detail}")),
        None => vps_err(VpsErrorCode::InstallFailed, format!("the installer was stopped by a signal: {detail}")),
    }
}

/// One install at a time; `cancel` reaches the running one by its id.
#[derive(Default)]
pub struct VpsManager {
    current: std::sync::Mutex<Option<(String, Arc<tokio::sync::Notify>)>>,
}

pub(crate) struct Running<'a>(&'a VpsManager);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        if let Ok(mut c) = self.0.current.lock() {
            *c = None;
        }
    }
}

impl VpsManager {
    pub(crate) fn begin(&self, id: &str) -> CommandResult<(Running<'_>, Arc<tokio::sync::Notify>)> {
        let mut current = self.current.lock().map_err(|_| CommandError::io("install state is poisoned"))?;
        if current.is_some() {
            return Err(vps_err(VpsErrorCode::AlreadyRunning, "another install is still running"));
        }
        let notify = Arc::new(tokio::sync::Notify::new());
        *current = Some((id.to_string(), notify.clone()));
        Ok((Running(self), notify))
    }

    /// Cancel the install `id`; false when it is not running.
    pub fn cancel(&self, id: &str) -> bool {
        match self.current.lock() {
            Ok(c) => match c.as_ref() {
                Some((running, n)) if running == id => {
                    n.notify_one();
                    true
                }
                _ => false,
            },
            Err(_) => false,
        }
    }
}

pub fn valid_install_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Read `reader` as lines (each bounded to [`MAX_LINE`]) into `tx`.
async fn pump_lines<R: AsyncRead + Unpin>(mut reader: R, stream: Stream, tx: tokio::sync::mpsc::UnboundedSender<(Stream, String)>) {
    let mut pending: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let n = match reader.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        pending.extend_from_slice(&chunk[..n]);
        while let Some(i) = pending.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = pending.drain(..=i).collect();
            let _ = tx.send((stream, String::from_utf8_lossy(&line).into_owned()));
        }
        // a line without a newline: send what fits, keep reading
        if pending.len() > MAX_LINE * 4 {
            let _ = tx.send((stream, String::from_utf8_lossy(&pending).into_owned()));
            pending.clear();
        }
    }
    if !pending.is_empty() {
        let _ = tx.send((stream, String::from_utf8_lossy(&pending).into_owned()));
    }
}

/// Run `bin args` (ssh in the app; `sh` in tests) feeding `stdin`, stream its output as
/// [`InstallEvent`]s, stop on `cancel` or after `timeout`. runner.sh's own lines (the tailnet step,
/// "could not download hive5-core") count as markers: this is a runner install.
#[allow(clippy::too_many_arguments)] // one call site plus tests; a struct would only rename them
pub async fn run_install(
    bin: &Path,
    args: &[OsString],
    stdin: Vec<u8>,
    secrets: &[&str],
    install_id: &str,
    cancel: Arc<tokio::sync::Notify>,
    timeout: Duration,
    emit: &(dyn Fn(InstallEvent) + Send + Sync),
) -> CommandResult<VpsInstallResult> {
    run_install_with(bin, args, stdin, secrets, install_id, cancel, timeout, true, emit).await
}

/// [`run_install`] with `runner_lines` choosing whether runner.sh's own lines are markers. The
/// server install (PLQ-588) passes false: server.sh runs runner.sh for the host runner (PLQ-590)
/// and only warns when that fails, so a runner.sh download error there must not turn a server
/// that installed fine into "installer unavailable" (PLQ-591).
#[allow(clippy::too_many_arguments)]
pub async fn run_install_with(
    bin: &Path,
    args: &[OsString],
    stdin: Vec<u8>,
    secrets: &[&str],
    install_id: &str,
    cancel: Arc<tokio::sync::Notify>,
    timeout: Duration,
    runner_lines: bool,
    emit: &(dyn Fn(InstallEvent) + Send + Sync),
) -> CommandResult<VpsInstallResult> {
    emit(InstallEvent::Step { install_id: install_id.into(), step: InstallStep::Connect });
    let mut cmd = command(bin, args);
    cmd.stdin(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| CommandError::io(format!("could not run {}: {e}", bin.display())))?;
    if let Some(mut pipe) = child.stdin.take() {
        tokio::spawn(async move {
            let _ = pipe.write_all(&stdin).await;
            // dropping the pipe closes stdin: the remote `read`s see the end
        });
    }
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    if let Some(out) = child.stdout.take() {
        tokio::spawn(pump_lines(out, Stream::Stdout, tx.clone()));
    }
    if let Some(err) = child.stderr.take() {
        tokio::spawn(pump_lines(err, Stream::Stderr, tx.clone()));
    }
    drop(tx);

    let mut tail: std::collections::VecDeque<String> = std::collections::VecDeque::new();
    let mut stderr_tail: std::collections::VecDeque<String> = std::collections::VecDeque::new();
    let mut marker_error: Option<VpsErrorCode> = None;
    let mut emitted = 0usize;
    let mut handle = |stream: Stream, raw: String| {
        let line = bound_line(&redact(&raw, secrets));
        match parse_marker(&line) {
            Some(Ok(step)) => emit(InstallEvent::Step { install_id: install_id.into(), step }),
            Some(Err(code)) => marker_error = Some(code),
            None => {
                if line.trim().is_empty() {
                    return;
                }
                if let Some(step) = runner_line_step(&line).filter(|_| runner_lines) {
                    emit(InstallEvent::Step { install_id: install_id.into(), step });
                }
                if runner_lines && runner_line_unavailable(&line) {
                    marker_error = Some(VpsErrorCode::InstallerUnavailable);
                }
                if stream == Stream::Stderr {
                    stderr_tail.push_back(line.clone());
                    if stderr_tail.len() > TAIL_LINES {
                        stderr_tail.pop_front();
                    }
                }
                tail.push_back(line.clone());
                if tail.len() > TAIL_LINES {
                    tail.pop_front();
                }
                if emitted < MAX_LINES {
                    emitted += 1;
                    emit(InstallEvent::Line { install_id: install_id.into(), stream, text: line });
                }
            }
        }
    };

    enum End {
        Exited(Option<i32>),
        Cancelled,
        TimedOut,
        WaitFailed(String),
    }
    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(deadline);
    let mut open = true;
    let end = loop {
        tokio::select! {
            line = rx.recv(), if open => match line {
                Some((stream, text)) => handle(stream, text),
                None => open = false,
            },
            status = child.wait(), if !open => break match status {
                Ok(s) => End::Exited(s.code()),
                Err(e) => End::WaitFailed(e.to_string()),
            },
            _ = cancel.notified() => break End::Cancelled,
            _ = &mut deadline => break End::TimedOut,
        }
    };
    match end {
        End::Cancelled | End::TimedOut => {
            kill_tree(&mut child).await;
            // what was already read still reaches the UI
            while let Ok((stream, text)) = rx.try_recv() {
                handle(stream, text);
            }
            if matches!(end, End::Cancelled) {
                Err(vps_err(VpsErrorCode::Cancelled, "the install was cancelled; the installer on the VPS can be run again safely"))
            } else {
                Err(vps_err(VpsErrorCode::Timeout, format!("the install did not finish within {} minutes", timeout.as_secs() / 60)))
            }
        }
        End::WaitFailed(e) => Err(CommandError::io(e)),
        End::Exited(Some(0)) if marker_error.is_none() => Ok(VpsInstallResult { install_id: install_id.into(), tail: tail.into_iter().collect() }),
        End::Exited(code) => {
            let all: Vec<String> = tail.iter().rev().take(5).rev().cloned().collect();
            let errs: Vec<String> = stderr_tail.into_iter().collect();
            Err(install_failure(code, marker_error, &errs.join("\n"), &all.join("\n")))
        }
    }
}

/// Install the runner on `host` with the server's `args`.
pub async fn install_runner(
    mgr: &VpsManager,
    host: &str,
    install_id: &str,
    args: VpsInstallArgs,
    app_known_hosts: &Path,
    emit: &(dyn Fn(InstallEvent) + Send + Sync),
) -> CommandResult<VpsInstallResult> {
    if !valid_install_id(install_id) {
        return Err(CommandError::invalid("installId: 1-64 letters, digits, - or _"));
    }
    let target = Target::parse(host)?;
    let plan = InstallPlan::from_args(args)?;
    let bin = ssh_bin()?;
    let ssh = ssh_args(&target, app_known_hosts, &plan.remote_command())?;
    let (_running, cancel) = mgr.begin(install_id)?;
    log::info!("vps: installing the runner on {} (server {})", target.display(), plan.server_url);
    let result = run_install(&bin, &ssh, plan.stdin(), &plan.secrets(), install_id, cancel, INSTALL_TIMEOUT, emit).await;
    match &result {
        Ok(_) => log::info!("vps: runner installed on {}", target.display()),
        Err(e) => log::warn!("vps: install on {} failed: {}", target.display(), redact(e.message(), &plan.secrets())),
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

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

    /// The quoted script survives a real `sh -c` round trip, and the values reach runner.sh as
    /// single arguments.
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
        // unknown fields from the webview are refused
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
        // the flags of runnerInstallStdinFlags (packages/contracts/src/runner-install.ts)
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
        // PLQ-584: "this host as a runner" asks runner.sh to install git, bubblewrap and Claude Code
        let mut a = args("https://hive.example.com", TOKEN);
        a.install_deps = Some(true);
        let deps = InstallPlan::from_args(a).unwrap().remote_script();
        assert!(deps.contains("| $S sh \"$d/runner.sh\" --server 'https://hive.example.com' --token-stdin --install-deps\n"), "{deps}");
        // the webview sends it as installDeps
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
        // the same key's fingerprint as `ssh-keygen -lf` prints it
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

    /// Compare with OpenSSH itself when it is installed.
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

    /// The streaming loop with `sh` standing in for ssh: the script reads the secrets from stdin
    /// like the remote one does.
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
            // PLQ-584: runner.sh could not be downloaded, or it could not download hive5-core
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
                run_sh("i=0; while [ $i -lt 5100 ]; do echo line$i; i=$((i+1)); done; head -c 20000 /dev/zero | tr '\\0' x", Duration::from_secs(30), None)
                    .await;
            assert!(r.is_ok());
            let all = lines(&ev);
            assert_eq!(all.len(), MAX_LINES);
            assert!(all.iter().all(|l| l.chars().count() <= MAX_LINE + 6));
        }

        /// The real remote command, run by a local `sh` the way sshd runs it (`$SHELL -c <cmd>`),
        /// with fake `curl`, `sudo` and `tailscale` first in PATH: the secrets reach runner.sh and
        /// `tailscale up` over stdin, the other values arrive as single arguments.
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
            // curl -fsSL --proto =https --tlsv1.2 URL -o FILE: a runner.sh that reads stdin like the
            // real one (the token line, then the auth key line) and reports what it got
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
            // root needs no sudo: the fake sudo is only used when the test runs as a normal user
            let (r, ev) = run("ok", "ok").await;
            let all = lines(&ev);
            assert!(r.is_ok(), "{r:?} {all:?}");
            // the flags of runnerInstallStdinFlags; runner.sh joins the tailnet itself
            assert!(
                all.contains(
                    &"runner args: [--server] [https://hive.example.com/base] [--name] [vps 1] [--token-stdin] [--tailscale-auth-key-stdin]".to_string()
                ),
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
            assert_eq!(
                steps,
                [InstallStep::Connect, InstallStep::Check, InstallStep::Download, InstallStep::Tailscale, InstallStep::Runner, InstallStep::Done]
            );

            let is_root = std::process::Command::new("id").arg("-u").output().map(|o| o.stdout.starts_with(b"0\n")).unwrap_or(false);
            if !is_root {
                let (r, _) = run("deny", "ok").await;
                assert!(matches!(r, Err(CommandError::Vps { code: VpsErrorCode::SudoPasswordRequired, .. })), "{r:?}");
            }
            // PLQ-584: hive5.run answers 404 for runner.sh: a clear error, runner.sh never ran
            let (r, ev) = run("ok", "404").await;
            assert!(matches!(r, Err(CommandError::Vps { code: VpsErrorCode::InstallerUnavailable, .. })), "{r:?}");
            assert!(!lines(&ev).iter().any(|l| l.contains("runner got the token")), "{:?}", lines(&ev));
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    /// Read only, against a real host: `HIVE_VPS_IT_HOST=user@host cargo test real_probe -- --ignored --nocapture`.
    /// Uses a throwaway known_hosts in the temp dir; installs nothing.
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

    /// The whole flow through the real `ssh` against a **throwaway sshd whose session PATH starts
    /// with fake `curl` / `sudo`** (never a real server: this runs the installer):
    /// `HIVE_VPS_IT_FAKE_REMOTE=user@127.0.0.1:port cargo test real_install -- --ignored --nocapture`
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

    /// PLQ-584: the real installer path ("this host as a runner": `--install-deps`) through the
    /// real `ssh`, `sudo -n` and `curl` of a **throwaway** container (key login, passwordless
    /// sudo), with a fake pairing token:
    /// `HIVE_VPS_IT_REAL_REMOTE=user@127.0.0.1:port cargo test real_install_from_hive5_run -- --ignored --nocapture`.
    /// While hive5.run does not serve runner.sh or hive5-core (PLQ-579) it must end in
    /// `installerUnavailable`; once it does, the fake token is rejected (`pairingTokenRejected`).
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
}
