use std::path::{Path, PathBuf};

fn env_nonempty(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.is_empty())
}

fn home_dir() -> PathBuf {
    env_nonempty("HOME").or_else(|| env_nonempty("USERPROFILE")).map_or_else(|| PathBuf::from("."), PathBuf::from)
}

pub fn default_state_dir() -> PathBuf {
    if let Some(d) = env_nonempty("HIVE5_CORE_STATE_DIR") {
        return PathBuf::from(d);
    }
    if cfg!(windows) {
        let base = env_nonempty("LOCALAPPDATA").map_or_else(|| home_dir().join("AppData").join("Local"), PathBuf::from);
        return base.join("hive5-core");
    }
    if cfg!(target_os = "macos") {
        return home_dir().join("Library").join("Application Support").join("hive5-core");
    }
    env_nonempty("XDG_STATE_HOME").map_or_else(|| home_dir().join(".local").join("state"), PathBuf::from).join("hive5-core")
}

pub fn default_socket_path() -> PathBuf {
    if let Some(s) = env_nonempty("HIVE5_CORE_SOCKET") {
        return PathBuf::from(s);
    }
    if cfg!(windows) {
        let user = env_nonempty("USERNAME").unwrap_or_else(|| "user".into());
        return PathBuf::from(format!(r"\\.\pipe\hive5-core-{user}"));
    }
    if cfg!(target_os = "linux") && env_nonempty("HIVE5_CORE_STATE_DIR").is_none() {
        if let Some(rt) = env_nonempty("XDG_RUNTIME_DIR") {
            return PathBuf::from(rt).join("hive5-core").join("hive5-core.sock");
        }
    }
    default_state_dir().join("run").join("hive5-core.sock")
}

fn extra_bin_dirs() -> Vec<PathBuf> {
    let h = home_dir();
    let mut v = vec![h.join(".local").join("bin"), h.join(".npm-global").join("bin"), h.join(".bun").join("bin")];
    if cfg!(target_os = "macos") {
        v.push(PathBuf::from("/opt/homebrew/bin"));
    }
    if cfg!(unix) {
        v.push(PathBuf::from("/usr/local/bin"));
    }
    if cfg!(windows) {
        if let Some(a) = env_nonempty("APPDATA") {
            v.push(PathBuf::from(a).join("npm"));
        }
    }
    v
}

pub fn session_writable_dirs() -> Vec<PathBuf> {
    let h = home_dir();
    let mut dirs = vec![h.join(".claude"), h.join(".claude.json"), h.join(".config").join("claude"), h.join(".codex"), default_state_dir()];
    let resolved: Vec<PathBuf> = dirs.iter().filter_map(|d| std::fs::canonicalize(d).ok()).collect();
    dirs.extend(resolved);
    dirs
}

fn in_session_writable_dir(path: &Path, untrusted: &[PathBuf]) -> bool {
    untrusted.iter().any(|d| path.starts_with(d))
}

#[cfg(unix)]
fn closed_to_others(path: &Path, owners: &[u32]) -> Result<(), String> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if !owners.contains(&meta.uid()) {
        return Err(format!("{} belongs to another user", path.display()));
    }
    if meta.mode() & 0o022 != 0 {
        return Err(format!("{} can be changed by other users", path.display()));
    }
    Ok(())
}

pub fn trusted_binary(path: &Path, untrusted: &[PathBuf]) -> Result<PathBuf, String> {
    let real = std::fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if in_session_writable_dir(path, untrusted) || in_session_writable_dir(&real, untrusted) {
        return Err(format!("{} lies in a folder that agent sessions can write; set HIVE_CLAUDE_BIN to use it anyway", path.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let user = std::fs::metadata(home_dir()).map_or(0, |m| m.uid());
        closed_to_others(&real, &[user, 0])?;
        if let Some(parent) = real.parent() {
            closed_to_others(parent, &[user, 0])?;
        }
    }
    Ok(real)
}

pub fn augmented_path() -> String {
    let sep = if cfg!(windows) { ";" } else { ":" };
    let untrusted = session_writable_dirs();
    let mut parts: Vec<String> = std::env::var("PATH")
        .unwrap_or_default()
        .split(sep)
        .filter(|s| !s.is_empty() && !in_session_writable_dir(Path::new(s), &untrusted))
        .map(String::from)
        .collect();
    for d in extra_bin_dirs() {
        let s = d.to_string_lossy().into_owned();
        if !parts.contains(&s) {
            parts.push(s);
        }
    }
    parts.join(sep)
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let sep = if cfg!(windows) { ';' } else { ':' };
    let exts: Vec<&str> = if cfg!(windows) { vec![".exe", ".cmd", ".bat", ""] } else { vec![""] };
    let untrusted = session_writable_dirs();
    for dir in augmented_path().split(sep) {
        for ext in &exts {
            let p = Path::new(dir).join(format!("{name}{ext}"));
            if !p.is_file() {
                continue;
            }
            match trusted_binary(&p, &untrusted) {
                Ok(_) => return Some(p),
                Err(e) => log::warn!("skipping {name} candidate: {e}"),
            }
        }
    }
    None
}

pub fn sidecar_path() -> Option<PathBuf> {
    if let Some(p) = env_nonempty("HIVE5_CORE_BIN").map(PathBuf::from).filter(|p| p.is_file()) {
        return Some(p);
    }
    let exe_name = if cfg!(windows) { "hive5-core.exe" } else { "hive5-core" };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let p = dir.join(exe_name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    find_on_path("hive5-core")
}

pub fn claude_path() -> Option<PathBuf> {
    env_nonempty("HIVE_CLAUDE_BIN").map(PathBuf::from).filter(|p| p.is_file()).or_else(|| find_on_path("claude"))
}

pub fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let token = text.split_whitespace().find(|t| t.chars().next().is_some_and(|c| c.is_ascii_digit()))?;
    let core = token.split(['-', '+']).next()?;
    let mut it = core.split('.').map(|p| p.parse::<u64>().ok());
    Some((it.next()??, it.next().flatten().unwrap_or(0), it.next().flatten().unwrap_or(0)))
}
