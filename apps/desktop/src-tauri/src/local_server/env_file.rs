use std::collections::BTreeMap;
use std::path::Path;

use super::{DEFAULT_PORT, PORT_SPAN, SETUP_TOKEN_PREFIX};
use crate::error::{CommandError, CommandResult};

pub fn parse_env(text: &str) -> BTreeMap<String, String> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| {
            let v = v.trim();
            let v = v.strip_prefix('"').and_then(|v| v.strip_suffix('"')).or_else(|| v.strip_prefix('\'').and_then(|v| v.strip_suffix('\''))).unwrap_or(v);
            (k.trim().to_string(), v.to_string())
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalEnv {
    pub port: u16,
    pub setup_token: Option<String>,
    secrets: Vec<String>,
}

impl LocalEnv {
    pub fn from_text(text: &str) -> Self {
        let vars = parse_env(text);
        let port = vars.get("HIVE_PORT").and_then(|p| p.parse().ok()).unwrap_or(DEFAULT_PORT);
        let setup_token = vars.get("HIVE_SETUP_TOKEN").filter(|t| valid_setup_token(t)).cloned();
        let secrets = ["POSTGRES_PASSWORD", "SESSION_SECRET", "HIVE_SETUP_TOKEN", "GOOGLE_CLIENT_SECRET"]
            .iter()
            .filter_map(|k| vars.get(*k))
            .filter(|v| !v.is_empty())
            .cloned()
            .collect();
        Self { port, setup_token, secrets }
    }

    pub fn url(&self) -> String {
        local_url(self.port)
    }

    pub(super) fn secret_refs(&self) -> Vec<&str> {
        self.secrets.iter().map(String::as_str).collect()
    }
}

pub fn local_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

pub fn valid_setup_token(token: &str) -> bool {
    token.starts_with(SETUP_TOKEN_PREFIX) && token.len() >= SETUP_TOKEN_PREFIX.len() + 22 && token.len() <= 200
}

pub fn random_hex(bytes: usize) -> CommandResult<String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| CommandError::io(format!("no random numbers from the OS: {e}")))?;
    Ok(hex_lower(&buf))
}

pub fn hex_lower(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut out, b| {
        let _ = write!(out, "{b:02x}");
        out
    })
}

pub fn new_env_text(port: u16) -> CommandResult<String> {
    let postgres_password = random_hex(24)?;
    let session_secret = random_hex(32)?;
    let setup_token = format!("{SETUP_TOKEN_PREFIX}{}", random_hex(24)?);
    let url = local_url(port);
    Ok(format!(
        "# Hive5 server on this computer, created by the Hive5 desktop app (PLQ-526).\n\
         # Keep this file private: it holds the database password and the session secret.\n\
         # Variables: deploy/.env.example and docs/SELF-HOSTING.md in the Hive5 repository.\n\
         POSTGRES_PASSWORD={postgres_password}\n\
         SESSION_SECRET={session_secret}\n\
         HIVE_SETUP_TOKEN={setup_token}\n\
         HIVE_BIND=127.0.0.1\n\
         HIVE_PORT={port}\n\
         HIVE_PUBLIC_URL={url}\n\
         HIVE_IMAGE_TAG=latest\n"
    ))
}

pub fn pick_port(start: u16, is_free: impl Fn(u16) -> bool) -> Option<u16> {
    (0..=PORT_SPAN).filter_map(|i| start.checked_add(i)).find(|p| is_free(*p))
}

pub fn port_is_free(port: u16) -> bool {
    std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
}

pub(super) fn create_private_dir(dir: &Path) -> CommandResult<()> {
    std::fs::create_dir_all(dir).map_err(|e| CommandError::io(format!("could not create {}: {e}", dir.display())))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub fn ensure_env(dir: &Path, pick: impl FnOnce() -> Option<u16>) -> CommandResult<(LocalEnv, bool)> {
    use std::io::Write;
    let path = dir.join(".env");
    match std::fs::read_to_string(&path) {
        Ok(text) => return Ok((LocalEnv::from_text(&text), false)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(CommandError::io(format!("could not read {}: {e}", path.display()))),
    }
    let port = pick().ok_or_else(|| CommandError::io(format!("no free port between {DEFAULT_PORT} and {}", DEFAULT_PORT + PORT_SPAN)))?;
    let text = new_env_text(port)?;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = match opts.open(&path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Ok((LocalEnv::from_text(&std::fs::read_to_string(&path)?), false)),
        Err(e) => return Err(CommandError::io(format!("could not create {}: {e}", path.display()))),
    };
    file.write_all(text.as_bytes())?;
    file.sync_all()?;
    Ok((LocalEnv::from_text(&text), true))
}

pub(super) fn read_env(dir: &Path) -> CommandResult<Option<LocalEnv>> {
    match std::fs::read_to_string(dir.join(".env")) {
        Ok(text) => Ok(Some(LocalEnv::from_text(&text))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(CommandError::io(format!("could not read the local server settings: {e}"))),
    }
}
