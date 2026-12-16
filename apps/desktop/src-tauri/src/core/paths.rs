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
    let state = default_state_dir();
    let mut dirs = vec![h.join(".claude"), h.join(".claude.json"), h.join(".config").join("claude"), h.join(".codex"), state.clone()];
    dirs.extend(["/tmp", "/private/tmp", "/var/tmp", "/private/var/tmp"].map(PathBuf::from));
    dirs.extend(env_nonempty("TMPDIR").map(PathBuf::from));
    dirs.extend(daemon_session_roots(&state));
    let resolved: Vec<PathBuf> = dirs.iter().filter_map(|d| std::fs::canonicalize(d).ok()).collect();
    dirs.extend(resolved);
    dirs
}

fn daemon_session_roots(state: &Path) -> Vec<PathBuf> {
    let read = |name: &str| std::fs::read(state.join(name)).ok().and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok()).unwrap_or_default();
    let config = read("config.json");
    let runner = read("runner.json");
    let mut out: Vec<PathBuf> = config["workspaceRoots"].as_array().into_iter().flatten().filter_map(serde_json::Value::as_str).map(PathBuf::from).collect();
    if config["workspaceRoots"].as_array().map_or(true, Vec::is_empty) {
        out.push(home_dir());
    }
    for key in ["projects", "repos"] {
        out.extend(runner[key].as_object().into_iter().flatten().filter_map(|(_, v)| v.as_str()).map(PathBuf::from));
    }
    out.extend(runner["cloneRoot"].as_str().map(PathBuf::from));
    out
}

pub fn program_dirs() -> &'static [PathBuf] {
    static DIRS: std::sync::OnceLock<Vec<PathBuf>> = std::sync::OnceLock::new();
    DIRS.get_or_init(|| {
        let h = home_dir();
        let mut dirs = vec![h.join(".local").join("bin"), h.join(".local").join("share"), h.join("bin")];
        let resolved: Vec<PathBuf> = dirs.iter().map(|d| resolved_spelling(d)).filter(|d| !dirs.contains(d)).collect();
        dirs.extend(resolved);
        dirs
    })
}

fn resolved_spelling(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) if parent != path => resolved_spelling(parent).join(name),
        _ => path.to_path_buf(),
    })
}

pub fn in_session_writable_dir(path: &Path, untrusted: &[PathBuf]) -> bool {
    let kept = program_dirs();
    untrusted.iter().any(|d| path.starts_with(d) && !kept.iter().any(|p| p.starts_with(d) && p != d && (path.starts_with(p) || p.starts_with(path))))
}

#[cfg(unix)]
fn check_hop(path: &Path, untrusted: &[PathBuf], owners: &[u32], hops: u32) -> Result<PathBuf, String> {
    use std::os::unix::fs::MetadataExt;
    if hops > 40 || !path.is_absolute() {
        return Err(format!("{} cannot be resolved safely", path.display()));
    }
    let mut seen = PathBuf::from("/");
    let parts: Vec<_> = path.components().skip(1).collect();
    for (i, part) in parts.iter().enumerate() {
        let entry = match part {
            std::path::Component::ParentDir => {
                seen.pop();
                continue;
            }
            std::path::Component::Normal(n) => seen.join(n),
            _ => continue,
        };
        if in_session_writable_dir(&entry, untrusted) {
            return Err(format!("{} lies in a folder that agent sessions can write; set HIVE_CLAUDE_BIN to use it anyway", entry.display()));
        }
        let here = std::fs::symlink_metadata(&entry).map_err(|e| format!("{}: {e}", entry.display()))?;
        let above = std::fs::metadata(&seen).map_err(|e| format!("{}: {e}", seen.display()))?;
        let last = i + 1 == parts.len();
        if !owners.contains(&here.uid()) {
            return Err(format!("{} belongs to another user", entry.display()));
        }
        if above.mode() & 0o1002 == 0o002 || (last && !here.file_type().is_symlink() && here.mode() & 0o002 != 0) {
            return Err(format!("{} can be changed by every user", entry.display()));
        }
        if here.file_type().is_symlink() {
            let target = std::fs::read_link(&entry).map_err(|e| format!("{}: {e}", entry.display()))?;
            let mut next = if target.is_absolute() { target } else { seen.join(target) };
            for rest in &parts[i + 1..] {
                next.push(rest);
            }
            return check_hop(&next, untrusted, owners, hops + 1);
        }
        seen = entry;
    }
    Ok(seen)
}

fn is_shim_launcher(path: &Path) -> bool {
    path.file_name().and_then(|n| n.to_str()).is_some_and(|n| ["mise", "asdf", "rtx"].contains(&n)) || path.iter().any(|c| c == "shims")
}

pub fn trusted_binary(path: &Path, untrusted: &[PathBuf]) -> Result<PathBuf, String> {
    if in_session_writable_dir(path, untrusted) {
        return Err(format!("{} lies in a folder that agent sessions can write; set HIVE_CLAUDE_BIN to use it anyway", path.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let owners = [std::fs::metadata(home_dir()).map_or(0, |m| m.uid()), 0];
        let last = check_hop(path, untrusted, &owners, 0)?;
        if is_shim_launcher(path) || is_shim_launcher(&last) {
            return Err(format!("{} is a version-manager shim, whose configuration agent sessions can change; set HIVE_CLAUDE_BIN to use it", path.display()));
        }
    }
    #[cfg(not(unix))]
    {
        let real = std::fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))?;
        if in_session_writable_dir(&real, untrusted) {
            return Err(format!("{} lies in a folder that agent sessions can write; set HIVE_CLAUDE_BIN to use it anyway", path.display()));
        }
    }
    Ok(path.to_path_buf())
}

pub fn augmented_path() -> String {
    let sep = if cfg!(windows) { ";" } else { ":" };
    let untrusted = session_writable_dirs();
    let mut parts: Vec<String> = std::env::var("PATH")
        .unwrap_or_default()
        .split(sep)
        .filter(|s| Path::new(s).is_absolute() && !in_session_writable_dir(Path::new(s), &untrusted))
        .map(String::from)
        .collect();
    for d in extra_bin_dirs().into_iter().filter(|d| !in_session_writable_dir(d, &untrusted)) {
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
    for dir in augmented_path().split(sep).filter(|d| Path::new(d).is_absolute()) {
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
