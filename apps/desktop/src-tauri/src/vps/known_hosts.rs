use std::ffi::OsString;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use sha2::Digest as _;

use super::{find_bin, run_capture, tail_lines, vps_err, Target, KEYGEN_TIMEOUT, KEYSCAN_TIMEOUT, MAX_CAPTURE};
use crate::error::{CommandError, CommandResult, VpsErrorCode};
use crate::ipc::VpsHostKey;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostKey {
    pub key_type: String,
    pub blob: String,
    pub fingerprint: String,
}

impl HostKey {
    pub(super) fn public(&self) -> VpsHostKey {
        VpsHostKey { key_type: self.key_type.clone(), fingerprint: self.fingerprint.clone() }
    }
}

fn valid_key_type(t: &str) -> bool {
    (3..=64).contains(&t.len()) && t.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '@'))
}

pub fn fingerprint(key_type: &str, b64: &str) -> Option<String> {
    let blob = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    let len = u32::from_be_bytes(blob.get(..4)?.try_into().ok()?) as usize;
    if blob.get(4..4 + len)? != key_type.as_bytes() {
        return None;
    }
    let digest = sha2::Sha256::digest(&blob);
    Some(format!("SHA256:{}", base64::engine::general_purpose::STANDARD_NO_PAD.encode(digest)))
}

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

pub fn valid_fingerprint(f: &str) -> bool {
    f.strip_prefix("SHA256:").is_some_and(|b| b.len() == 43 && b.chars().all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '/'))
}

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
    let _ = writeln!(out, "{pattern} {} {}", key.key_type, key.blob);
    out
}

pub fn known_hosts_path(app: &tauri::AppHandle) -> CommandResult<PathBuf> {
    use tauri::Manager;
    Ok(app.path().app_data_dir().map_err(|e| CommandError::io(e.to_string()))?.join("ssh").join("known_hosts"))
}

pub(super) fn read_known_hosts(path: &Path) -> CommandResult<String> {
    match std::fs::read_to_string(path) {
        Ok(t) => Ok(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(CommandError::io(format!("could not read {}: {e}", path.display()))),
    }
}

pub(super) fn write_private(path: &Path, text: &str) -> CommandResult<()> {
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

pub(super) async fn keyscan(target: &Target) -> CommandResult<Vec<HostKey>> {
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

pub(super) async fn user_file_keys(pattern: &str) -> Vec<HostKey> {
    let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) else { return Vec::new() };
    let file = PathBuf::from(home).join(".ssh").join("known_hosts");
    let Some(bin) = find_bin("ssh-keygen", &[]).filter(|_| file.is_file()) else { return Vec::new() };
    let args: Vec<OsString> = vec!["-F".into(), pattern.into(), "-f".into(), file.into()];
    let Ok(out) = run_capture(&bin, &args, None, KEYGEN_TIMEOUT, MAX_CAPTURE).await else { return Vec::new() };
    let any_host: String = out
        .stdout
        .lines()
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| l.split_once(char::is_whitespace).map(|(_, rest)| format!("{pattern} {}\n", rest.trim())))
        .collect();
    parse_host_keys(&any_host, pattern)
}
