use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::{
    find_bin, keyscan, known_hosts_with, parse_host_keys, read_known_hosts, run_capture, tail_lines, user_file_keys, valid_fingerprint, vps_err, write_private,
    HostKey, Target, CONNECT_TIMEOUT_SECS, LOGIN_TIMEOUT, MAX_CAPTURE,
};
use crate::error::{CommandError, CommandResult, VpsErrorCode};
use crate::ipc::{VpsHostKey, VpsLoginCheck, VpsProbe};

pub(crate) fn ssh_bin() -> CommandResult<PathBuf> {
    find_bin("ssh", &[]).ok_or_else(|| vps_err(VpsErrorCode::SshMissing, "ssh (OpenSSH client) was not found on this computer"))
}

fn known_hosts_option(app_file: &Path) -> CommandResult<String> {
    let path = app_file.to_string_lossy();
    if path.contains(['"', '\'', '\n', '\r']) {
        return Err(CommandError::io("the app data directory has quotes in its path; ssh cannot be pointed at it"));
    }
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
