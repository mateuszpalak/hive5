use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::config::Config;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::store;
use crate::types::{IsolationLimits, IsolationOptions, NetworkMode, NetworkOption, SandboxMode};

pub const ENV_ALLOW: &[&str] = &[
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LANGUAGE",
    "TZ",
    "TERM",
    "TMPDIR",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
    "SystemRoot",
    "COMSPEC",
    "PATHEXT",
    "APPDATA",
    "LOCALAPPDATA",
    "USERPROFILE",
];

pub const ENV_DENY: &[&str] =
    &["DATABASE_URL", "SESSION_SECRET", "GOOGLE_CLIENT_SECRET", "GOOGLE_CLIENT_ID", "HIVE_SECRETS_FILE", "LD_PRELOAD", "LD_LIBRARY_PATH", "NODE_OPTIONS"];

pub fn is_denied_env(name: &str) -> bool {
    ENV_DENY.contains(&name) || name.starts_with("HIVE5_CORE_") || name.starts_with("DYLD_")
}

pub fn is_denied_request_env(name: &str) -> bool {
    is_denied_env(name) || name == "PATH"
}

fn valid_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_') && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

pub fn validate_request_env(env: &BTreeMap<String, String>) -> RpcResult<()> {
    if env.len() > 100 {
        return Err(RpcError::invalid_params_reason(ErrorReason::InvalidEnv, "Too many environment variables (max. 100)"));
    }
    for (k, v) in env {
        if !valid_env_name(k) || is_denied_request_env(k) {
            return Err(RpcError::invalid_params_reason(ErrorReason::InvalidEnv, format!("Environment variable not allowed: {k}")));
        }
        if v.len() > 32 * 1024 {
            return Err(RpcError::invalid_params_reason(ErrorReason::InvalidEnv, format!("The value of variable {k} is too long")));
        }
    }
    Ok(())
}

pub fn build_env(
    cfg: &Config,
    daemon_env: &HashMap<String, String>,
    request: Option<&BTreeMap<String, String>>,
    fixed: &[(&str, String)],
) -> RpcResult<BTreeMap<String, String>> {
    let mut out = BTreeMap::new();
    for (k, v) in daemon_env {
        let allowed = ENV_ALLOW.contains(&k.as_str()) || k.starts_with("LC_") || cfg.env.allow.iter().any(|a| a == k);
        if allowed && !is_denied_env(k) {
            out.insert(k.clone(), v.clone());
        }
    }
    for (k, v) in &cfg.env.set {
        if valid_env_name(k) && !is_denied_env(k) {
            out.insert(k.clone(), v.clone());
        }
    }
    if let Some(req) = request {
        validate_request_env(req)?;
        for (k, v) in req {
            out.insert(k.clone(), v.clone());
        }
    }
    for (k, v) in fixed {
        out.insert(k.to_string(), v.clone());
    }
    Ok(out)
}

pub fn confine(roots: &[PathBuf], path: &str) -> RpcResult<PathBuf> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err(RpcError::invalid_params_reason(ErrorReason::InvalidCwd, "cwd must be an absolute path"));
    }
    let canon =
        std::fs::canonicalize(p).map_err(|_| RpcError::invalid_params_reason(ErrorReason::InvalidCwd, format!("The directory does not exist: {path}")))?;
    if inside_roots(roots, &canon) {
        Ok(canon)
    } else {
        Err(RpcError::cwd_forbidden(format!("The directory {path} is outside the allowed working directories")))
    }
}

pub fn confine_config_dir(cfg: &Config, workspace_roots: &[PathBuf], state: &Path, dir: &str) -> RpcResult<PathBuf> {
    let p = Path::new(dir);
    if !p.is_absolute() {
        return Err(RpcError::invalid_params_reason(ErrorReason::InvalidConfigDir, "claudeConfigDir must be an absolute path"));
    }
    let canon = std::fs::canonicalize(p)
        .map_err(|_| RpcError::invalid_params_reason(ErrorReason::InvalidConfigDir, format!("The Claude config directory does not exist: {dir}")))?;
    let mut roots: Vec<PathBuf> = cfg.isolation.run_as.config_roots.clone();
    roots.extend(workspace_roots.iter().cloned());
    let canon_roots: Vec<PathBuf> = roots.iter().map(|r| std::fs::canonicalize(r).unwrap_or_else(|_| r.clone())).collect();
    let state = std::fs::canonicalize(state).unwrap_or_else(|_| state.to_path_buf());
    let ok = canon_roots.iter().any(|r| canon.starts_with(r) && canon != *r) && !state.starts_with(&canon) && !canon.starts_with(&state);
    if ok {
        Ok(canon)
    } else {
        Err(RpcError::invalid_params_reason(
            ErrorReason::ConfigDirForbidden,
            format!("The Claude config directory {dir} is outside the allowed directories (isolation.runAs.configRoots)"),
        ))
    }
}

pub fn readable_path(path: &str) -> RpcResult<PathBuf> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err(RpcError::invalid_params(format!("isolation.readablePaths: not an absolute path: {path}")));
    }
    let canon = std::fs::canonicalize(p).map_err(|_| RpcError::invalid_params(format!("isolation.readablePaths: the path does not exist: {path}")))?;
    if canon.parent().is_none() {
        return Err(RpcError::invalid_params("isolation.readablePaths: the root directory cannot be added"));
    }
    Ok(canon)
}

fn state_spellings(state: &Path) -> Vec<PathBuf> {
    let mut out = vec![state.to_path_buf()];
    out.extend(std::fs::canonicalize(state));
    let mut prefix = PathBuf::new();
    for part in state.components() {
        prefix.push(part);
        if let (Some(parent), Some(name)) = (prefix.parent(), prefix.file_name()) {
            if let Ok(parent) = std::fs::canonicalize(parent) {
                out.push(parent.join(name));
            }
        }
    }
    out
}

pub fn exposes_state(extra: &Path, state: &Path) -> bool {
    state_spellings(state).iter().any(|spelling| spelling.starts_with(extra))
}

fn state_full_spellings(state: &Path) -> Vec<PathBuf> {
    let mut out = vec![state.to_path_buf()];
    out.extend(std::fs::canonicalize(state));
    if let (Some(parent), Some(name)) = (state.parent(), state.file_name()) {
        out.extend(std::fs::canonicalize(parent).map(|p| p.join(name)));
    }
    out
}

fn session_folder_in_state(rel: &Path) -> bool {
    let parts: Vec<&std::ffi::OsStr> = rel.iter().collect();
    match parts.as_slice() {
        [top, _, ..] if *top == "worktrees" => true,
        [top, private, _, _, ..] if *top == "scratch" && *private == "private" => true,
        [top, agent, ..] if *top == "scratch" && *agent != "private" => true,
        _ => false,
    }
}

pub fn inside_state_at_all(path: &Path, state: &Path) -> bool {
    state_full_spellings(state).iter().any(|s| path.starts_with(s))
}

pub fn inside_state(path: &Path, state: &Path) -> bool {
    let spellings = state_full_spellings(state);
    let inside: Vec<&Path> = spellings.iter().filter_map(|s| path.strip_prefix(s).ok()).collect();
    !inside.is_empty() && !inside.iter().any(|rel| session_folder_in_state(rel))
}

pub fn protection_layers(protected: &[PathBuf], writable_roots: &[PathBuf]) -> Vec<(Vec<PathBuf>, PathBuf)> {
    let mut out: Vec<(Vec<PathBuf>, PathBuf)> = Vec::new();
    for p in protected {
        let Some(root) = writable_roots.iter().filter(|r| p.starts_with(r) && p != *r).max_by_key(|r| r.components().count()) else { continue };
        if out.iter().any(|(_, q)| q == p) {
            continue;
        }
        let mut between: Vec<PathBuf> = p.ancestors().skip(1).take_while(|a| *a != root.as_path()).map(Path::to_path_buf).collect();
        between.reverse();
        out.push((between, p.clone()));
    }
    out
}

fn spelling_under_writable(path: &Path, writable: &[PathBuf]) -> Option<PathBuf> {
    path.ancestors().skip(1).find_map(|a| {
        let real = std::fs::canonicalize(a).ok()?;
        writable.iter().find(|w| **w == real).map(|w| w.join(path.strip_prefix(a).unwrap_or(path)))
    })
}

fn create_missing_program_dirs(protected: &[PathBuf], writable_roots: &[PathBuf]) -> RpcResult<()> {
    for p in protected.iter().filter(|p| std::fs::symlink_metadata(p).is_err()) {
        let root = writable_roots.iter().filter(|r| p.starts_with(r) && *p != **r).max_by_key(|r| r.components().count());
        if !root.is_some_and(|root| create_program_dir(root, p)) {
            return Err(RpcError::spawn_failed(
                ErrorReason::SpawnError,
                format!("Cannot create the program folder {} to keep it read-only (D125): start the session in a project folder", p.display()),
            ));
        }
    }
    Ok(())
}

fn not_a_real_folder(path: &Path) -> RpcError {
    RpcError::spawn_failed(
        ErrorReason::SpawnError,
        format!(
            "{} is not a real folder (a link or a file), so bubblewrap cannot keep the program folders read-only inside the session's writable folders (D125): start the session in a project folder or make it a real folder",
            path.display()
        ),
    )
}

#[cfg(unix)]
fn create_program_dir(root: &Path, dir: &Path) -> bool {
    use nix::fcntl::OFlag;
    use nix::sys::stat::Mode;
    use std::os::fd::AsRawFd;
    let Ok(rel) = dir.strip_prefix(root) else { return false };
    let flags = OFlag::O_RDONLY | OFlag::O_DIRECTORY | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC;
    let Ok(raw) = nix::fcntl::open(root, flags, Mode::empty()) else { return false };
    let mut fd = owned_fd(raw);
    for part in rel {
        match nix::sys::stat::mkdirat(Some(fd.as_raw_fd()), part, Mode::from_bits_truncate(0o755)) {
            Ok(()) | Err(nix::errno::Errno::EEXIST) => {}
            Err(_) => return false,
        }
        let Ok(next) = nix::fcntl::openat(Some(fd.as_raw_fd()), part, flags, Mode::empty()) else { return false };
        fd = owned_fd(next);
    }
    true
}

#[cfg(not(unix))]
fn create_program_dir(_root: &Path, _dir: &Path) -> bool {
    false
}

fn protect_program_dirs(protected: &[PathBuf], writable_roots: &[PathBuf]) -> RpcResult<Vec<String>> {
    let is_dir = |p: &Path| std::fs::symlink_metadata(p).is_ok_and(|m| m.is_dir());
    for (between, p) in protection_layers(protected, writable_roots) {
        let mut missing = false;
        for node in between.iter().chain(std::iter::once(&p)) {
            match std::fs::symlink_metadata(node) {
                Ok(m) if m.is_dir() => {}
                Ok(_) => return Err(not_a_real_folder(node)),
                Err(_) => missing = true,
            }
        }
        if missing {
            create_missing_program_dirs(std::slice::from_ref(&p), writable_roots)?;
        }
    }
    let layers: Vec<(Vec<PathBuf>, PathBuf)> =
        protection_layers(protected, writable_roots).into_iter().filter(|(between, p)| is_dir(p) && between.iter().all(|a| is_dir(a))).collect();
    let mut nodes: Vec<PathBuf> = Vec::new();
    for a in layers.iter().flat_map(|(between, _)| between) {
        if !nodes.contains(a) {
            nodes.push(a.clone());
        }
    }
    nodes.sort_by_key(|a| a.components().count());
    let mut args = Vec::new();
    for a in nodes {
        let a = a.to_string_lossy().into_owned();
        args.extend(["--bind".into(), a.clone(), a]);
    }
    for (_, p) in layers {
        let p = p.to_string_lossy().into_owned();
        args.extend(["--ro-bind".into(), p.clone(), p]);
    }
    Ok(args)
}

pub fn refuse_unprotected_codex(plan: &Plan, cwd: &Path, home: Option<&Path>) -> RpcResult<()> {
    let Some(home) = home.filter(|_| plan.codex_own_sandbox) else { return Ok(()) };
    let kept = protected_program_dirs(home);
    for path in std::iter::once(cwd).chain(plan.writable.iter().map(PathBuf::as_path)) {
        if let Some(p) = kept.iter().find(|p| p.starts_with(path)) {
            return Err(RpcError::invalid_params(format!(
                "Codex runs in its own macOS sandbox here, which would leave {} writable; the folder {} holds it, so start Codex in a project folder (D125)",
                p.display(),
                path.display()
            )));
        }
    }
    Ok(())
}

pub fn host_home_from(home: Option<&str>) -> Option<PathBuf> {
    home.filter(|h| !h.is_empty() && *h != "/").map(PathBuf::from)
}

const SHIM_LAUNCHERS: &[&str] = &["mise", "asdf", "rtx"];

pub fn is_shim_launcher(path: &Path) -> bool {
    path.file_name().and_then(|n| n.to_str()).is_some_and(|n| SHIM_LAUNCHERS.contains(&n)) || path.iter().any(|c| c == "shims")
}

pub fn refuse_protected_path(path: &Path, home: Option<&Path>, what: &str) -> RpcResult<()> {
    let Some(home) = home else { return Ok(()) };
    let real = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    match protected_program_dirs(home).into_iter().find(|p| path.starts_with(p) || real.starts_with(p)) {
        Some(p) => Err(RpcError::invalid_params(format!(
            "The {what} {} lies in {}, a program folder that sessions keep read-only so the programs there stay trusted (D125)",
            path.display(),
            p.display()
        ))),
        None => Ok(()),
    }
}

pub fn refuse_state_path(path: &Path, state: &Path, what: &str) -> RpcResult<()> {
    if exposes_state(path, state) {
        return Err(RpcError::invalid_params(format!(
            "The {what} {} holds the Hive5 Core state directory (device token, other sessions) and cannot be given to a session",
            path.display()
        )));
    }
    if inside_state(path, state) {
        return Err(RpcError::invalid_params(format!(
            "The {what} {} lies inside the Hive5 Core state directory (device token, other sessions) and cannot be given to a session",
            path.display()
        )));
    }
    Ok(())
}

pub fn recheck_session_paths(roots: &[PathBuf], state: &Path, cwd: &Path, plan: &Plan) -> RpcResult<()> {
    let moved = |what: &str, path: &Path| {
        RpcError::spawn_failed(
            ErrorReason::SpawnError,
            format!("The {what} {} changed since the session started (it no longer resolves to the same folder): start a new session", path.display()),
        )
    };
    let canon = confine(roots, &cwd.to_string_lossy()).map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.message))?;
    if canon != cwd {
        return Err(moved("working directory", cwd));
    }
    refuse_state_path(&canon, state, "working directory").map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.message))?;
    for extra in plan.readable.iter().chain(plan.writable.iter()) {
        if std::fs::canonicalize(extra).ok().as_deref() != Some(extra.as_path()) {
            return Err(moved("extra path", extra));
        }
        refuse_state_path(extra, state, "extra path").map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.message))?;
    }
    for writable in &plan.writable {
        confine(roots, &writable.to_string_lossy()).map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.message))?;
    }
    if let (Some(uid), Some(gid)) = (plan.uid, plan.gid) {
        let extras = plan.readable.iter().map(|p| (p, false)).chain(plan.writable.iter().map(|p| (p, true)));
        for (path, write) in extras {
            if !uid_can_reach(path, uid, gid, write) {
                return Err(RpcError::spawn_failed(
                    ErrorReason::SpawnError,
                    format!("The session user {uid} cannot reach the extra path {} (a parent folder is closed to it)", path.display()),
                ));
            }
        }
    }
    Ok(())
}

#[cfg(unix)]
pub fn uid_can_reach(path: &Path, uid: u32, gid: u32, write: bool) -> bool {
    use std::os::unix::fs::MetadataExt;
    let allows = |meta: &std::fs::Metadata, bit: u32| {
        let mode = meta.mode();
        let shift = if meta.uid() == uid {
            6
        } else if meta.gid() == gid {
            3
        } else {
            0
        };
        (mode >> shift) & bit == bit
    };
    let mut ancestors: Vec<&Path> = path.ancestors().skip(1).collect();
    ancestors.reverse();
    for dir in ancestors {
        match std::fs::metadata(dir) {
            Ok(meta) if allows(&meta, 0o1) && !has_access_acl(dir) => {}
            _ => return false,
        }
    }
    !has_access_acl(path) && std::fs::metadata(path).is_ok_and(|meta| allows(&meta, if write { 0o6 } else { 0o4 }) && (!meta.is_dir() || allows(&meta, 0o1)))
}

#[cfg(target_os = "linux")]
pub fn has_access_acl(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(c_path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else { return true };
    // SAFETY: both strings are NUL-terminated and a zero-sized query writes nothing to the null buffer.
    let size = unsafe { libc::getxattr(c_path.as_ptr(), c"system.posix_acl_access".as_ptr(), std::ptr::null_mut(), 0) };
    if size >= 0 {
        return true;
    }
    let err = std::io::Error::last_os_error().raw_os_error();
    !matches!(err, Some(libc::ENODATA | libc::ENOTSUP))
}

#[cfg(all(unix, not(target_os = "linux")))]
pub fn has_access_acl(_path: &Path) -> bool {
    false
}

#[cfg(not(unix))]
pub fn uid_can_reach(_path: &Path, _uid: u32, _gid: u32, _write: bool) -> bool {
    true
}

pub fn recheck_binds(
    state: &Path,
    binds: &[PathBuf],
    pinned_exact: &[PathBuf],
    session_user: Option<(u32, u32)>,
    own_home: Option<&Path>,
    keep_missing: bool,
) -> RpcResult<Vec<(PathBuf, PathBuf)>> {
    let mut out = Vec::new();
    for bind in binds {
        let exists = bind.exists();
        if !exists && (!keep_missing || std::fs::symlink_metadata(bind).is_ok()) {
            continue;
        }
        let canon = if exists {
            std::fs::canonicalize(bind).map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("{}: {e}", bind.display())))?
        } else {
            crate::seatbelt::canonical(bind)
        };
        let in_own_home = own_home.is_some_and(|h| bind.starts_with(h));
        check_bind_location(state, bind, &canon, pinned_exact.contains(bind) || in_own_home, in_own_home)?;
        if let Some((uid, gid)) = session_user.filter(|_| exists) {
            if !uid_can_reach(&canon, uid, gid, false) {
                return Err(RpcError::spawn_failed(
                    ErrorReason::SpawnError,
                    format!("The session user {uid} cannot reach the config folder {}", bind.display()),
                ));
            }
        }
        out.push((bind.clone(), canon));
    }
    Ok(out)
}

fn check_bind_location(state: &Path, bind: &Path, canon: &Path, exact: bool, in_own_home: bool) -> RpcResult<()> {
    if exact && canon != bind {
        return Err(RpcError::spawn_failed(
            ErrorReason::SpawnError,
            format!("The config folder {} changed since the session started (it no longer resolves to the same folder): start a new session", bind.display()),
        ));
    }
    if in_own_home {
        return Ok(());
    }
    refuse_state_path(canon, state, "config folder").map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.message))?;
    if inside_state_at_all(bind, state) || inside_state_at_all(canon, state) {
        return Err(RpcError::spawn_failed(
            ErrorReason::SpawnError,
            format!("The config folder {} lies inside the Hive5 Core state directory and cannot be given to a session", bind.display()),
        ));
    }
    Ok(())
}

#[derive(Default)]
pub struct Pinned {
    #[cfg(target_os = "linux")]
    entries: Vec<(PathBuf, std::os::fd::OwnedFd)>,
}

impl Pinned {
    #[cfg(target_os = "linux")]
    pub fn open(targets: &[(PathBuf, PathBuf)]) -> std::io::Result<Self> {
        let mut entries: Vec<(PathBuf, std::os::fd::OwnedFd)> = Vec::new();
        for (dest, target) in targets {
            if entries.iter().any(|(d, _)| d == dest) {
                continue;
            }
            entries.push((dest.clone(), pin_path(target)?));
        }
        Ok(Self { entries })
    }

    #[cfg(not(target_os = "linux"))]
    pub fn open(_targets: &[(PathBuf, PathBuf)]) -> std::io::Result<Self> {
        Ok(Self::default())
    }

    pub fn retain_used(&mut self, used: &[i32]) {
        #[cfg(target_os = "linux")]
        {
            use std::os::fd::AsRawFd;
            self.entries.retain(|(_, fd)| used.contains(&fd.as_raw_fd()));
        }
        #[cfg(not(target_os = "linux"))]
        let _ = used;
    }

    pub fn sources(&self) -> Vec<(PathBuf, i32)> {
        #[cfg(target_os = "linux")]
        {
            use std::os::fd::AsRawFd;
            self.entries.iter().map(|(d, fd)| (d.clone(), fd.as_raw_fd())).collect()
        }
        #[cfg(not(target_os = "linux"))]
        Vec::new()
    }

    pub fn keep_in_child(&self, cmd: &mut tokio::process::Command) {
        #[cfg(target_os = "linux")]
        if !self.entries.is_empty() {
            keep_fds_in_child(cmd, self.sources().into_iter().map(|(_, fd)| fd).collect());
        }
        #[cfg(not(target_os = "linux"))]
        let _ = cmd;
    }
}

#[cfg(target_os = "linux")]
pub fn pin_path(path: &Path) -> std::io::Result<std::os::fd::OwnedFd> {
    use nix::fcntl::OFlag;
    use nix::sys::stat::Mode;
    use std::os::fd::AsRawFd;
    let mut names = Vec::new();
    for part in path.components() {
        match part {
            std::path::Component::RootDir => {}
            std::path::Component::Normal(name) => names.push(name),
            _ => return Err(std::io::Error::other(format!("{} is not a canonical path", path.display()))),
        }
    }
    let mut fd = owned_fd(nix::fcntl::open("/", OFlag::O_PATH | OFlag::O_DIRECTORY | OFlag::O_CLOEXEC, Mode::empty()).map_err(std::io::Error::from)?);
    let count = names.len();
    for (i, name) in names.into_iter().enumerate() {
        let mut flags = OFlag::O_PATH | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC;
        if i + 1 < count {
            flags |= OFlag::O_DIRECTORY;
        }
        fd = owned_fd(nix::fcntl::openat(Some(fd.as_raw_fd()), name, flags, Mode::empty()).map_err(std::io::Error::from)?);
    }
    let st = nix::sys::stat::fstat(fd.as_raw_fd()).map_err(std::io::Error::from)?;
    if nix::sys::stat::SFlag::from_bits_truncate(st.st_mode & nix::sys::stat::SFlag::S_IFMT.bits()) == nix::sys::stat::SFlag::S_IFLNK {
        return Err(std::io::Error::other(format!("{} is a symbolic link", path.display())));
    }
    let target = std::fs::read_link(format!("/proc/self/fd/{}", fd.as_raw_fd()))?;
    if target != path {
        return Err(std::io::Error::other(format!("{} moved while it was opened", path.display())));
    }
    Ok(fd)
}

#[cfg(target_os = "linux")]
pub fn keep_fds_in_child(cmd: &mut tokio::process::Command, fds: Vec<std::os::fd::RawFd>) {
    // SAFETY: fcntl is async-signal-safe; it only clears FD_CLOEXEC on descriptors this child inherited.
    unsafe {
        cmd.pre_exec(move || {
            for fd in &fds {
                if libc::fcntl(*fd, libc::F_SETFD, 0) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
}

pub fn require_dropped_uid(caps: &Caps, plan: &Plan, kind: crate::types::SessionKind) -> RpcResult<()> {
    if !caps.root || plan.uid.is_some() {
        return Ok(());
    }
    Err(RpcError::spawn_failed(
        ErrorReason::IsolationRequired,
        match kind {
            crate::types::SessionKind::Terminal => "Terminals are not available when Hive5 Core runs as root (sessions must run as a separate user)",
            crate::types::SessionKind::Agent => {
                "Hive5 Core runs as root: an agent session needs a separate user (isolation.runAsKey and isolation.runAs.enabled)"
            }
        },
    ))
}

pub fn inside_roots(roots: &[PathBuf], canon: &Path) -> bool {
    roots.iter().any(|r| {
        let root = std::fs::canonicalize(r).unwrap_or_else(|_| r.clone());
        canon.starts_with(&root)
    })
}

#[derive(Debug, Clone, Default)]
pub struct Caps {
    pub root: bool,
    pub bwrap: Option<PathBuf>,
    pub bwrap_as: std::sync::Arc<Mutex<HashMap<u32, bool>>>,
    pub cgroup: crate::cgroup::Cgroups,
    pub seccomp: bool,
    pub seatbelt: Option<PathBuf>,
    pub sandbox_reason: Option<String>,
    pub bwrap_bind_fd: bool,
}

impl Caps {
    pub fn probe() -> Self {
        #[cfg(unix)]
        let root = nix::unistd::geteuid().is_root();
        #[cfg(not(unix))]
        let root = false;
        let bwrap = probe_bwrap();
        let seatbelt = crate::seatbelt::probe_reason();
        let sandbox_reason = if cfg!(target_os = "linux") {
            bwrap.as_ref().err().cloned()
        } else if cfg!(target_os = "macos") {
            seatbelt.as_ref().err().cloned()
        } else {
            Some("this operating system has no Hive5 sandbox".into())
        };
        let bwrap_bind_fd = bwrap.as_ref().is_ok_and(|b| bwrap_has_bind_fd(b));
        Self {
            root,
            bwrap: bwrap.ok(),
            bwrap_as: Default::default(),
            cgroup: Default::default(),
            seccomp: false,
            seatbelt: seatbelt.ok(),
            sandbox_reason,
            bwrap_bind_fd,
        }
    }

    pub fn bwrap_for(&self, uid: Option<u32>) -> Option<PathBuf> {
        let bin = self.bwrap.clone()?;
        let Some(uid) = uid else { return Some(bin) };
        if !self.root {
            return Some(bin);
        }
        let mut cache = self.bwrap_as.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let ok = *cache.entry(uid).or_insert_with(|| bwrap_works(&bin, Some(uid)));
        drop(cache);
        ok.then_some(bin)
    }
}

const WINDOWS_EXTENSIONS: &[&str] = &["com", "exe", "bat", "cmd"];

fn which_in(path_var: &str, prog: &str) -> Option<PathBuf> {
    let with_ext = cfg!(windows) && Path::new(prog).extension().is_none();
    std::env::split_paths(path_var).find_map(|d| {
        let p = d.join(prog);
        if is_executable(&p) {
            return Some(p);
        }
        if !with_ext {
            return None;
        }
        WINDOWS_EXTENSIONS.iter().map(|ext| p.with_extension(ext)).find(|p| is_executable(p))
    })
}

fn is_path(prog: &str) -> bool {
    prog.contains('/') || (cfg!(windows) && (prog.contains('\\') || Path::new(prog).is_absolute()))
}

pub fn is_executable(p: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    p.is_file()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostProgram {
    NotFound,
    Refused(String),
}

pub fn protected_program_dirs(home: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![home.join(".local/bin"), home.join(".local/share"), home.join("bin")];
    let resolved: Vec<PathBuf> = dirs.iter().map(|d| crate::seatbelt::canonical(d)).filter(|d| !dirs.contains(d)).collect();
    dirs.extend(resolved);
    dirs
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BinRoots {
    pub untrusted: Vec<PathBuf>,
    pub protected: Vec<PathBuf>,
}

impl BinRoots {
    pub fn refuses(&self, path: &Path) -> bool {
        self.untrusted.iter().any(|root| {
            path.starts_with(root) && !self.protected.iter().any(|p| p.starts_with(root) && p != root && (path.starts_with(p) || p.starts_with(path)))
        })
    }
}

pub fn untrusted_bin_roots(home: Option<&Path>, workspace_roots: &[PathBuf], state: Option<&Path>, extra: &[PathBuf]) -> BinRoots {
    let mut roots: Vec<PathBuf> =
        home.into_iter().flat_map(|h| [h.join(".claude"), h.join(".claude.json"), h.join(".config/claude"), h.join(".codex")]).collect();
    roots.extend(["/tmp", "/private/tmp", "/var/tmp", "/private/var/tmp"].map(PathBuf::from));
    roots.extend(workspace_roots.iter().cloned());
    roots.extend(state.map(Path::to_path_buf));
    roots.extend(extra.iter().cloned());
    let resolved: Vec<PathBuf> = roots.iter().filter_map(|r| std::fs::canonicalize(r).ok()).collect();
    roots.extend(resolved);
    BinRoots { untrusted: roots, protected: home.map(protected_program_dirs).unwrap_or_default() }
}

const MAX_LINK_HOPS: u32 = 40;

pub fn process_tmpdir() -> Vec<PathBuf> {
    std::env::var_os("TMPDIR").filter(|t| !t.is_empty()).map(PathBuf::from).into_iter().collect()
}

fn refused_folder(path: &Path) -> String {
    format!(
        "{} lies in a folder that agent sessions can write, so it is not run outside the sandbox; to use it anyway set its path explicitly in the configuration (claudePath, codexPath, rexPath, orcaPath)",
        path.display()
    )
}

#[cfg(unix)]
fn walk_checked(path: &Path, roots: &BinRoots, owners: &[u32]) -> Result<PathBuf, String> {
    use std::os::unix::fs::MetadataExt;
    if !path.is_absolute() {
        return Err(format!("{} is not an absolute path", path.display()));
    }
    let push =
        |stack: &mut Vec<std::ffi::OsString>, p: &Path| stack.extend(p.iter().filter(|c| *c != "/" && *c != ".").map(std::ffi::OsStr::to_os_string).rev());
    let mut pending = Vec::new();
    push(&mut pending, path);
    let mut current = PathBuf::from("/");
    let mut hops = 0;
    while let Some(name) = pending.pop() {
        if name == ".." {
            current.pop();
            continue;
        }
        let next = current.join(&name);
        if roots.refuses(&next) {
            return Err(refused_folder(&next));
        }
        let meta = std::fs::symlink_metadata(&next).map_err(|e| format!("{}: {e}", next.display()))?;
        if !owners.contains(&meta.uid()) {
            return Err(format!("{} belongs to another user", next.display()));
        }
        let folder = std::fs::metadata(&current).map_err(|e| format!("{}: {e}", current.display()))?;
        if folder.mode() & 0o002 != 0 && folder.mode() & 0o1000 == 0 {
            return Err(format!("{} can be changed by every user (world writable)", current.display()));
        }
        if meta.file_type().is_symlink() {
            hops += 1;
            if hops > MAX_LINK_HOPS {
                return Err(format!("{} has too many links", path.display()));
            }
            let target = std::fs::read_link(&next).map_err(|e| format!("{}: {e}", next.display()))?;
            if target.is_absolute() {
                current = PathBuf::from("/");
            }
            push(&mut pending, &target);
            continue;
        }
        if pending.is_empty() && meta.mode() & 0o002 != 0 {
            return Err(format!("{} can be changed by every user (world writable)", next.display()));
        }
        current = next;
    }
    Ok(current)
}

pub fn trusted_host_binary(path: &Path, roots: &BinRoots) -> Result<PathBuf, String> {
    if roots.refuses(path) {
        return Err(refused_folder(path));
    }
    #[cfg(unix)]
    {
        let last = walk_checked(path, roots, &[nix::unistd::geteuid().as_raw(), 0])?;
        if is_shim_launcher(path) || is_shim_launcher(&last) {
            return Err(format!(
                "{} is a version-manager shim, whose configuration agent sessions can change; set its path explicitly in the configuration (claudePath, codexPath, rexPath, orcaPath) to use it",
                path.display()
            ));
        }
    }
    #[cfg(not(unix))]
    {
        let real = std::fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))?;
        if roots.refuses(&real) {
            return Err(refused_folder(path));
        }
    }
    Ok(path.to_path_buf())
}

pub fn first_trusted(candidates: impl IntoIterator<Item = PathBuf>, roots: &BinRoots) -> Option<PathBuf> {
    candidates.into_iter().find(|p| is_executable(p) && trusted_host_binary(p, roots).is_ok())
}

pub fn resolve_host_program(prog: &str, path_var: Option<&str>, roots: &BinRoots) -> Result<PathBuf, HostProgram> {
    if is_path(prog) {
        let p = PathBuf::from(prog);
        return if is_executable(&p) { Ok(p) } else { Err(HostProgram::NotFound) };
    }
    let mut refused = None;
    for dir in std::env::split_paths(path_var.ok_or(HostProgram::NotFound)?).filter(|d| d.is_absolute()) {
        let Some(candidate) = which_in(&dir.to_string_lossy(), prog) else { continue };
        match trusted_host_binary(&candidate, roots) {
            Ok(p) => return Ok(p),
            Err(e) => refused = refused.or(Some(e)),
        }
    }
    Err(refused.map_or(HostProgram::NotFound, HostProgram::Refused))
}

/// Resolve a program name against a PATH value (absolute / relative paths are checked as-is). On
/// Windows a name without an extension also matches `<name>.com/.exe/.bat/.cmd`.
pub fn resolve_program(prog: &str, path_var: Option<&str>) -> Option<PathBuf> {
    if is_path(prog) {
        let p = PathBuf::from(prog);
        return is_executable(&p).then_some(p);
    }
    which_in(path_var?, prog)
}

fn bwrap_has_bind_fd(bin: &Path) -> bool {
    std::process::Command::new(bin)
        .arg("--help")
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains("--bind-fd"))
}

fn probe_bwrap() -> Result<PathBuf, String> {
    if !cfg!(target_os = "linux") {
        return Err("bubblewrap is Linux only".into());
    }
    let bin = crate::host_tools::resolve("bwrap", &std::env::var("PATH").unwrap_or_default()).map_err(|e| e.replacen("bwrap", "bubblewrap (bwrap)", 1))?;
    if bwrap_works(&bin, None) {
        Ok(bin)
    } else {
        Err("bubblewrap cannot create a sandbox here (unprivileged user namespaces are blocked, e.g. by AppArmor or a container)".into())
    }
}

/// Run a trivial bwrap sandbox with the same flags sessions get (optionally as `uid`, with
/// no-new-privs like a real session) and report whether it succeeded.
fn bwrap_works(bin: &Path, uid: Option<u32>) -> bool {
    let mut cmd = std::process::Command::new(bin);
    cmd.args(["--die-with-parent", "--unshare-all", "--share-net", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "true"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(unix)]
    if let Some(uid) = uid {
        use std::os::unix::process::CommandExt;
        // SAFETY: only async-signal-safe libc calls between fork and exec.
        unsafe {
            cmd.pre_exec(move || {
                if libc::setgroups(0, std::ptr::null()) != 0 || libc::setgid(uid) != 0 || libc::setuid(uid) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                #[cfg(target_os = "linux")]
                libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
                Ok(())
            });
        }
    }
    #[cfg(not(unix))]
    let _ = uid;
    let ok = cmd.status().is_ok_and(|s| s.success());
    if !ok {
        tracing::warn!(uid = ?uid, "bwrap sandbox does not work here (user namespaces unavailable?); sessions run without it");
    }
    ok
}

/// Whether `exe sandbox-exec` loads the seccomp filter into a trivial bwrap sandbox (§9.8). When
/// it does not (an architecture without a filter, a kernel without seccomp filters), bwrap
/// sessions run without one and `features` lacks `seccomp`.
pub fn seccomp_works(exe: &Path, bwrap: &Path) -> bool {
    if !crate::seccomp::supported() {
        return false;
    }
    let ok = std::process::Command::new(exe)
        .args(["sandbox-exec", "--seccomp", "strict", "--"])
        .arg(bwrap)
        .args(["--die-with-parent", "--unshare-all", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "true"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    if !ok {
        tracing::warn!("the seccomp filter does not load into a bwrap sandbox here; sandboxed sessions run without it");
    }
    ok
}

/// What will be applied to one spawn.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub uid: Option<u32>,
    pub gid: Option<u32>,
    pub bwrap: Option<PathBuf>,
    pub network: bool,
    pub writable: Vec<PathBuf>,
    /// extra read-only paths (`isolation.readablePaths`, PLQ-554), canonical
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub readable: Vec<PathBuf>,
    pub limits: Option<IsolationLimits>,
    /// sandbox requested but unavailable (non-required); a notice is emitted
    pub sandbox_unavailable: bool,
    /// `network.mode: proxy`: the session's egress allowlist (normalized; §9.7)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub egress: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mcp_origins: Vec<crate::egress::McpOrigin>,
    #[serde(skip)]
    pub app_port: Option<u16>,
    #[serde(skip)]
    pub ingress_port: Option<u16>,
    #[serde(default)]
    pub cgroup: Option<crate::cgroup::CgroupPlan>,
    #[serde(default)]
    pub cgroup_unavailable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seatbelt: Option<PathBuf>,
    #[serde(default)]
    pub codex_own_sandbox: bool,
}

impl Plan {
    pub fn local_origins(&self) -> Vec<crate::egress::McpOrigin> {
        let app = self.app_port.map(|port| crate::egress::McpOrigin { host: "127.0.0.1".into(), port });
        self.mcp_origins.iter().cloned().chain(app).collect()
    }

    pub fn cgroup_kind(&self) -> crate::types::CgroupKind {
        self.cgroup.map(|c| c.kind).unwrap_or_default()
    }

    pub fn sandbox_name(&self) -> &'static str {
        if self.bwrap.is_some() {
            "bwrap"
        } else if self.seatbelt.is_some() {
            "seatbelt"
        } else {
            "none"
        }
    }

    pub fn exempt_codex_from_seatbelt(&mut self, cfg: &Config, opts: Option<&IsolationOptions>) -> RpcResult<()> {
        if self.seatbelt.is_none() {
            return Ok(());
        }
        if chosen_required(cfg, opts) == Some(true) {
            return Err(RpcError::spawn_failed(
                ErrorReason::IsolationUnavailable,
                "The Seatbelt sandbox cannot wrap Codex (macOS does not nest Seatbelt sandboxes and Codex runs its commands in its own)",
            ));
        }
        self.seatbelt = None;
        self.codex_own_sandbox = true;
        Ok(())
    }
}

fn mcp_origins(raw: &[String]) -> RpcResult<Vec<crate::egress::McpOrigin>> {
    if raw.len() > crate::egress::MAX_MCP_ORIGINS {
        return Err(RpcError::invalid_params(format!("isolation.network.mcpOrigins: at most {} entries", crate::egress::MAX_MCP_ORIGINS)));
    }
    let mut out: Vec<crate::egress::McpOrigin> = Vec::new();
    for r in raw {
        let o = crate::egress::parse_mcp_origin(r).map_err(|m| RpcError::invalid_params(format!("isolation.network.mcpOrigins: {m}")))?;
        if !out.contains(&o) {
            out.push(o);
        }
    }
    Ok(out)
}

pub fn check_mcp_origins(plan: &Plan, servers: Option<&BTreeMap<String, serde_json::Value>>) -> RpcResult<()> {
    let urls: Vec<crate::egress::McpOrigin> = servers
        .into_iter()
        .flatten()
        .filter(|(_, c)| matches!(c.get("type").and_then(serde_json::Value::as_str), Some("http" | "sse")))
        .filter_map(|(_, c)| c.get("url").and_then(serde_json::Value::as_str).and_then(crate::egress::url_origin))
        .collect();
    match plan.mcp_origins.iter().find(|o| !urls.contains(o)) {
        Some(o) => {
            Err(RpcError::invalid_params(format!("isolation.network.mcpOrigins: {} is not the origin of an http MCP server of this session", o.authority())))
        }
        None => Ok(()),
    }
}

pub fn sandbox_proxy_port(plan: &Plan) -> u16 {
    let taken = |p: u16| plan.ingress_port == Some(p) || plan.local_origins().iter().any(|o| o.is_no_proxy_loopback() && o.port == p);
    (crate::sandbox::SANDBOX_PROXY_PORT..=u16::MAX).find(|p| !taken(*p)).unwrap_or(crate::sandbox::SANDBOX_PROXY_PORT)
}

fn chosen_required(cfg: &Config, opts: Option<&IsolationOptions>) -> Option<bool> {
    opts.and_then(|o| o.required).or(cfg.isolation.required)
}

fn no_sandbox(what: &str, for_the_proxy: bool) -> RpcError {
    let why = if for_the_proxy {
        "; a session with network mode proxy needs one. To run it without a sandbox on purpose, set isolation.required to false in the request or in config.json"
    } else {
        ""
    };
    RpcError::spawn_failed(ErrorReason::IsolationUnavailable, format!("{what}{why}"))
}

pub fn plan(
    caps: &Caps,
    cfg: &Config,
    opts: Option<&IsolationOptions>,
    roots: &[PathBuf],
    allow_run_as: bool,
    uid_for_key: impl FnOnce(&str) -> RpcResult<u32>,
) -> RpcResult<Plan> {
    let default = IsolationOptions::default();
    let o = opts.unwrap_or(&default);
    let chosen_required = chosen_required(cfg, opts);
    let mut plan = Plan { network: true, limits: o.limits.clone(), ..Default::default() };
    match o.network.as_ref() {
        None | Some(NetworkOption::Enabled(true)) => {}
        Some(NetworkOption::Enabled(false)) => plan.network = false,
        Some(NetworkOption::Policy(p)) => match p.mode {
            NetworkMode::Direct => {}
            NetworkMode::None => plan.network = false,
            NetworkMode::Proxy => {
                let allow = crate::egress::session_allowlist(p.include_defaults.unwrap_or(true), p.allow.as_deref().unwrap_or_default())
                    .map_err(|m| RpcError::invalid_params(format!("isolation.network.allow: {m}")))?;
                plan.egress = Some(allow);
                plan.mcp_origins = mcp_origins(p.mcp_origins.as_deref().unwrap_or_default())?;
            }
        },
    }
    if let Some(NetworkOption::Policy(p)) = o.network.as_ref() {
        if p.mode != NetworkMode::Proxy && p.mcp_origins.as_ref().is_some_and(|m| !m.is_empty()) {
            return Err(RpcError::invalid_params("isolation.network.mcpOrigins: only in network mode proxy"));
        }
    }

    if let Some(key) = o.run_as_key.as_deref().filter(|k| !k.is_empty()) {
        let possible = cfg.isolation.run_as.enabled && caps.root && allow_run_as && cfg!(unix);
        if possible {
            let uid = uid_for_key(key)?;
            plan.uid = Some(uid);
            plan.gid = Some(uid);
        } else if chosen_required == Some(true) {
            return Err(RpcError::spawn_failed(
                ErrorReason::IsolationUnavailable,
                "Running as a separate user is not available (needs a daemon with root privileges and isolation.runAs.enabled)",
            ));
        }
    }

    let proxied = plan.egress.is_some();
    let required = chosen_required.unwrap_or(proxied);
    let for_the_proxy = proxied && chosen_required.is_none();
    let chosen_mode = o.sandbox.or(cfg.isolation.sandbox);
    let mode = chosen_mode.unwrap_or_else(|| if proxied && required { SandboxMode::platform() } else { SandboxMode::None });
    match mode {
        SandboxMode::None if proxied && required && chosen_mode.is_none() => return Err(no_sandbox("This computer has no Hive5 sandbox", for_the_proxy)),
        SandboxMode::None => {}
        SandboxMode::Seatbelt => match &caps.seatbelt {
            Some(b) => plan.seatbelt = Some(b.clone()),
            None if required => return Err(no_sandbox("The Seatbelt sandbox is not available on this computer (macOS only)", for_the_proxy)),
            None => plan.sandbox_unavailable = true,
        },
        SandboxMode::Bwrap | SandboxMode::Auto => match caps.bwrap_for(plan.uid) {
            Some(b) => plan.bwrap = Some(b),
            None if required => return Err(no_sandbox("The bwrap sandbox is not available on this computer", for_the_proxy)),
            None => plan.sandbox_unavailable = mode == SandboxMode::Bwrap,
        },
    }

    for w in o.writable_paths.iter().flatten() {
        let canon = confine(roots, w)?;
        plan.writable.push(canon);
    }
    for r in o.readable_paths.iter().flatten() {
        plan.readable.push(readable_path(r)?);
    }

    plan.cgroup = caps.cgroup.plan(o.limits.as_ref(), plan.uid);
    if plan.cgroup.is_some() {
        if let Some(l) = plan.limits.as_mut() {
            l.memory_mb = None;
            l.max_processes = None;
        }
    } else {
        let requested = o.limits.as_ref().is_some_and(|l| l.memory_mb.is_some() || l.max_processes.is_some() || l.cpu_percent.is_some());
        plan.cgroup_unavailable = caps.cgroup.expected() && (requested || caps.cgroup.config.mode != crate::cgroup::CgroupMode::Auto);
    }
    Ok(plan)
}

pub const ETC_BINDS: &[&str] = &[
    "resolv.conf",
    "hosts",
    "host.conf",
    "nsswitch.conf",
    "gai.conf",
    "services",
    "protocols",
    "networks",
    "passwd",
    "group",
    "ssl",
    "pki",
    "ca-certificates",
    "crypto-policies",
    "ld.so.cache",
    "ld.so.conf",
    "ld.so.conf.d",
    "localtime",
    "timezone",
    "locale.alias",
    "locale.conf",
    "os-release",
    "lsb-release",
    "debian_version",
    "alpine-release",
    "redhat-release",
    "fedora-release",
    "arch-release",
    "alternatives",
    "shells",
    "profile",
    "profile.d",
    "bash.bashrc",
    "bashrc",
    "inputrc",
    "zsh",
    "zshrc",
    "zshenv",
    "zprofile",
    "fish",
    "terminfo",
    "vimrc",
    "vim",
    "nanorc",
    "gitconfig",
    "ssh/ssh_config",
    "ssh/ssh_config.d",
    "ssh/ssh_known_hosts",
    "npmrc",
    "pip.conf",
    "wgetrc",
    "mime.types",
    "magic",
    "fonts",
    "mtab",
];

pub fn sandbox_argv(
    plan: &Plan,
    cwd: &Path,
    ro: &[PathBuf],
    binds: &[PathBuf],
    argv: &[String],
    helpers: &crate::sandbox::Helpers,
    env: &BTreeMap<String, String>,
) -> RpcResult<Vec<String>> {
    sandbox_argv_pinned(plan, cwd, ro, binds, argv, helpers, env, None).map(|(a, _)| a)
}

#[derive(Debug, Default)]
pub struct MountPins {
    pub mounts: Vec<(PathBuf, bool)>,
    pub required: Vec<PathBuf>,
    pub fds: Vec<(PathBuf, i32)>,
}

impl MountPins {
    pub fn new(mounts: Vec<(PathBuf, bool)>, candidates: &[(PathBuf, PathBuf)]) -> (Self, Vec<(PathBuf, PathBuf)>) {
        let targets: Vec<(PathBuf, PathBuf)> = candidates.iter().filter(|(dest, _)| mounts.iter().any(|(d, _)| d == dest)).cloned().collect();
        let required = candidates.iter().map(|(dest, _)| dest.clone()).collect();
        (Self { mounts, required, fds: Vec::new() }, targets)
    }
}

#[expect(clippy::too_many_arguments, reason = "the sandbox argv takes every input of one spawn")]
pub fn sandbox_argv_pinned(
    plan: &Plan,
    cwd: &Path,
    ro: &[PathBuf],
    binds: &[PathBuf],
    argv: &[String],
    helpers: &crate::sandbox::Helpers,
    env: &BTreeMap<String, String>,
    pins: Option<&MountPins>,
) -> RpcResult<(Vec<String>, Vec<i32>)> {
    let ro: Vec<PathBuf> = ro.iter().chain(plan.readable.iter()).cloned().collect();
    let ro = ro.as_slice();
    match &plan.seatbelt {
        Some(bin) if plan.bwrap.is_none() => {
            let spec = seatbelt_spec(plan, cwd, ro, binds, argv, helpers, env);
            create_missing_program_dirs(&spec.protected, &spec.writable)?;
            Ok((crate::seatbelt::argv(bin, &spec, argv), Vec::new()))
        }
        _ => bwrap_argv_pinned(plan, cwd, ro, binds, argv, helpers, pins),
    }
}

fn bind_args(a: &mut Vec<String>, writable: bool, dest: &Path, pins: Option<&MountPins>, used: &mut Vec<i32>) -> RpcResult<()> {
    let d = dest.to_string_lossy().into_owned();
    let fd = pins.and_then(|p| p.fds.iter().find(|(p, fd)| p == dest && !used.contains(fd)));
    match fd {
        Some((_, fd)) => {
            used.push(*fd);
            a.extend([if writable { "--bind-fd" } else { "--ro-bind-fd" }.into(), fd.to_string(), d]);
        }
        None if pins.is_some_and(|p| p.required.iter().any(|r| r == dest)) => {
            return Err(RpcError::spawn_failed(
                ErrorReason::SpawnError,
                format!("The session folder {d} was not opened before the spawn: start the turn again"),
            ));
        }
        None => a.extend([if writable { "--bind" } else { "--ro-bind" }.into(), d.clone(), d]),
    }
    Ok(())
}

fn program_ro_dirs(ro: &[PathBuf], argv: &[String], helpers: &crate::sandbox::Helpers, plan: &Plan) -> Vec<PathBuf> {
    let mut ro_dirs: Vec<PathBuf> = ro.to_vec();
    if let Some(prog) = argv.first() {
        let p = Path::new(prog);
        if let Some(parent) = p.parent() {
            ro_dirs.push(parent.to_path_buf());
        }
        if let Ok(real) = std::fs::canonicalize(p) {
            if let Some(parent) = real.parent() {
                ro_dirs.push(parent.to_path_buf());
            }
        }
    }
    if let (Some(exe), Some(_), Some(_)) = (&helpers.exe, &helpers.egress_socket, &plan.egress) {
        if let Some(parent) = exe.parent() {
            ro_dirs.push(parent.to_path_buf());
        }
    }
    ro_dirs
}

pub fn pin_candidates(plan: &Plan, cwd: &Path, checked_binds: &[(PathBuf, PathBuf)]) -> Vec<(PathBuf, PathBuf)> {
    let mut targets: Vec<(PathBuf, PathBuf)> = vec![(cwd.to_path_buf(), cwd.to_path_buf())];
    targets.extend(plan.writable.iter().chain(plan.readable.iter()).map(|p| (p.clone(), p.clone())));
    targets.extend(checked_binds.iter().cloned());
    targets
}

pub fn session_mounts(plan: &Plan, cwd: &Path, ro: &[PathBuf], binds: &[PathBuf], argv: &[String], helpers: &crate::sandbox::Helpers) -> Vec<(PathBuf, bool)> {
    let all_ro: Vec<PathBuf> = ro.iter().chain(plan.readable.iter()).cloned().collect();
    bwrap_user_mounts(plan, cwd, &all_ro, binds, argv, helpers)
}

fn bwrap_user_mounts(plan: &Plan, cwd: &Path, ro: &[PathBuf], binds: &[PathBuf], argv: &[String], helpers: &crate::sandbox::Helpers) -> Vec<(PathBuf, bool)> {
    let mut entries: Vec<(PathBuf, bool)> = Vec::new();
    let mut add = |dest: &Path, writable: bool| {
        let was_writable = entries.iter().position(|(d, _)| d == dest).is_some_and(|i| entries.remove(i).1);
        entries.push((dest.to_path_buf(), writable || was_writable));
    };
    for r in program_ro_dirs(ro, argv, helpers, plan) {
        if !r.starts_with("/usr") && r.exists() {
            add(&r, false);
        }
    }
    for b in binds.iter().chain(plan.writable.iter()) {
        if b.exists() {
            add(b, true);
        }
    }
    add(cwd, true);
    entries
}

pub fn seatbelt_config_binds(checked: Vec<(PathBuf, PathBuf)>, explicit: &[PathBuf]) -> RpcResult<Vec<(PathBuf, PathBuf)>> {
    let mut out = Vec::new();
    for (dest, canon) in checked {
        let link = std::fs::symlink_metadata(&dest).is_ok_and(|m| m.file_type().is_symlink());
        let in_place = match (dest.parent(), dest.file_name()) {
            (Some(parent), Some(name)) => crate::seatbelt::canonical(parent).join(name) == canon,
            _ => false,
        };
        if !link && in_place {
            out.push((dest, canon));
        } else if explicit.contains(&dest) {
            return Err(RpcError::spawn_failed(
                ErrorReason::SpawnError,
                format!(
                    "The config folder {} is a link (or lies behind one), which Seatbelt would follow: point the configuration at the real folder",
                    dest.display()
                ),
            ));
        } else {
            tracing::warn!(path = %dest.display(), "a default config entry that is a link is not made writable under Seatbelt");
        }
    }
    Ok(out)
}

#[cfg(unix)]
pub fn own_uid() -> u32 {
    nix::unistd::geteuid().as_raw()
}

#[cfg(not(unix))]
pub fn own_uid() -> u32 {
    0
}

const MAX_UNLOCK_DEPTH: u32 = 64;

pub fn remove_tree_forcefully(root: &Path, owner: u32) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use nix::fcntl::OFlag;
        let flags = OFlag::O_RDONLY | OFlag::O_DIRECTORY | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC;
        if let Ok(raw) = nix::fcntl::open(root, flags, nix::sys::stat::Mode::empty()) {
            let _ = unlock_dir(&owned_fd(raw), owner, 0);
        }
    }
    #[cfg(not(unix))]
    let _ = owner;
    std::fs::remove_dir_all(root)
}

#[cfg(unix)]
fn unlock_dir(dir: &std::os::fd::OwnedFd, owner: u32, depth: u32) -> bool {
    use nix::fcntl::{AtFlags, OFlag};
    use nix::sys::stat::{fchmod, fstat, fstatat, Mode, SFlag};
    use std::os::fd::AsRawFd;
    let Ok(st) = fstat(dir.as_raw_fd()) else { return true };
    if st.st_uid == owner {
        clear_flags(dir);
        if let Err(e) = fchmod(dir.as_raw_fd(), Mode::from_bits_truncate(0o700)) {
            tracing::warn!(error = %e, "cannot reopen a session folder for removal");
        }
    }
    if depth >= MAX_UNLOCK_DEPTH {
        return true;
    }
    let names: Vec<std::ffi::CString> = {
        let mut listing = match nix::dir::Dir::openat(Some(dir.as_raw_fd()), ".", OFlag::O_RDONLY | OFlag::O_DIRECTORY | OFlag::O_CLOEXEC, Mode::empty()) {
            Ok(listing) => listing,
            Err(nix::errno::Errno::EMFILE | nix::errno::Errno::ENFILE) => {
                tracing::warn!("out of file descriptors while unlocking a session folder, stopping");
                return false;
            }
            Err(_) => return true,
        };
        listing.iter().flatten().map(|e| e.file_name().to_owned()).filter(|n| n.as_bytes() != b"." && n.as_bytes() != b"..").collect()
    };
    for name in names {
        let Ok(st) = fstatat(Some(dir.as_raw_fd()), name.as_c_str(), AtFlags::AT_SYMLINK_NOFOLLOW) else { continue };
        let kind = SFlag::from_bits_truncate(st.st_mode) & SFlag::S_IFMT;
        if kind == SFlag::S_IFDIR {
            match open_child_dir(dir, name.as_c_str(), (st.st_uid == owner).then_some(owner)) {
                Err(()) => return false,
                Ok(Some(child)) => {
                    if !unlock_dir(&child, owner, depth + 1) {
                        return false;
                    }
                }
                Ok(None) => {}
            }
        } else {
            #[cfg(target_os = "macos")]
            unlock_file(dir, name.as_c_str(), &st, owner);
        }
    }
    true
}

#[cfg(any(target_os = "macos", all(unix, test)))]
fn same_session_file(named: &nix::sys::stat::FileStat, opened: &nix::sys::stat::FileStat, owner: u32) -> bool {
    use nix::sys::stat::SFlag;
    let regular = |st: &nix::sys::stat::FileStat| SFlag::from_bits_truncate(st.st_mode) & SFlag::S_IFMT == SFlag::S_IFREG;
    regular(named)
        && regular(opened)
        && named.st_uid == owner
        && opened.st_uid == owner
        && named.st_nlink == 1
        && opened.st_nlink == 1
        && named.st_dev == opened.st_dev
        && named.st_ino == opened.st_ino
}

#[cfg(target_os = "macos")]
fn unlock_file(dir: &std::os::fd::OwnedFd, name: &std::ffi::CStr, named: &nix::sys::stat::FileStat, owner: u32) {
    use nix::fcntl::OFlag;
    use nix::sys::stat::{fstat, Mode, SFlag};
    use std::os::fd::AsRawFd;
    if SFlag::from_bits_truncate(named.st_mode) & SFlag::S_IFMT != SFlag::S_IFREG || named.st_uid != owner || named.st_nlink != 1 {
        return;
    }
    let flags = OFlag::O_RDONLY | OFlag::O_NOFOLLOW | OFlag::O_NONBLOCK | OFlag::O_CLOEXEC;
    let Ok(raw) = nix::fcntl::openat(Some(dir.as_raw_fd()), name, flags, Mode::empty()) else { return };
    let file = owned_fd(raw);
    if fstat(file.as_raw_fd()).is_ok_and(|opened| same_session_file(named, &opened, owner)) {
        clear_flags(&file);
    }
}

#[cfg(unix)]
fn open_child_dir(dir: &std::os::fd::OwnedFd, name: &std::ffi::CStr, owner: Option<u32>) -> Result<Option<std::os::fd::OwnedFd>, ()> {
    use nix::fcntl::OFlag;
    use nix::sys::stat::Mode;
    use std::os::fd::AsRawFd;
    let flags = OFlag::O_RDONLY | OFlag::O_DIRECTORY | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC;
    match nix::fcntl::openat(Some(dir.as_raw_fd()), name, flags, Mode::empty()) {
        Ok(raw) => Ok(Some(owned_fd(raw))),
        Err(nix::errno::Errno::EMFILE | nix::errno::Errno::ENFILE) => {
            tracing::warn!("out of file descriptors while unlocking a session folder, stopping");
            Err(())
        }
        Err(nix::errno::Errno::EACCES) => Ok(owner.and_then(|o| reopen_locked_dir(dir, name, o))),
        Err(_) => Ok(None),
    }
}

#[cfg(target_os = "linux")]
fn reopen_locked_dir(dir: &std::os::fd::OwnedFd, name: &std::ffi::CStr, owner: u32) -> Option<std::os::fd::OwnedFd> {
    use nix::fcntl::OFlag;
    use nix::sys::stat::Mode;
    use std::os::fd::AsRawFd;
    let flags = OFlag::O_PATH | OFlag::O_DIRECTORY | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC;
    let handle = owned_fd(nix::fcntl::openat(Some(dir.as_raw_fd()), name, flags, Mode::empty()).ok()?);
    if nix::sys::stat::fstat(handle.as_raw_fd()).ok()?.st_uid != owner {
        return None;
    }
    let by_handle = format!("/proc/self/fd/{}", handle.as_raw_fd());
    nix::sys::stat::fchmodat(None, by_handle.as_str(), Mode::from_bits_truncate(0o700), nix::sys::stat::FchmodatFlags::FollowSymlink).ok()?;
    let reopened = nix::fcntl::open(by_handle.as_str(), OFlag::O_RDONLY | OFlag::O_DIRECTORY | OFlag::O_CLOEXEC, Mode::empty()).ok()?;
    Some(owned_fd(reopened))
}

#[cfg(all(unix, not(target_os = "linux")))]
fn reopen_locked_dir(_dir: &std::os::fd::OwnedFd, name: &std::ffi::CStr, _owner: u32) -> Option<std::os::fd::OwnedFd> {
    tracing::warn!(entry = ?name, "a locked session folder is left for removal to report: it is never changed by name");
    None
}

#[cfg(target_os = "macos")]
fn clear_flags(fd: &std::os::fd::OwnedFd) {
    use std::os::fd::AsRawFd;
    // SAFETY: fchflags only reads the descriptor number, which stays open for the call.
    if unsafe { libc::fchflags(fd.as_raw_fd(), 0) } != 0 {
        tracing::warn!(error = %std::io::Error::last_os_error(), "cannot clear the file flags of a session entry");
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn clear_flags(_fd: &std::os::fd::OwnedFd) {}

pub fn seatbelt_spec(
    plan: &Plan,
    cwd: &Path,
    ro: &[PathBuf],
    binds: &[PathBuf],
    argv: &[String],
    helpers: &crate::sandbox::Helpers,
    env: &BTreeMap<String, String>,
) -> crate::seatbelt::Spec {
    use crate::seatbelt::{canonical, Network, Spec};
    fn push(v: &mut Vec<PathBuf>, p: PathBuf) {
        if p.is_absolute() && p != Path::new("/") && !v.contains(&p) {
            v.push(p);
        }
    }
    let home = env.get("HOME").filter(|h| !h.is_empty()).map(|h| canonical(Path::new(h)));
    let mut deny = Vec::new();
    for shared in ["/Users", "/Volumes"].iter().chain(crate::seatbelt::SHARED_TEMP_DIRS) {
        push(&mut deny, PathBuf::from(shared));
    }
    for d in [home.clone(), helpers.state_dir.as_deref().map(canonical)].into_iter().flatten() {
        push(&mut deny, d);
    }
    let mut read_only = Vec::new();
    for r in ro {
        push(&mut read_only, canonical(r));
    }
    if let Some(prog) = argv.first().map(Path::new) {
        if let Some(parent) = prog.parent() {
            push(&mut read_only, canonical(parent));
        }
        if let Some(parent) = std::fs::canonicalize(prog).ok().and_then(|r| r.parent().map(Path::to_path_buf)) {
            push(&mut read_only, parent);
        }
    }
    if let Some(parent) = helpers.exe.as_deref().and_then(Path::parent) {
        push(&mut read_only, canonical(parent));
    }
    let mut writable = Vec::new();
    let mut files = Vec::new();
    let mut sockets = Vec::new();
    for sock in helpers.permission_socket.iter().chain(helpers.egress_socket.iter()) {
        push(&mut sockets, canonical(sock));
    }
    for w in binds.iter().chain(plan.writable.iter()).chain(std::iter::once(&cwd.to_path_buf())) {
        if helpers.permission_socket.as_ref() == Some(w) || helpers.egress_socket.as_ref() == Some(w) {
            continue;
        }
        push(&mut writable, canonical(w));
        if w.is_file() || (!w.exists() && helpers.file_binds.contains(w)) {
            push(&mut files, canonical(w));
        }
    }
    let mut config = Vec::new();
    let mut config_open = Vec::new();
    if let Some(access) = &helpers.seatbelt_config {
        for p in &access.read_only {
            push(&mut config, p.clone());
            push(&mut config, canonical(p));
        }
        config_open.extend(writable.iter().filter(|w| config.iter().any(|c| w.starts_with(c))).cloned());
    }
    let mut socket_dirs = Vec::new();
    if let Some(tmp) = &helpers.private_tmp {
        push(&mut writable, canonical(tmp));
        push(&mut socket_dirs, canonical(tmp));
    }
    let network = if plan.egress.is_some() {
        Network::Proxy(helpers.egress_port)
    } else if plan.network {
        Network::Direct
    } else {
        Network::None
    };
    let mcp_ports = if matches!(network, Network::Proxy(Some(_))) {
        plan.local_origins().iter().filter(|o| o.is_no_proxy_loopback()).map(|o| o.port).collect()
    } else {
        Vec::new()
    };
    let canonical_writable: Vec<PathBuf> = writable.clone();
    let protected_canonical: Vec<PathBuf> = helpers.protected.iter().map(|p| canonical(p)).collect();
    let mut protected = Vec::new();
    let mut protected_nodes = Vec::new();
    for (between, p) in protection_layers(&protected_canonical, &canonical_writable) {
        push(&mut protected, p);
        for a in between {
            push(&mut protected_nodes, a);
        }
    }
    for spelled in helpers.protected.iter().filter_map(|p| spelling_under_writable(p, &canonical_writable)) {
        if let Some((between, entry)) = protection_layers(std::slice::from_ref(&spelled), &canonical_writable).into_iter().next() {
            push(&mut protected, entry);
            for a in between {
                push(&mut protected_nodes, a);
            }
        }
    }
    for p in protected.clone() {
        for root in canonical_writable.iter().filter(|r| p.starts_with(r) && p != **r) {
            for a in p.ancestors().skip(1).take_while(|a| *a != root.as_path()) {
                push(&mut protected_nodes, a.to_path_buf());
            }
        }
    }
    Spec {
        deny_read: deny,
        read_only,
        writable,
        files,
        sockets,
        socket_dirs,
        protected,
        protected_nodes,
        config,
        config_open,
        network,
        mcp_ports,
        keychain_home: if helpers.keychain { home } else { None },
        tty: helpers.tty.clone(),
    }
}

pub fn bwrap_argv(plan: &Plan, cwd: &Path, ro: &[PathBuf], binds: &[PathBuf], argv: &[String], helpers: &crate::sandbox::Helpers) -> Vec<String> {
    bwrap_argv_pinned(plan, cwd, ro, binds, argv, helpers, None).unwrap_or_default().0
}

fn bwrap_argv_pinned(
    plan: &Plan,
    cwd: &Path,
    ro: &[PathBuf],
    binds: &[PathBuf],
    argv: &[String],
    helpers: &crate::sandbox::Helpers,
    pins: Option<&MountPins>,
) -> RpcResult<(Vec<String>, Vec<i32>)> {
    use crate::sandbox::{SANDBOX_EGRESS_SOCKET, SANDBOX_INGRESS_SOCKET};
    let mut used: Vec<i32> = Vec::new();
    let Some(bwrap) = &plan.bwrap else { return Ok((argv.to_vec(), used)) };
    let exe = helpers.exe.as_ref().map(|e| e.to_string_lossy().into_owned());
    let mut a: Vec<String> = Vec::new();
    if let (Some(exe), Some(profile)) = (&exe, helpers.seccomp.filter(|_| crate::seccomp::supported())) {
        a.extend([exe.clone(), "sandbox-exec".into(), "--seccomp".into(), profile.as_str().into(), "--".into()]);
    }
    a.extend([bwrap.to_string_lossy().into(), "--die-with-parent".into(), "--unshare-all".into()]);
    if plan.network && plan.egress.is_none() {
        a.push("--share-net".into());
    }
    a.extend(["--new-session", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--ro-bind", "/usr", "/usr"].map(String::from));
    for d in ["/bin", "/sbin", "/lib", "/lib64", "/lib32", "/opt"] {
        let p = Path::new(d);
        if let Ok(meta) = std::fs::symlink_metadata(p) {
            if meta.file_type().is_symlink() {
                if let Ok(target) = std::fs::read_link(p) {
                    a.extend(["--symlink".into(), target.to_string_lossy().into_owned(), d.into()]);
                }
            } else {
                a.extend(["--ro-bind".into(), d.into(), d.into()]);
            }
        }
    }
    etc_binds(Path::new("/etc"), &mut a);
    let bridge = match (&exe, &helpers.egress_socket) {
        (Some(exe), Some(sock)) if plan.egress.is_some() => Some((exe.clone(), sock.to_string_lossy().into_owned())),
        _ => None,
    };
    let mounts = pins.map_or_else(|| bwrap_user_mounts(plan, cwd, ro, binds, argv, helpers), |p| p.mounts.clone());
    let inside_config = |(dest, _): &(PathBuf, bool)| helpers.config.as_ref().is_some_and(|c| dest.starts_with(&c.root));
    let (in_config, mut mounts): (Vec<_>, Vec<_>) = mounts.into_iter().partition(inside_config);
    let last = mounts.pop();
    for (dest, writable) in &mounts {
        bind_args(&mut a, *writable, dest, pins, &mut used)?;
    }
    if let Some((_, sock)) = &bridge {
        a.extend(["--bind".into(), sock.clone(), SANDBOX_EGRESS_SOCKET.into()]);
        if let Some(ingress) = &helpers.ingress_socket {
            a.extend(["--bind".into(), ingress.to_string_lossy().into_owned(), SANDBOX_INGRESS_SOCKET.into()]);
        }
    }
    if let Some((dest, writable)) = last {
        mounts.push((dest.clone(), writable));
        bind_args(&mut a, writable, &dest, pins, &mut used)?;
    }
    for m in helpers.config.iter().flat_map(|c| &c.mounts) {
        let flag = if m.writable { "--bind" } else { "--ro-bind" };
        a.extend([flag.into(), m.source.to_string_lossy().into_owned(), m.dest.to_string_lossy().into_owned()]);
    }
    for (dest, writable) in in_config {
        bind_args(&mut a, writable, &dest, pins, &mut used)?;
        mounts.push((dest, writable));
    }
    let writable_roots: Vec<PathBuf> = mounts.into_iter().filter(|(_, w)| *w).map(|(d, _)| d).collect();
    a.extend(protect_program_dirs(&helpers.protected, &writable_roots)?);
    a.extend(["--chdir".into(), cwd.to_string_lossy().into_owned(), "--".into()]);
    if let Some((exe, _)) = bridge {
        a.extend([
            exe,
            "egress-bridge".into(),
            "--socket".into(),
            SANDBOX_EGRESS_SOCKET.into(),
            "--listen".into(),
            format!("127.0.0.1:{}", sandbox_proxy_port(plan)),
        ]);
        if let (Some(_), Some(port)) = (&helpers.ingress_socket, plan.ingress_port) {
            a.extend(["--ingress-socket".into(), SANDBOX_INGRESS_SOCKET.into(), "--ingress-port".into(), port.to_string()]);
        }
        for o in plan.local_origins().iter().filter(|o| o.is_no_proxy_loopback()) {
            for listen in bridge_listen_addrs(o) {
                a.extend(["--forward".into(), format!("{listen}={}", o.authority())]);
            }
        }
        a.push("--".into());
    }
    a.extend(argv.iter().cloned());
    Ok((a, used))
}

fn bridge_listen_addrs(o: &crate::egress::McpOrigin) -> Vec<String> {
    match o.host.as_str() {
        "::1" => vec![format!("[::1]:{}", o.port)],
        "localhost" => vec![format!("127.0.0.1:{}", o.port), format!("[::1]:{}", o.port)],
        _ => vec![format!("127.0.0.1:{}", o.port)],
    }
}

fn etc_binds(etc: &Path, a: &mut Vec<String>) {
    let dest = |p: &Path| Path::new("/etc").join(p.strip_prefix(etc).unwrap_or(p)).to_string_lossy().into_owned();
    for name in ETC_BINDS {
        let p = etc.join(name);
        let Ok(meta) = std::fs::symlink_metadata(&p) else { continue };
        if !meta.file_type().is_symlink() {
            a.extend(["--ro-bind".into(), p.to_string_lossy().into_owned(), dest(&p)]);
            continue;
        }
        let Ok(link) = std::fs::read_link(&p) else { continue };
        a.extend(["--symlink".into(), link.to_string_lossy().into_owned(), dest(&p)]);
        if let Ok(target) = std::fs::canonicalize(&p) {
            if !target.starts_with("/usr") && !target.starts_with("/proc") {
                let t = target.to_string_lossy().into_owned();
                a.extend(["--ro-bind".into(), t.clone(), t]);
            }
        }
    }
}

#[cfg(unix)]
pub fn apply_pre_exec(cmd: &mut tokio::process::Command, plan: &Plan) {
    let uid = plan.uid;
    let gid = plan.gid;
    let limits = plan.limits.clone().unwrap_or_default();
    // SAFETY: only async-signal-safe libc calls between fork and exec.
    unsafe {
        cmd.pre_exec(move || {
            set_limits(&limits)?;
            if let (Some(uid), Some(gid)) = (uid, gid) {
                if libc::setgroups(0, std::ptr::null()) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                if libc::setgid(gid) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                if libc::setuid(uid) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                libc::umask(0o007);
            }
            #[cfg(target_os = "linux")]
            {
                libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
            }
            Ok(())
        });
    }
}

#[cfg(all(target_os = "linux", target_env = "gnu"))]
type RlimitResource = libc::__rlimit_resource_t;
#[cfg(all(unix, not(all(target_os = "linux", target_env = "gnu"))))]
type RlimitResource = libc::c_int;

#[cfg(unix)]
fn set_limits(l: &IsolationLimits) -> std::io::Result<()> {
    fn set(res: RlimitResource, v: u64) -> std::io::Result<()> {
        let lim = libc::rlimit { rlim_cur: v as libc::rlim_t, rlim_max: v as libc::rlim_t };
        // SAFETY: plain syscall with a valid pointer.
        if unsafe { libc::setrlimit(res, &raw const lim) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }
    if let Some(mb) = l.memory_mb {
        set(libc::RLIMIT_AS, mb.saturating_mul(1024 * 1024))?;
    }
    if let Some(n) = l.max_processes {
        set(libc::RLIMIT_NPROC, n)?;
    }
    if let Some(n) = l.open_files {
        set(libc::RLIMIT_NOFILE, n)?;
    }
    Ok(())
}

#[cfg(unix)]
pub fn prepare_dirs_for_uid(dirs: &[&Path], uid: u32, shared_gid: Option<u32>, adopt_uids: &[u32]) -> std::io::Result<()> {
    use nix::fcntl::OFlag;
    use nix::sys::stat::Mode;
    let gid = shared_gid.unwrap_or(uid);
    for d in dirs {
        std::fs::create_dir_all(d)?;
        let fd =
            nix::fcntl::open(*d, OFlag::O_RDONLY | OFlag::O_DIRECTORY | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC, Mode::empty()).map_err(std::io::Error::from)?;
        let dir = nix::dir::Dir::from_fd(fd).map_err(std::io::Error::from)?;
        hand_over(dir, uid, gid, adopt_uids, 0, true)?;
    }
    Ok(())
}

#[cfg(unix)]
const HAND_OVER_MAX_DEPTH: usize = 64;

#[cfg(unix)]
#[allow(clippy::unnecessary_cast)]
fn hand_over(mut dir: nix::dir::Dir, uid: u32, gid: u32, adopt: &[u32], depth: usize, top: bool) -> std::io::Result<()> {
    use nix::fcntl::{AtFlags, OFlag};
    use nix::sys::stat::{fchmod, fstat, fstatat, Mode, SFlag};
    use nix::unistd::{fchown, fchownat, Gid, Uid};
    use std::os::fd::AsRawFd;

    let fd = dir.as_raw_fd();
    let st = fstat(fd).map_err(std::io::Error::from)?;
    let owner_ok = top || st.st_uid == uid || adopt.contains(&st.st_uid);
    if !owner_ok {
        return Ok(());
    }
    let user_bits = (st.st_mode as u32 & 0o700) | 0o700;
    let want_mode = 0o2000 | user_bits | (user_bits >> 3);
    if st.st_uid != uid || st.st_gid != gid {
        fchown(fd, Some(Uid::from_raw(uid)), Some(Gid::from_raw(gid))).map_err(std::io::Error::from)?;
    }
    if (st.st_mode as u32 & 0o7777) != want_mode || st.st_uid != uid {
        fchmod(fd, Mode::from_bits_truncate(want_mode as _)).map_err(std::io::Error::from)?;
    }
    if depth >= HAND_OVER_MAX_DEPTH {
        return Ok(());
    }
    let names: Vec<std::ffi::CString> =
        dir.iter().filter_map(std::result::Result::ok).map(|e| e.file_name().to_owned()).filter(|n| n.as_bytes() != b"." && n.as_bytes() != b"..").collect();
    for name in names {
        let Ok(est) = fstatat(Some(fd), name.as_c_str(), AtFlags::AT_SYMLINK_NOFOLLOW) else { continue };
        if est.st_uid != uid && !adopt.contains(&est.st_uid) {
            continue;
        }
        let kind = SFlag::from_bits_truncate(est.st_mode & SFlag::S_IFMT.bits());
        if kind == SFlag::S_IFLNK {
            if est.st_uid != uid || est.st_gid != gid {
                if let Err(e) = fchownat(Some(fd), name.as_c_str(), Some(Uid::from_raw(uid)), Some(Gid::from_raw(gid)), AtFlags::AT_SYMLINK_NOFOLLOW) {
                    tracing::warn!(name = ?name, error = %e, "isolation: cannot hand over a symlink");
                }
            }
        } else if kind == SFlag::S_IFDIR {
            let flags = OFlag::O_RDONLY | OFlag::O_DIRECTORY | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC;
            let Ok(sub) = nix::dir::Dir::openat(Some(fd), name.as_c_str(), flags, Mode::empty()) else { continue };
            hand_over(sub, uid, gid, adopt, depth + 1, false)?;
        } else if kind == SFlag::S_IFREG {
            let flags = OFlag::O_RDONLY | OFlag::O_NOFOLLOW | OFlag::O_NONBLOCK | OFlag::O_CLOEXEC;
            let Ok(raw) = nix::fcntl::openat(Some(fd), name.as_c_str(), flags, Mode::empty()) else { continue };
            // SAFETY: `raw` is a fresh descriptor we own (closed when `file` drops).
            let file = unsafe { <std::os::fd::OwnedFd as std::os::fd::FromRawFd>::from_raw_fd(raw) };
            let Ok(fst) = fstat(file.as_raw_fd()) else { continue };
            if SFlag::from_bits_truncate(fst.st_mode & SFlag::S_IFMT.bits()) != SFlag::S_IFREG || (fst.st_uid != uid && !adopt.contains(&fst.st_uid)) {
                continue;
            }
            let user_bits = fst.st_mode as u32 & 0o700;
            let want = user_bits | (user_bits >> 3);
            if fst.st_uid != uid || fst.st_gid != gid {
                if let Err(e) = fchown(file.as_raw_fd(), Some(Uid::from_raw(uid)), Some(Gid::from_raw(gid))) {
                    tracing::warn!(name = ?name, error = %e, "isolation: cannot change the owner of a file");
                }
            }
            if (fst.st_mode as u32 & 0o7777) != want {
                if let Err(e) = fchmod(file.as_raw_fd(), Mode::from_bits_truncate(want as _)) {
                    tracing::warn!(name = ?name, error = %e, "isolation: cannot change the mode of a file");
                }
            }
        }
    }
    Ok(())
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct UidFile {
    keys: BTreeMap<String, u32>,
}

pub struct UidAllocator {
    path: PathBuf,
    range: [u32; 2],
    state: Mutex<UidFile>,
}

impl UidAllocator {
    pub fn open(path: PathBuf, range: [u32; 2]) -> Self {
        let state = store::read_json::<UidFile>(&path).ok().flatten().unwrap_or_default();
        Self { path, range, state: Mutex::new(state) }
    }

    pub fn uid_for(&self, key: &str) -> RpcResult<u32> {
        let mut s = self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(uid) = s.keys.get(key) {
            return Ok(*uid);
        }
        let used: std::collections::HashSet<u32> = s.keys.values().copied().collect();
        let uid = (self.range[0]..=self.range[1])
            .find(|u| !used.contains(u))
            .ok_or_else(|| RpcError::limit(ErrorReason::UidRangeExhausted, "The user id pool is exhausted"))?;
        s.keys.insert(key.to_string(), uid);
        store::write_json_atomic(&self.path, &*s, 0o600).map_err(|e| RpcError::internal(e.to_string()))?;
        drop(s);
        Ok(uid)
    }
}

#[cfg(unix)]
fn owned_fd(raw: std::os::fd::RawFd) -> std::os::fd::OwnedFd {
    // SAFETY: `raw` was just returned by open/openat and is owned by nothing else.
    unsafe { <std::os::fd::OwnedFd as std::os::fd::FromRawFd>::from_raw_fd(raw) }
}

#[cfg(unix)]
fn check_owned_dir(fd: &std::os::fd::OwnedFd, name: &str) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    let st = nix::sys::stat::fstat(fd.as_raw_fd()).map_err(std::io::Error::from)?;
    let is_dir = nix::sys::stat::SFlag::from_bits_truncate(st.st_mode & nix::sys::stat::SFlag::S_IFMT.bits()) == nix::sys::stat::SFlag::S_IFDIR;
    if !is_dir || st.st_uid != nix::unistd::geteuid().as_raw() {
        return Err(std::io::Error::other(format!("{name} is not a daemon directory")));
    }
    Ok(())
}

#[cfg(unix)]
pub fn open_private_chain(root: &Path, chain: &[(&str, u32)], group: Option<u32>) -> std::io::Result<std::os::fd::OwnedFd> {
    use nix::fcntl::OFlag;
    use nix::sys::stat::Mode;
    use std::os::fd::AsRawFd;
    let dir_flags = OFlag::O_RDONLY | OFlag::O_DIRECTORY | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC;
    let root_flags = OFlag::O_RDONLY | OFlag::O_DIRECTORY | OFlag::O_CLOEXEC;
    let mut fd = owned_fd(nix::fcntl::open(root, root_flags, Mode::empty()).map_err(std::io::Error::from)?);
    check_owned_dir(&fd, &root.display().to_string())?;
    for (name, mode) in chain {
        match nix::sys::stat::mkdirat(Some(fd.as_raw_fd()), *name, Mode::from_bits_truncate(*mode as _)) {
            Ok(()) | Err(nix::errno::Errno::EEXIST) => {}
            Err(e) => return Err(e.into()),
        }
        let next = owned_fd(nix::fcntl::openat(Some(fd.as_raw_fd()), *name, dir_flags, Mode::empty()).map_err(std::io::Error::from)?);
        check_owned_dir(&next, name)?;
        if let Some(gid) = group.filter(|_| *mode != 0o711) {
            nix::unistd::fchown(next.as_raw_fd(), None, Some(nix::unistd::Gid::from_raw(gid))).map_err(std::io::Error::from)?;
        }
        nix::sys::stat::fchmod(next.as_raw_fd(), Mode::from_bits_truncate(*mode as _)).map_err(std::io::Error::from)?;
        fd = next;
    }
    Ok(fd)
}

#[cfg(unix)]
pub fn create_file_at(dir: &std::os::fd::OwnedFd, name: &str, bytes: &[u8], mode: u32, group: Option<u32>) -> std::io::Result<()> {
    use nix::fcntl::OFlag;
    use nix::sys::stat::Mode;
    use std::io::Write;
    use std::os::fd::AsRawFd;
    let flags = OFlag::O_WRONLY | OFlag::O_CREAT | OFlag::O_EXCL | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC;
    let fd = owned_fd(nix::fcntl::openat(Some(dir.as_raw_fd()), name, flags, Mode::from_bits_truncate(mode as _)).map_err(std::io::Error::from)?);
    if let Some(gid) = group {
        nix::unistd::fchown(fd.as_raw_fd(), None, Some(nix::unistd::Gid::from_raw(gid))).map_err(std::io::Error::from)?;
    }
    nix::sys::stat::fchmod(fd.as_raw_fd(), Mode::from_bits_truncate(mode as _)).map_err(std::io::Error::from)?;
    std::fs::File::from(fd).write_all(bytes)
}

pub fn point_temp_env_at(dir: &Path, env: &mut BTreeMap<String, String>) {
    let value = dir.to_string_lossy();
    for key in ["TMPDIR", "TMP", "TEMP", "CLAUDE_CODE_TMPDIR"] {
        env.insert(key.into(), value.to_string());
    }
    env.insert("TMPPREFIX".into(), format!("{value}/zsh"));
    env.insert("CLANG_MODULE_CACHE_PATH".into(), format!("{value}/clang-module-cache"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn host_binaries_are_trusted_only_outside_session_writable_folders_and_when_closed() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let root = root.path().canonicalize().unwrap();
        let mode = |p: &Path, m: u32| std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
        let write = |p: &Path, m: u32| {
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "#!/bin/sh\n").unwrap();
            mode(p, m);
        };
        let home = root.join("home");
        let untrusted = untrusted_bin_roots(Some(&home), &[], Some(&root.join("state")), &[]);
        let brew = root.join("opt/homebrew/bin");
        let good = brew.join("claude");
        write(&good, 0o755);
        mode(&brew, 0o775);
        assert_eq!(trusted_host_binary(&good, &untrusted), Ok(good.clone()), "a group-writable Homebrew-like folder is fine");
        let planted = home.join(".claude/local/claude");
        write(&planted, 0o755);
        assert!(trusted_host_binary(&planted, &untrusted).unwrap_err().contains("claudePath"));
        let link = brew.join("claude-link");
        std::os::unix::fs::symlink(&planted, &link).unwrap();
        assert!(trusted_host_binary(&link, &untrusted).is_err(), "a link into ~/.claude");
        let real = root.join("share/claude/versions/2.1.0");
        write(&real, 0o755);
        let hop = home.join(".claude/hop");
        std::os::unix::fs::symlink(&real, &hop).unwrap();
        let via_hop = brew.join("claude-hop");
        std::os::unix::fs::symlink(&hop, &via_hop).unwrap();
        assert!(trusted_host_binary(&via_hop, &untrusted).is_err(), "an intermediate hop in a session-writable folder");
        let installed = brew.join("claude-installed");
        std::os::unix::fs::symlink("../../../share/claude/versions/2.1.0", &installed).unwrap();
        assert_eq!(trusted_host_binary(&installed, &untrusted), Ok(installed.clone()), "the link itself is what runs");
        let sticky = root.join("store");
        write(&sticky.join("tool"), 0o755);
        mode(&sticky, 0o1777);
        assert!(trusted_host_binary(&sticky.join("tool"), &untrusted).is_ok(), "a sticky folder with an owned entry");
        let open = root.join("open");
        write(&open.join("tool"), 0o755);
        mode(&open, 0o777);
        assert!(trusted_host_binary(&open.join("tool"), &untrusted).unwrap_err().contains("world writable"));
        let world = brew.join("world");
        write(&world, 0o777);
        assert!(trusted_host_binary(&world, &untrusted).unwrap_err().contains("world writable"));
        let path_var = format!("relative/bin:{}:{}", home.join(".claude/local").display(), brew.display());
        assert_eq!(resolve_host_program("claude", Some(&path_var), &untrusted), Ok(good), "a planted copy earlier on PATH is skipped");
        assert!(matches!(resolve_host_program("claude", Some(&home.join(".claude/local").to_string_lossy()), &untrusted), Err(HostProgram::Refused(_))));
        assert_eq!(resolve_host_program("nothing-here", Some(&path_var), &untrusted), Err(HostProgram::NotFound));
        assert_eq!(
            resolve_host_program(&planted.to_string_lossy(), None, &untrusted),
            Ok(planted.clone()),
            "an explicitly configured path is the operator's choice"
        );
        assert!(untrusted.untrusted.iter().any(|r| r == Path::new("/tmp")), "temp folders count as session-writable");
    }

    #[cfg(unix)]
    fn fake_home() -> (tempfile::TempDir, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let home = dir.path().canonicalize().unwrap().join("home");
        let real = home.join(".local/share/claude/versions/2.1.0");
        std::fs::create_dir_all(real.parent().unwrap()).unwrap();
        std::fs::create_dir_all(home.join(".local/bin")).unwrap();
        std::fs::create_dir_all(home.join("proj")).unwrap();
        std::fs::write(&real, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::os::unix::fs::symlink("../share/claude/versions/2.1.0", home.join(".local/bin/claude")).unwrap();
        (dir, home)
    }

    #[cfg(unix)]
    #[test]
    fn program_folders_stay_trusted_when_home_is_a_workspace_root() {
        let (_dir, home) = fake_home();
        let roots = untrusted_bin_roots(Some(&home), std::slice::from_ref(&home), None, &[]);
        let claude = home.join(".local/bin/claude");
        assert_eq!(trusted_host_binary(&claude, &roots), Ok(claude.clone()), "D125: ~/.local/bin is read-only in every sandbox");
        std::fs::copy(home.join(".local/share/claude/versions/2.1.0"), home.join("proj/claude")).unwrap();
        assert!(trusted_host_binary(&home.join("proj/claude"), &roots).is_err(), "the rest of HOME is still session-writable");
        std::os::unix::fs::symlink(home.join("proj/claude"), home.join(".local/bin/via-proj")).unwrap();
        assert!(trusted_host_binary(&home.join(".local/bin/via-proj"), &roots).is_err(), "a link out of the program folder is followed and refused");
        for refused in [home.join(".local/bin"), home.join(".local/bin/sub"), home.join(".local/share/x"), home.join("bin")] {
            assert!(refuse_protected_path(&refused, Some(&home), "working directory").is_err(), "{}", refused.display());
        }
        assert!(refuse_protected_path(&home.join("proj"), Some(&home), "working directory").is_ok());
        assert!(refuse_protected_path(&home, Some(&home), "working directory").is_ok(), "HOME itself is allowed, its program folders are kept read-only");
    }

    #[test]
    fn host_home_is_none_for_root_or_empty() {
        assert_eq!(host_home_from(Some("/")), None);
        assert_eq!(host_home_from(Some("")), None);
        assert_eq!(host_home_from(None), None);
        assert_eq!(host_home_from(Some("/home/u")), Some(PathBuf::from("/home/u")));
    }

    #[cfg(unix)]
    #[test]
    fn version_manager_shims_are_not_trusted() {
        let (_dir, home) = fake_home();
        let roots = untrusted_bin_roots(Some(&home), std::slice::from_ref(&home), None, &[]);
        let shims = home.join(".local/share/mise/shims");
        std::fs::create_dir_all(&shims).unwrap();
        std::os::unix::fs::symlink(home.join(".local/share/claude/versions/2.1.0"), shims.join("claude")).unwrap();
        assert!(trusted_host_binary(&shims.join("claude"), &roots).unwrap_err().contains("version-manager shim"));
        std::fs::copy(home.join(".local/share/claude/versions/2.1.0"), home.join(".local/bin/mise")).unwrap();
        std::os::unix::fs::symlink("mise", home.join(".local/bin/node")).unwrap();
        assert!(trusted_host_binary(&home.join(".local/bin/node"), &roots).is_err(), "a link to the mise launcher");
        assert!(is_shim_launcher(Path::new("/opt/asdf")) && is_shim_launcher(Path::new("/x/shims/node")) && !is_shim_launcher(Path::new("/usr/bin/node")));
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_program_folder_is_refused_under_bwrap_and_denied_under_seatbelt() {
        let (_dir, home) = fake_home();
        let dotfiles = home.join("dotfiles/bin");
        std::fs::create_dir_all(&dotfiles).unwrap();
        std::fs::remove_dir(home.join("bin")).ok();
        std::os::unix::fs::symlink(&dotfiles, home.join("bin")).unwrap();
        let protected = protected_program_dirs(&home);
        let plan = Plan { bwrap: Some("/usr/bin/bwrap".into()), ..Default::default() };
        let helpers = crate::sandbox::Helpers { protected, ..Default::default() };
        let argv: Vec<String> = vec!["/usr/bin/env".into()];
        let e = sandbox_argv(&plan, &home, &[], &[], &argv, &helpers, &BTreeMap::new()).unwrap_err();
        assert!(e.message.contains("not a real folder") && e.message.contains("D125"), "{}", e.message);
        assert!(sandbox_argv(&plan, &home.join("proj"), &[], &[], &argv, &helpers, &BTreeMap::new()).is_ok(), "a project cwd does not contain the link");
        let mac = Plan { seatbelt: Some("/usr/bin/sandbox-exec".into()), ..Default::default() };
        let spec = seatbelt_spec(&mac, &home, &[], &[], &[], &helpers, &BTreeMap::new());
        assert!(spec.protected.contains(&home.join("bin")), "the link entry itself is denied: {spec:?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_missing_program_folder_under_a_linked_home_is_created_and_kept() {
        let (dir, real_home) = fake_home();
        let home = dir.path().canonicalize().unwrap().join("linked-home");
        std::os::unix::fs::symlink(&real_home, &home).unwrap();
        let protected = protected_program_dirs(&home);
        assert!(protected.contains(&real_home.join("bin")), "the resolved spelling of a missing folder: {protected:?}");
        let helpers = crate::sandbox::Helpers { protected, ..Default::default() };
        let argv: Vec<String> = vec!["/usr/bin/env".into()];
        let bwrap = Plan { bwrap: Some("/usr/bin/bwrap".into()), ..Default::default() };
        let a = sandbox_argv(&bwrap, &real_home, &[], &[], &argv, &helpers, &BTreeMap::new()).unwrap();
        let bin = real_home.join("bin").to_string_lossy().into_owned();
        assert!(a.windows(3).any(|w| w == ["--ro-bind", bin.as_str(), bin.as_str()]), "{a:?}");
        assert!(real_home.join("bin").is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn seatbelt_denies_every_folder_in_between_and_creates_missing_program_folders() {
        let (_dir, home) = fake_home();
        let helpers = crate::sandbox::Helpers { protected: protected_program_dirs(&home), ..Default::default() };
        let mac = Plan { seatbelt: Some("/usr/bin/sandbox-exec".into()), writable: vec![home.join(".local")], ..Default::default() };
        let spec = seatbelt_spec(&mac, &home, &[], &[], &[], &helpers, &BTreeMap::new());
        assert!(spec.protected_nodes.contains(&home.join(".local")), "still writable through HOME, so denied: {spec:?}");
        assert!(!home.join("bin").exists());
        let argv: Vec<String> = vec!["/usr/bin/env".into()];
        sandbox_argv(&mac, &home, &[], &[], &argv, &helpers, &BTreeMap::new()).unwrap();
        assert!(home.join("bin").is_dir(), "created before the session so its on-disk spelling matches the deny rule");
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_or_replaced_folder_above_a_program_folder_is_never_dropped() {
        let (_dir, home) = fake_home();
        let elsewhere = home.parent().unwrap().join("elsewhere-local");
        std::fs::rename(home.join(".local"), &elsewhere).unwrap();
        std::os::unix::fs::symlink(&elsewhere, home.join(".local")).unwrap();
        let helpers = crate::sandbox::Helpers { protected: protected_program_dirs(&home), ..Default::default() };
        let argv: Vec<String> = vec!["/usr/bin/env".into()];
        let bwrap = Plan { bwrap: Some("/usr/bin/bwrap".into()), ..Default::default() };
        let e = sandbox_argv(&bwrap, &home, &[], &[], &argv, &helpers, &BTreeMap::new()).unwrap_err();
        assert!(e.message.contains(&home.join(".local").display().to_string()) && e.message.contains("D125"), "{}", e.message);
        let mac = Plan { seatbelt: Some("/usr/bin/sandbox-exec".into()), ..Default::default() };
        let spec = seatbelt_spec(&mac, &home, &[], &[], &[], &helpers, &BTreeMap::new());
        assert!(spec.protected_nodes.contains(&home.join(".local")), "the link ~/.local itself cannot be removed or replaced: {spec:?}");
        assert!(spec.protected.contains(&home.join(".local/bin")), "nor can ~/.local/bin be created again: {spec:?}");
        let (profile, params) = crate::seatbelt::profile(&spec);
        let deny = profile.lines().find(|l| l.starts_with("(deny file-write*")).unwrap();
        let key = params.iter().find(|(_, v)| Path::new(v) == home.join(".local")).map(|(k, _)| k.clone()).unwrap();
        assert!(deny.contains(&format!("(literal (param \"{key}\"))")), "{deny}");
        std::fs::remove_file(home.join(".local")).unwrap();
        std::fs::write(home.join(".local"), "a file").unwrap();
        let e = sandbox_argv(&bwrap, &home, &[], &[], &argv, &helpers, &BTreeMap::new()).unwrap_err();
        assert!(e.message.contains("not a real folder"), "{}", e.message);
        std::fs::remove_file(home.join(".local")).unwrap();
        assert!(sandbox_argv(&bwrap, &home, &[], &[], &argv, &helpers, &BTreeMap::new()).is_ok(), "a missing ~/.local is created");
        assert!(home.join(".local/bin").is_dir() && home.join(".local/share").is_dir());
    }

    #[test]
    fn codex_in_its_own_sandbox_never_runs_in_a_folder_holding_program_folders() {
        let home = PathBuf::from("/home/u");
        let plan = Plan { codex_own_sandbox: true, ..Default::default() };
        let e = refuse_unprotected_codex(&plan, &home, Some(&home)).unwrap_err();
        assert!(e.message.contains("D125"), "{}", e.message);
        assert!(refuse_unprotected_codex(&plan, &home.join("proj"), Some(&home)).is_ok());
        let writable = Plan { codex_own_sandbox: true, writable: vec![home.join(".local")], ..Default::default() };
        assert!(refuse_unprotected_codex(&writable, &home.join("proj"), Some(&home)).is_err());
        assert!(refuse_unprotected_codex(&Plan::default(), &home, Some(&home)).is_ok(), "our own sandboxes keep the folders read-only");
    }

    #[test]
    fn bwrap_keeps_program_folders_read_only_inside_a_writable_home() {
        let home = PathBuf::from("/home/u");
        let layers = protection_layers(&protected_program_dirs(&home), std::slice::from_ref(&home));
        assert_eq!(layers[0], (vec![home.join(".local")], home.join(".local/bin")));
        assert_eq!(layers[2], (vec![], home.join("bin")));
        assert!(
            protection_layers(&protected_program_dirs(&home), &[home.join("proj")]).is_empty(),
            "nothing to do when the program folders are outside every writable bind"
        );
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_session_in_home_cannot_change_the_program_folders() {
        let caps = Caps::probe();
        let Some(bwrap) = caps.bwrap.clone() else { return };
        let (_dir, home) = fake_home();
        assert!(!home.join("bin").exists());
        let plan = Plan { bwrap: Some(bwrap), ..Default::default() };
        let helpers = crate::sandbox::Helpers { protected: protected_program_dirs(&home), ..Default::default() };
        let script = "touch proj/ok && (touch .local/bin/planted 2>/dev/null && echo planted-bin); (mv .local .moved 2>/dev/null && echo moved-local); (rm .local/bin/claude 2>/dev/null && echo removed); (touch bin/planted 2>/dev/null && echo planted-home-bin); echo done";
        let argv: Vec<String> = vec!["/bin/sh".into(), "-c".into(), script.into()];
        let a = bwrap_argv(&plan, &home, &[], &[], &argv, &helpers);
        let out = tokio::process::Command::new(&a[0]).args(&a[1..]).output().await.unwrap();
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        assert_eq!(text.trim(), "done", "{text} {}", String::from_utf8_lossy(&out.stderr));
        assert!(home.join("proj/ok").exists(), "the rest of HOME stays writable");
        assert!(!home.join(".local/bin/planted").exists() && home.join(".local/bin/claude").exists() && home.join(".local").is_dir());
        assert!(home.join("bin").is_dir() && !home.join("bin/planted").exists(), "a missing ~/bin is created and kept read-only");
    }

    #[cfg(unix)]
    #[test]
    fn a_relative_path_entry_is_never_searched() {
        let dir = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let name = dir.path().file_name().unwrap().to_string_lossy().into_owned();
        let tool = dir.path().join("relative-tool");
        std::fs::write(&tool, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&tool, <std::fs::Permissions as std::os::unix::fs::PermissionsExt>::from_mode(0o755)).unwrap();
        assert_eq!(resolve_host_program("relative-tool", Some(&name), &BinRoots::default()), Err(HostProgram::NotFound));
    }

    #[cfg(unix)]
    #[test]
    fn a_private_chain_refuses_a_swapped_in_link_and_writes_only_new_files() {
        let state = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let chain = [("srun", 0o711), ("s1", 0o750), ("attachments", 0o750)];
        let dir = open_private_chain(state.path(), &chain, None).unwrap();
        std::os::unix::fs::symlink(outside.path(), state.path().join("srun/s1/attachments/7")).unwrap();
        let swapped = [("srun", 0o711), ("s1", 0o750), ("attachments", 0o750), ("7", 0o750)];
        assert!(open_private_chain(state.path(), &swapped, None).is_err(), "a link in the chain is refused");
        std::os::unix::fs::symlink(outside.path().join("victim"), state.path().join("srun/s1/attachments/taken")).unwrap();
        let e = create_file_at(&dir, "taken", b"x", 0o640, None).unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::AlreadyExists);
        create_file_at(&dir, "fresh", b"payload", 0o640, None).unwrap();
        assert_eq!(std::fs::read(state.path().join("srun/s1/attachments/fresh")).unwrap(), b"payload");
        assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0, "nothing was created outside");
    }

    #[cfg(unix)]
    #[test]
    fn a_state_dir_reached_through_a_link_still_works() {
        let real = tempfile::tempdir().unwrap();
        let holder = tempfile::tempdir().unwrap();
        let linked = holder.path().join("state");
        std::os::unix::fs::symlink(real.path(), &linked).unwrap();
        let dir = open_private_chain(&linked, &[("srun", 0o711), ("s1", 0o750)], None).unwrap();
        create_file_at(&dir, "a.txt", b"ok", 0o640, None).unwrap();
        assert_eq!(std::fs::read(real.path().join("srun/s1/a.txt")).unwrap(), b"ok");
    }

    #[test]
    fn env_is_allowlisted() {
        let mut cfg = Config::default();
        cfg.env.allow.push("GH_HOST".into());
        cfg.env.set.insert("GIT_TERMINAL_PROMPT".into(), "0".into());
        cfg.env.set.insert("LD_PRELOAD".into(), "/evil.so".into());
        let daemon: HashMap<String, String> = [
            ("PATH", "/usr/bin"),
            ("HOME", "/home/u"),
            ("LC_ALL", "pl_PL.UTF-8"),
            ("DATABASE_URL", "postgres://secret"),
            ("SESSION_SECRET", "x"),
            ("GH_HOST", "github.com"),
            ("RANDOM_SECRET", "y"),
            ("HIVE5_CORE_SOCKET", "/s"),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
        let mut req = BTreeMap::new();
        req.insert("GH_TOKEN".to_string(), "ghp_x".to_string());
        let env = build_env(&cfg, &daemon, Some(&req), &[("HIVE5_CORE_SESSION_ID", "s_1".into())]).unwrap();
        let keys: Vec<&str> = env.keys().map(String::as_str).collect();
        assert_eq!(keys, vec!["GH_HOST", "GH_TOKEN", "GIT_TERMINAL_PROMPT", "HIVE5_CORE_SESSION_ID", "HOME", "LC_ALL", "PATH"]);

        for bad in ["DATABASE_URL", "HIVE5_CORE_X", "DYLD_INSERT_LIBRARIES", "1BAD", "A-B", "NODE_OPTIONS", "PATH"] {
            let mut r = BTreeMap::new();
            r.insert(bad.to_string(), "v".to_string());
            let e = build_env(&cfg, &daemon, Some(&r), &[]).unwrap_err();
            assert_eq!(e.reason, ErrorReason::InvalidEnv, "{bad}");
        }
        let mut r = BTreeMap::new();
        r.insert("BIG".to_string(), "x".repeat(40 * 1024));
        assert!(validate_request_env(&r).is_err());
    }

    #[test]
    fn cwd_confinement_resolves_symlinks() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let inner = root.path().join("ws/a");
        std::fs::create_dir_all(&inner).unwrap();
        let roots = vec![root.path().join("ws")];
        assert!(confine(&roots, inner.to_str().unwrap()).is_ok());
        assert_eq!(confine(&roots, "relative/x").unwrap_err().reason, ErrorReason::InvalidCwd);
        assert_eq!(confine(&roots, outside.path().to_str().unwrap()).unwrap_err().reason, ErrorReason::CwdForbidden);
        #[cfg(unix)]
        {
            let link = root.path().join("ws/escape");
            std::os::unix::fs::symlink(outside.path(), &link).unwrap();
            assert_eq!(confine(&roots, link.to_str().unwrap()).unwrap_err().reason, ErrorReason::CwdForbidden);
            let dotdot = format!("{}/../../", inner.display());
            assert_eq!(confine(&roots, &dotdot).unwrap_err().reason, ErrorReason::CwdForbidden);
        }
    }

    #[test]
    fn plans() {
        let caps = Caps { root: false, bwrap: None, ..Default::default() };
        let cfg = Config::default();
        let o = IsolationOptions { run_as_key: Some("user:1".into()), sandbox: Some(SandboxMode::Auto), ..Default::default() };
        let p = plan(&caps, &cfg, Some(&o), &[], true, |_| Ok(20000)).unwrap();
        assert_eq!(p.uid, None);
        assert_eq!(p.bwrap, None);
        assert!(!p.sandbox_unavailable);
        let o2 = IsolationOptions { required: Some(true), ..o.clone() };
        assert_eq!(plan(&caps, &cfg, Some(&o2), &[], true, |_| Ok(1)).unwrap_err().reason, ErrorReason::IsolationUnavailable);
        let o3 = IsolationOptions { sandbox: Some(SandboxMode::Bwrap), ..Default::default() };
        assert!(plan(&caps, &cfg, Some(&o3), &[], true, |_| Ok(1)).unwrap().sandbox_unavailable);

        let mut cfg = Config::default();
        cfg.isolation.run_as.enabled = true;
        let caps = Caps { root: true, bwrap: Some("/usr/bin/bwrap".into()), ..Default::default() };
        caps.bwrap_as.lock().unwrap().insert(20001, true);
        let p = plan(&caps, &cfg, Some(&o), &[], true, |_| Ok(20001)).unwrap();
        assert_eq!(p.uid, cfg!(unix).then_some(20001));
        assert_eq!(p.sandbox_name(), "bwrap");
        let argv = bwrap_argv(&p, Path::new("/tmp"), &[], &[], &["/usr/bin/env".into()], &Default::default());
        assert_eq!(argv[0], "/usr/bin/bwrap");
        assert!(argv.contains(&"--share-net".to_string()));
        assert_eq!(argv.last().unwrap(), "/usr/bin/env");
    }

    #[test]
    fn readable_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let data = std::fs::canonicalize(tmp.path()).unwrap();
        let caps = Caps { bwrap: Some("/usr/bin/bwrap".into()), ..Default::default() };
        let cfg = Config::default();
        let o = |paths: Vec<&str>| IsolationOptions {
            sandbox: Some(SandboxMode::Bwrap),
            readable_paths: Some(paths.into_iter().map(String::from).collect()),
            ..Default::default()
        };
        let d = data.to_string_lossy().into_owned();
        let p = plan(&caps, &cfg, Some(&o(vec![&d])), &[], true, |_| Ok(1)).unwrap();
        assert_eq!(p.readable, vec![data.clone()]);
        let argv = sandbox_argv(&p, Path::new("/tmp"), &[], &[], &["/usr/bin/env".into()], &Default::default(), &BTreeMap::new()).unwrap();
        assert!(argv.windows(3).any(|w| w == ["--ro-bind", d.as_str(), d.as_str()]), "{argv:?}");
        for bad in ["relative", "/", "/nonexistent/hive5"] {
            assert!(plan(&caps, &cfg, Some(&o(vec![bad])), &[], true, |_| Ok(1)).is_err(), "{bad}");
        }
        assert!(exposes_state(&data, &data.join("state")));
        assert!(exposes_state(&data, &data));
        assert!(!exposes_state(&data.join("other"), &data.join("state")));
    }

    #[cfg(unix)]
    #[test]
    fn a_state_dir_behind_a_symlinked_component_still_counts_as_held() {
        let home = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(elsewhere.path().join("state/hive5")).unwrap();
        std::os::unix::fs::symlink(elsewhere.path(), home.path().join(".local")).unwrap();
        let configured = home.path().join(".local/state/hive5");
        assert!(exposes_state(home.path(), &configured), "the home folder holds the configured state path");
        assert!(exposes_state(&home.path().join(".local"), &configured));
        assert!(exposes_state(elsewhere.path(), &configured), "the resolved location holds it too");
        assert!(!exposes_state(&home.path().join("project"), &configured));
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_pinned_folder_stays_the_original_after_a_swap_and_links_are_refused() {
        use std::os::unix::fs::MetadataExt;
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let dir = root.join("proj");
        let other = root.join("other");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(dir.join("orig"), "x").unwrap();
        let ino = std::fs::metadata(&dir).unwrap().ino();
        let pinned = Pinned::open(&[(dir.clone(), dir.clone())]).unwrap();
        std::fs::rename(&dir, root.join("proj.old")).unwrap();
        std::os::unix::fs::symlink(&other, &dir).unwrap();
        let (_, fd) = pinned.sources()[0].clone();
        assert_eq!(std::fs::metadata(format!("/proc/self/fd/{fd}")).unwrap().ino(), ino, "the pinned handle is the original folder");
        assert!(Pinned::open(&[(dir.clone(), dir.clone())]).is_err(), "a link at open time is refused");
        assert!(pin_path(&root.join("proj/../other")).is_err(), "only canonical paths are pinned");
        let caps = Caps::probe();
        let Some(bwrap) = caps.bwrap.filter(|_| caps.bwrap_bind_fd) else { return };
        let mut cmd = tokio::process::Command::new(bwrap);
        cmd.args([
            "--die-with-parent",
            "--unshare-all",
            "--ro-bind",
            "/",
            "/",
            "--dev",
            "/dev",
            "--proc",
            "/proc",
            "--bind-fd",
            &fd.to_string(),
            "/mnt",
            "ls",
            "/mnt",
        ]);
        pinned.keep_in_child(&mut cmd);
        let out = cmd.output().await.unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "orig", "bwrap binds the original folder: {}", String::from_utf8_lossy(&out.stderr));
    }

    fn fds_after_bind_fd(argv: &[String]) -> Vec<i32> {
        argv.windows(2).filter(|w| w[0] == "--bind-fd" || w[0] == "--ro-bind-fd").map(|w| w[1].parse().unwrap()).collect()
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn only_the_descriptors_named_in_the_argv_are_kept_for_the_child() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let cwd = root.join("cwd");
        let w = root.join("w");
        let gone = root.join("gone");
        let later = root.join("later");
        for d in [&cwd, &w, &gone, &later] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::remove_dir(&gone).unwrap();
        let p = Plan {
            bwrap: Some(PathBuf::from("/usr/bin/bwrap")),
            writable: vec![w.clone()],
            readable: vec![PathBuf::from("/usr/share/doc"), w.clone(), gone.clone(), later.clone()],
            ..Default::default()
        };
        let argv: Vec<String> = vec!["/usr/bin/env".into()];
        let helpers = crate::sandbox::Helpers::default();
        let mounts = session_mounts(&p, &cwd, &[], &[], &argv, &helpers);
        let (mut pins, targets) = MountPins::new(mounts, &pin_candidates(&p, &cwd, &[]));
        let dests: Vec<&PathBuf> = targets.iter().map(|(d, _)| d).collect();
        assert!(!dests.contains(&&PathBuf::from("/usr/share/doc")), "a folder under /usr is never pinned: {dests:?}");
        assert!(!dests.contains(&&gone), "a missing folder is never pinned: {dests:?}");
        let mut pinned = Pinned::open(&targets).unwrap();
        pins.fds = pinned.sources();
        std::fs::remove_dir(&later).unwrap();
        std::os::unix::fs::symlink(&root, &gone).unwrap();
        let (a, used) = sandbox_argv_pinned(&p, &cwd, &[], &[], &argv, &helpers, &BTreeMap::new(), Some(&pins)).unwrap();
        pinned.retain_used(&used);
        assert!(!a.iter().any(|x| Path::new(x) == gone), "a folder that appears after the mount list is never bound: {a:?}");
        let mut kept: Vec<i32> = pinned.sources().into_iter().map(|(_, fd)| fd).collect();
        let mut named = fds_after_bind_fd(&a);
        kept.sort_unstable();
        named.sort_unstable();
        assert_eq!(kept, named, "every kept descriptor follows a bind-fd flag and nothing else is kept: {a:?}");
        assert_eq!(kept.len(), 3, "cwd, the writable folder and the pinned readable folder: {a:?}");
        let joined = a.join(" ");
        assert!(joined.contains(&format!("--bind-fd {} {}", pinned.sources().iter().find(|(d, _)| d == &w).unwrap().1, w.display())), "{joined}");
        assert!(!joined.contains(&format!("--ro-bind-fd {}", w.display())), "{joined}");
    }

    #[test]
    fn a_folder_both_readable_and_writable_is_bound_writable_once() {
        let cwd = std::env::temp_dir().canonicalize().unwrap();
        let w = std::env::current_dir().unwrap();
        let p = Plan { bwrap: Some(PathBuf::from("/usr/bin/bwrap")), writable: vec![w.clone()], readable: vec![w.clone(), cwd.clone()], ..Default::default() };
        let argv: Vec<String> = vec!["/usr/bin/env".into()];
        let count = |a: &[String], dest: &Path| a.iter().filter(|x| Path::new(x.as_str()) == dest).count();
        let (a, _) = sandbox_argv_pinned(&p, &cwd, &[], &[], &argv, &Default::default(), &BTreeMap::new(), None).unwrap();
        let joined = a.join(" ");
        assert!(joined.contains(&format!("--bind {0} {0}", w.display())), "{joined}");
        assert!(!joined.contains(&format!("--ro-bind {0} {0}", w.display())), "{joined}");
        assert!(joined.contains(&format!("--bind {0} {0} --chdir", cwd.display())), "{joined}");
        assert_eq!(count(&a, &w), 2, "one bind of the writable folder: {joined}");
        let mounts = session_mounts(&p, &cwd, &[], &[], &argv, &Default::default());
        let (mut pins, _) = MountPins::new(mounts, &pin_candidates(&p, &cwd, &[]));
        pins.fds = vec![(cwd.clone(), 9), (w.clone(), 10)];
        let (a, used) = sandbox_argv_pinned(&p, &cwd, &[], &[], &argv, &Default::default(), &BTreeMap::new(), Some(&pins)).unwrap();
        let joined = a.join(" ");
        assert!(joined.contains(&format!("--bind-fd 10 {}", w.display())), "{joined}");
        assert!(joined.contains(&format!("--bind-fd 9 {} --chdir", cwd.display())), "{joined}");
        assert!(!joined.contains("--ro-bind-fd"), "{joined}");
        assert_eq!(used, vec![10, 9]);
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn the_sandbox_holds_no_pinned_descriptor_it_does_not_bind() {
        let caps = Caps::probe();
        let Some(bwrap) = caps.bwrap.clone().filter(|_| caps.bwrap_bind_fd) else { return };
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let cwd = root.join("cwd");
        let unused = root.join("unused");
        std::fs::create_dir_all(&cwd).unwrap();
        std::fs::create_dir_all(&unused).unwrap();
        let p = Plan { bwrap: Some(bwrap), ..Default::default() };
        let argv: Vec<String> = vec!["/bin/sh".into(), "-c".into(), "ls /proc/$$/fd".into()];
        let mut pinned = Pinned::open(&[(cwd.clone(), cwd.clone()), (unused.clone(), unused.clone())]).unwrap();
        let pins = MountPins { mounts: session_mounts(&p, &cwd, &[], &[], &argv, &Default::default()), required: vec![cwd.clone()], fds: pinned.sources() };
        let (a, used) = sandbox_argv_pinned(&p, &cwd, &[], &[], &argv, &Default::default(), &BTreeMap::new(), Some(&pins)).unwrap();
        pinned.retain_used(&used);
        assert_eq!(pinned.sources().len(), 1, "the unused pin is dropped before the spawn");
        let mut cmd = tokio::process::Command::new(&a[0]);
        cmd.args(&a[1..]).stdin(std::process::Stdio::null());
        pinned.keep_in_child(&mut cmd);
        let out = cmd.output().await.unwrap();
        let listed = String::from_utf8_lossy(&out.stdout).into_owned();
        assert!(out.status.success(), "{listed} {}", String::from_utf8_lossy(&out.stderr));
        let fds: Vec<u32> = listed.split_whitespace().map(|f| f.parse().unwrap()).collect();
        assert_eq!(fds, vec![0, 1, 2], "only the standard descriptors reach the sandbox: {listed}");
    }

    #[cfg(unix)]
    #[test]
    fn a_session_user_must_be_able_to_reach_extra_paths() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let closed = root.join("closed");
        let open = root.join("open");
        for d in [&closed, &open] {
            std::fs::create_dir_all(d.join("proj")).unwrap();
        }
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o711)).unwrap();
        std::fs::set_permissions(&closed, std::fs::Permissions::from_mode(0o700)).unwrap();
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o711)).unwrap();
        std::fs::set_permissions(open.join("proj"), std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::set_permissions(closed.join("proj"), std::fs::Permissions::from_mode(0o777)).unwrap();
        let (me, my_gid) = (nix::unistd::getuid().as_raw(), nix::unistd::getgid().as_raw());
        let (other, other_gid) = (me.wrapping_add(4242), my_gid.wrapping_add(4242));
        assert!(uid_can_reach(&closed.join("proj"), me, my_gid, true), "the owner reaches its own folder");
        assert!(!uid_can_reach(&closed.join("proj"), other, other_gid, false), "a closed parent blocks another user");
        assert!(uid_can_reach(&open.join("proj"), other, other_gid, false), "searchable parents and a readable folder");
        assert!(!uid_can_reach(&open.join("proj"), other, other_gid, true), "read-only for another user");
        assert!(!uid_can_reach(&root.join("missing"), me, my_gid, false));
        let p = Plan { uid: Some(other), gid: Some(other_gid), readable: vec![closed.join("proj")], ..Default::default() };
        let err = recheck_session_paths(std::slice::from_ref(&root), &root.join("state"), &open.join("proj"), &p).unwrap_err();
        assert!(err.message.contains("cannot reach"), "{}", err.message);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_folder_with_an_access_acl_is_not_trusted_for_a_session_user() {
        use std::os::unix::ffi::OsStrExt;
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let dir = root.join("acl");
        std::fs::create_dir_all(dir.join("proj")).unwrap();
        for d in [&root, &dir, &dir.join("proj")] {
            std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let (me, my_gid) = (nix::unistd::getuid().as_raw(), nix::unistd::getgid().as_raw());
        let (other, other_gid) = (me.wrapping_add(4242), my_gid.wrapping_add(4242));
        assert!(uid_can_reach(&dir.join("proj"), other, other_gid, false));
        let entry = |tag: u16, perm: u16, id: u32| [tag.to_le_bytes().as_slice(), perm.to_le_bytes().as_slice(), id.to_le_bytes().as_slice()].concat();
        let acl: Vec<u8> = [
            2u32.to_le_bytes().to_vec(),
            entry(0x01, 7, u32::MAX),
            entry(0x02, 0, other),
            entry(0x04, 5, u32::MAX),
            entry(0x10, 5, u32::MAX),
            entry(0x20, 5, u32::MAX),
        ]
        .concat();
        let c_path = std::ffi::CString::new(dir.as_os_str().as_bytes()).unwrap();
        // SAFETY: the path and name are NUL-terminated and the value buffer outlives the call.
        let set = unsafe { libc::setxattr(c_path.as_ptr(), c"system.posix_acl_access".as_ptr(), acl.as_ptr().cast(), acl.len(), 0) };
        if set != 0 {
            return;
        }
        assert!(has_access_acl(&dir));
        assert!(!has_access_acl(&root));
        assert!(!uid_can_reach(&dir.join("proj"), other, other_gid, false), "a parent with an access ACL is refused");
        assert!(!uid_can_reach(&dir, other, other_gid, false), "a folder with an access ACL is refused");
    }

    #[test]
    fn pinned_folders_are_bound_by_descriptor() {
        let p = Plan { bwrap: Some(PathBuf::from("/usr/bin/bwrap")), writable: vec![PathBuf::from("/data/w")], ..Default::default() };
        let (cwd, w) = (PathBuf::from("/data/cwd"), PathBuf::from("/data/w"));
        let mut pins =
            MountPins { mounts: vec![(w.clone(), true), (cwd.clone(), true)], required: vec![cwd.clone(), w.clone()], fds: vec![(cwd.clone(), 9), (w, 10)] };
        let argv: Vec<String> = vec!["/usr/bin/env".into()];
        let (a, _) = sandbox_argv_pinned(&p, &cwd, &[], &[], &argv, &Default::default(), &BTreeMap::new(), Some(&pins)).unwrap();
        let joined = a.join(" ");
        assert!(joined.contains("--bind-fd 9 /data/cwd --chdir /data/cwd"), "{joined}");
        assert!(joined.contains("--bind-fd 10 /data/w"), "{joined}");
        assert!(!joined.contains("--bind /data/"), "{joined}");
        pins.fds.retain(|(d, _)| d == &cwd);
        let err = sandbox_argv_pinned(&p, &cwd, &[], &[], &argv, &Default::default(), &BTreeMap::new(), Some(&pins)).unwrap_err();
        assert!(err.message.contains("/data/w"), "a pin candidate without a pin fails the spawn: {}", err.message);
    }

    #[cfg(unix)]
    #[test]
    fn config_folders_and_writable_paths_are_checked_before_a_spawn() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let state = root.join("state");
        let config = root.join("claude-config");
        let ws = root.join("ws");
        for d in [&state, &config, &ws] {
            std::fs::create_dir_all(d).unwrap();
        }
        assert_eq!(recheck_binds(&state, std::slice::from_ref(&config), std::slice::from_ref(&config), None, None, false).unwrap().len(), 1);
        std::fs::remove_dir(&config).unwrap();
        std::os::unix::fs::symlink(&state, &config).unwrap();
        assert!(
            recheck_binds(&state, std::slice::from_ref(&config), std::slice::from_ref(&config), None, None, false).is_err(),
            "a swapped config folder is refused"
        );
        assert!(recheck_binds(&state, std::slice::from_ref(&config), &[], None, None, false).is_err(), "a default config link into the state dir is refused");
        let plan = Plan { writable: vec![root.join("ws")], ..Default::default() };
        let shrunk = vec![ws.join("only-this")];
        std::fs::create_dir_all(&shrunk[0]).unwrap();
        assert!(recheck_session_paths(&shrunk, &state, &shrunk[0], &plan).is_err(), "a writable path outside the current roots is refused");
    }

    #[cfg(unix)]
    #[test]
    fn config_folders_inside_the_state_dir_are_bound_only_from_the_own_home() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let state = root.join("state");
        let scratch_cfg = state.join("scratch/a1/cfg");
        let home = state.join("homes/1234");
        let home_cfg = home.join(".claude");
        let elsewhere = root.join("elsewhere");
        for d in [&scratch_cfg, &home_cfg, &elsewhere] {
            std::fs::create_dir_all(d).unwrap();
        }
        let e = recheck_binds(&state, std::slice::from_ref(&scratch_cfg), std::slice::from_ref(&scratch_cfg), None, None, false).unwrap_err();
        assert!(e.message.contains("inside the Hive5 Core state directory"), "{}", e.message);
        assert!(
            recheck_binds(&state, std::slice::from_ref(&scratch_cfg), &[], None, Some(&home), false).is_err(),
            "a default bind under scratch is refused too"
        );
        std::fs::remove_dir(&scratch_cfg).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &scratch_cfg).unwrap();
        assert!(
            recheck_binds(&state, std::slice::from_ref(&scratch_cfg), std::slice::from_ref(&scratch_cfg), None, None, false).is_err(),
            "a config folder under scratch swapped for a link is refused"
        );
        assert!(recheck_binds(&state, std::slice::from_ref(&scratch_cfg), &[], None, None, false).is_err());
        assert_eq!(recheck_binds(&state, std::slice::from_ref(&home_cfg), &[], None, Some(&home), false).unwrap(), vec![(home_cfg.clone(), home_cfg.clone())]);
        assert!(recheck_binds(&state, std::slice::from_ref(&home_cfg), &[], None, None, false).is_err(), "only the session's own home is daemon-owned");
        std::fs::remove_dir(&home_cfg).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &home_cfg).unwrap();
        let e = recheck_binds(&state, std::slice::from_ref(&home_cfg), &[], None, Some(&home), false).unwrap_err();
        assert!(e.message.contains("changed since the session started"), "a link in the own home is refused: {}", e.message);
    }

    #[cfg(unix)]
    #[test]
    fn missing_default_config_entries_stay_bindable_without_pinning() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let state = root.join("state");
        let home = root.join("home");
        for d in [&state, &home] {
            std::fs::create_dir_all(d).unwrap();
        }
        let missing = home.join(".claude.json");
        assert_eq!(recheck_binds(&state, std::slice::from_ref(&missing), &[], None, None, true).unwrap(), vec![(missing.clone(), missing.clone())]);
        assert!(recheck_binds(&state, std::slice::from_ref(&missing), &[], None, None, false).unwrap().is_empty(), "pinning mode leaves a missing entry out");
        let dangling = home.join(".codex");
        std::os::unix::fs::symlink(root.join("nowhere"), &dangling).unwrap();
        assert!(recheck_binds(&state, std::slice::from_ref(&dangling), &[], None, None, true).unwrap().is_empty(), "a dangling link is never bound");
        let linked = root.join("linked-home");
        std::os::unix::fs::symlink(&state, &linked).unwrap();
        let e = recheck_binds(&state, &[linked.join(".claude")], &[], None, None, true).unwrap_err();
        assert!(e.message.contains("state directory"), "a missing entry that resolves into the state dir is refused: {}", e.message);
        assert!(recheck_binds(&state, &[state.join("scratch/a1/.claude")], &[], None, None, true).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_missing_default_folder_gets_only_its_subpath_under_seatbelt() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path().canonicalize().unwrap();
        let repo = h.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let plan = Plan { seatbelt: Some("/usr/bin/sandbox-exec".into()), ..Default::default() };
        let helpers = crate::sandbox::Helpers { file_binds: vec![h.join(".claude.json")], ..Default::default() };
        let binds = vec![h.join(".codex"), h.join(".claude"), h.join(".claude.json")];
        let spec = seatbelt_spec(&plan, &repo, &[], &binds, &[], &helpers, &BTreeMap::new());
        assert_eq!(spec.files, vec![h.join(".claude.json")], "only the marked config file gets its sibling names");
        let (profile, _) = crate::seatbelt::profile(&spec);
        let w = profile.lines().find(|l| l.starts_with("(allow file-write*")).unwrap();
        let codex = h.join(".codex").to_string_lossy().replace('.', "\\.");
        assert!(!w.contains(&format!("#\"^{codex}")), "no name that merely starts with ~/.codex (such as ~/.codexrc) is writable: {w}");
        for r in w.split("(regex #\"").skip(1) {
            assert!(r.split('"').next().is_some_and(|r| r.ends_with('$')), "{w}");
        }
        std::fs::write(h.join(".codex"), "").unwrap();
        let spec = seatbelt_spec(&plan, &repo, &[], &binds, &[], &crate::sandbox::Helpers::default(), &BTreeMap::new());
        assert_eq!(spec.files, vec![h.join(".codex")], "an existing regular file keeps its sibling names");
    }

    #[cfg(unix)]
    #[test]
    fn seatbelt_keeps_the_config_folder_closed_in_a_home_session() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path().canonicalize().unwrap();
        let access = crate::agent_config::ConfigFolder::in_home(crate::agent_config::Cli::Claude, &h).seatbelt_access();
        let plan = Plan { seatbelt: Some("/usr/bin/sandbox-exec".into()), ..Default::default() };
        let helpers = crate::sandbox::Helpers { file_binds: access.files.clone(), seatbelt_config: Some(access.clone()), ..Default::default() };
        let spec = seatbelt_spec(&plan, &h, &access.read_only, &access.writable, &[], &helpers, &BTreeMap::new());
        assert!(spec.writable.contains(&h), "the session folder is the home folder");
        assert!(spec.config.contains(&h.join(".claude")) && spec.config.contains(&h.join(".claude.json")), "{spec:?}");
        assert!(spec.config_open.contains(&h.join(".claude/projects")) && !spec.config_open.contains(&h), "{spec:?}");
        let (profile, _) = crate::seatbelt::profile(&spec);
        let deny = profile.find("(deny file-write* (require-all (require-any (subpath (param \"CONFIG_0\"))").expect(&profile);
        assert!(deny > profile.find("(allow file-write*").unwrap(), "the later rule wins");
    }

    #[cfg(unix)]
    #[test]
    fn paths_are_checked_again_before_a_respawn() {
        let root = tempfile::tempdir().unwrap();
        let state = root.path().join("state");
        let ws = root.path().join("ws");
        let extra = root.path().join("extra");
        for d in [&state, &ws, &extra] {
            std::fs::create_dir_all(d).unwrap();
        }
        let roots = vec![root.path().canonicalize().unwrap()];
        let cwd = ws.canonicalize().unwrap();
        let extra_canon = extra.canonicalize().unwrap();
        let plan = Plan { readable: vec![extra_canon], ..Default::default() };
        assert!(recheck_session_paths(&roots, &state, &cwd, &plan).is_ok());
        std::fs::remove_dir(&extra).unwrap();
        std::os::unix::fs::symlink(&state, &extra).unwrap();
        let e = recheck_session_paths(&roots, &state, &cwd, &plan).unwrap_err();
        assert!(e.message.contains("changed since the session started"), "{}", e.message);
        std::fs::remove_file(&extra).unwrap();
        std::fs::create_dir_all(&extra).unwrap();
        std::fs::remove_dir(&ws).unwrap();
        std::os::unix::fs::symlink(&state, &ws).unwrap();
        assert!(recheck_session_paths(&roots, &state, &cwd, &plan).is_err(), "a swapped working directory is refused");
    }

    #[test]
    fn paths_inside_the_state_dir_are_refused_except_scratch_and_worktree_folders() {
        let state = tempfile::tempdir().unwrap();
        let s = state.path();
        for sub in ["sessions/s1", "homes/1234", "srun/s1", "runner", "scratch/a1", "worktrees/r1"] {
            std::fs::create_dir_all(s.join(sub)).unwrap();
        }
        for refused in ["sessions", "sessions/s1", "homes/1234", "srun/s1", "runner", "scratch", "worktrees", "scratch/private", "scratch/private/c1"] {
            assert!(refuse_state_path(&s.join(refused), s, "working directory").is_err(), "{refused} is refused");
        }
        for allowed in ["scratch/a1", "scratch/a1/deeper", "worktrees/r1", "scratch/private/c1/a1", "scratch/private/c1/a1/x"] {
            assert!(refuse_state_path(&s.join(allowed), s, "working directory").is_ok(), "{allowed} is a session folder");
        }
        assert!(refuse_state_path(&s.parent().unwrap().join("next-to-state"), s, "working directory").is_ok(), "a sibling is fine");
        let e = refuse_state_path(&s.join("homes/1234"), s, "extra path").unwrap_err();
        assert!(e.message.contains("lies inside the Hive5 Core state directory"), "{}", e.message);
    }

    #[test]
    #[allow(clippy::too_many_lines)]
    fn network_options() {
        use crate::types::NetworkPolicy;
        let caps = Caps { root: false, bwrap: Some("/usr/bin/bwrap".into()), ..Default::default() };
        let cfg = Config::default();
        let with = |network: Option<NetworkOption>| IsolationOptions { sandbox: Some(SandboxMode::Bwrap), network, ..Default::default() };
        let run = |o: IsolationOptions| plan(&caps, &cfg, Some(&o), &[], true, |_| Ok(1));
        let policy = |mode, allow: Option<Vec<&str>>, include_defaults| {
            Some(NetworkOption::Policy(NetworkPolicy {
                mode,
                allow: allow.map(|a| a.into_iter().map(String::from).collect()),
                include_defaults,
                mcp_origins: None,
            }))
        };
        for o in [with(None), with(Some(NetworkOption::Enabled(true))), with(policy(NetworkMode::Direct, None, None))] {
            let p = run(o).unwrap();
            assert!(p.network);
            assert_eq!(p.egress, None);
            assert!(bwrap_argv(&p, Path::new("/tmp"), &[], &[], &["/usr/bin/env".into()], &Default::default()).contains(&"--share-net".to_string()));
        }
        for o in [with(Some(NetworkOption::Enabled(false))), with(policy(NetworkMode::None, None, None))] {
            let p = run(o).unwrap();
            assert!(!p.network);
            assert!(!bwrap_argv(&p, Path::new("/tmp"), &[], &[], &["/usr/bin/env".into()], &Default::default()).contains(&"--share-net".to_string()));
        }
        let p = run(with(policy(NetworkMode::Proxy, Some(vec!["Example.com", "*.internal.example"]), None))).unwrap();
        let allow = p.egress.clone().unwrap();
        assert!(allow.contains(&"api.anthropic.com".to_string()) || allow.contains(&"*.anthropic.com".to_string()));
        assert!(allow.contains(&"example.com".to_string()));
        assert!(allow.contains(&"*.internal.example".to_string()));
        assert!(p.network);
        assert!(!bwrap_argv(&p, Path::new("/tmp"), &[], &[], &["/usr/bin/env".into()], &Default::default()).contains(&"--share-net".to_string()));
        let helpers = crate::sandbox::Helpers {
            exe: Some("/opt/hive5/hive5-core".into()),
            egress_socket: Some("/state/sessions/s_1/egress.sock".into()),
            seccomp: Some(crate::seccomp::Profile::Strict),
            ..Default::default()
        };
        let a = bwrap_argv(&p, Path::new("/tmp"), &[], &[], &["/usr/bin/env".into()], &helpers);
        let s = |v: &[&str]| v.iter().map(std::string::ToString::to_string).collect::<Vec<_>>();
        if crate::seccomp::supported() {
            assert_eq!(a[..5], s(&["/opt/hive5/hive5-core", "sandbox-exec", "--seccomp", "strict", "--"]));
            assert_eq!(a[5], "/usr/bin/bwrap");
        }
        let sep = a.iter().rposition(|x| x == "--").unwrap();
        assert!(a[..sep].windows(3).any(|w| w == s(&["--bind", "/state/sessions/s_1/egress.sock", crate::sandbox::SANDBOX_EGRESS_SOCKET])));
        assert_eq!(
            a[a.len() - 9..],
            s(&[
                "--",
                "/opt/hive5/hive5-core",
                "egress-bridge",
                "--socket",
                crate::sandbox::SANDBOX_EGRESS_SOCKET,
                "--listen",
                "127.0.0.1:3128",
                "--",
                "/usr/bin/env"
            ])
        );
        let mcp = |origins: Vec<&str>| {
            let mut p = with(policy(NetworkMode::Proxy, None, None));
            if let Some(NetworkOption::Policy(n)) = p.network.as_mut() {
                n.mcp_origins = Some(origins.into_iter().map(String::from).collect());
            }
            run(p)
        };
        let p = mcp(vec!["http://127.0.0.1:8787", "http://localhost:3128", "https://hive.example-c.ts.net", "http://[::1]:9000"]).unwrap();
        assert_eq!(p.mcp_origins.len(), 4);
        assert_eq!(sandbox_proxy_port(&p), 3129);
        let a = bwrap_argv(&p, Path::new("/tmp"), &[], &[], &["/usr/bin/env".into()], &helpers);
        let bridge = a.iter().position(|x| x == "egress-bridge").unwrap();
        assert_eq!(
            a[bridge..],
            s(&[
                "egress-bridge",
                "--socket",
                crate::sandbox::SANDBOX_EGRESS_SOCKET,
                "--listen",
                "127.0.0.1:3129",
                "--forward",
                "127.0.0.1:8787=127.0.0.1:8787",
                "--forward",
                "127.0.0.1:3128=localhost:3128",
                "--forward",
                "[::1]:3128=localhost:3128",
                "--forward",
                "[::1]:9000=[::1]:9000",
                "--",
                "/usr/bin/env"
            ])
        );
        assert_eq!(sandbox_proxy_port(&mcp(vec!["http://127.0.0.1:8787"]).unwrap()), 3128);
        assert_eq!(mcp(vec!["http://127.0.0.1:8787", "HTTP://127.0.0.1:8787"]).unwrap().mcp_origins.len(), 1);
        for bad in [vec!["http://127.0.0.1:8787/mcp/run"], vec!["127.0.0.1:8787"], vec!["http://u@h.example:1"]] {
            let e = mcp(bad).unwrap_err();
            assert!(e.message.contains("isolation.network.mcpOrigins"), "{}", e.message);
        }
        let many: Vec<String> = (0..=crate::egress::MAX_MCP_ORIGINS).map(|i| format!("http://127.0.0.1:{}", 9000 + i)).collect();
        assert!(mcp(many.iter().map(String::as_str).collect()).is_err());
        let direct_with_origins = IsolationOptions {
            network: Some(NetworkOption::Policy(NetworkPolicy {
                mode: NetworkMode::Direct,
                allow: None,
                include_defaults: None,
                mcp_origins: Some(vec!["http://127.0.0.1:1".into()]),
            })),
            ..with(None)
        };
        assert!(run(direct_with_origins).unwrap_err().message.contains("only in network mode proxy"));
        let p = mcp(vec!["http://127.0.0.1:8787", "https://hive.example-c.ts.net"]).unwrap();
        let mut servers = BTreeMap::new();
        servers.insert("hive".to_string(), serde_json::json!({"type": "http", "url": "http://127.0.0.1:8787/mcp/run"}));
        assert!(check_mcp_origins(&p, Some(&servers)).unwrap_err().message.contains("hive.example-c.ts.net:443"));
        servers.insert("tail".to_string(), serde_json::json!({"type": "sse", "url": "https://hive.example-c.ts.net/mcp"}));
        check_mcp_origins(&p, Some(&servers)).unwrap();
        let mut stdio = BTreeMap::new();
        stdio.insert("hive".to_string(), serde_json::json!({"type": "stdio", "command": "http://127.0.0.1:8787/x"}));
        assert!(check_mcp_origins(&p, Some(&stdio)).is_err());
        assert!(check_mcp_origins(&p, None).is_err(), "terminals pin nothing");
        check_mcp_origins(&run(with(None)).unwrap(), None).unwrap();

        let direct = run(with(None)).unwrap();
        let a = bwrap_argv(&direct, Path::new("/tmp"), &[], &[], &["/usr/bin/env".into()], &helpers);
        assert!(a.contains(&"--share-net".to_string()));
        assert!(!a.iter().any(|x| x == "egress-bridge" || x == crate::sandbox::SANDBOX_EGRESS_SOCKET));
        assert_eq!(a.iter().rposition(|x| x == "--").map(|i| &a[i + 1..]), Some(&s(&["/usr/bin/env"])[..]));
        let p = run(with(policy(NetworkMode::Proxy, Some(vec!["example.com"]), Some(false)))).unwrap();
        assert_eq!(p.egress, Some(vec!["example.com".to_string()]));
        let p = run(with(policy(NetworkMode::Proxy, None, Some(false)))).unwrap();
        assert_eq!(p.egress, Some(vec![]), "an empty allowlist refuses everything");
        let e = run(with(policy(NetworkMode::Proxy, Some(vec!["10.0.0.1"]), None))).unwrap_err();
        assert_eq!(e.code, crate::error::code::INVALID_PARAMS);
        assert!(e.message.contains("isolation.network.allow"), "{}", e.message);
        let o: IsolationOptions = serde_json::from_value(serde_json::json!({"network": false})).unwrap();
        assert_eq!(o.network, Some(NetworkOption::Enabled(false)));
        let o: IsolationOptions =
            serde_json::from_value(serde_json::json!({"network": {"mode": "proxy", "allow": ["a.com"], "includeDefaults": false}})).unwrap();
        assert_eq!(o.network, policy(NetworkMode::Proxy, Some(vec!["a.com"]), Some(false)));
        assert!(serde_json::from_value::<IsolationOptions>(serde_json::json!({"network": {"mode": "open"}})).is_err());
        assert!(serde_json::from_value::<IsolationOptions>(serde_json::json!({"network": {"allow": []}})).is_err());
    }

    #[test]
    fn seatbelt_plans() {
        let mac = Caps { seatbelt: Some(crate::seatbelt::SANDBOX_EXEC.into()), ..Default::default() };
        let cfg = Config::default();
        let o = |sandbox, required| IsolationOptions { sandbox: Some(sandbox), required, ..Default::default() };
        let p = plan(&mac, &cfg, Some(&o(SandboxMode::Seatbelt, None)), &[], true, |_| Ok(1)).unwrap();
        assert_eq!(p.seatbelt.as_deref(), Some(Path::new("/usr/bin/sandbox-exec")));
        assert_eq!(p.sandbox_name(), "seatbelt");
        assert!(!p.sandbox_unavailable);
        let p = plan(&mac, &cfg, Some(&o(SandboxMode::Auto, None)), &[], true, |_| Ok(1)).unwrap();
        assert_eq!((p.seatbelt.clone(), p.sandbox_name()), (None, "none"));
        let none = Caps::default();
        let p = plan(&none, &cfg, Some(&o(SandboxMode::Seatbelt, None)), &[], true, |_| Ok(1)).unwrap();
        assert!(p.sandbox_unavailable && p.seatbelt.is_none());
        let e = plan(&none, &cfg, Some(&o(SandboxMode::Seatbelt, Some(true))), &[], true, |_| Ok(1)).unwrap_err();
        assert_eq!(e.reason, ErrorReason::IsolationUnavailable);
        let w: IsolationOptions = serde_json::from_value(serde_json::json!({"sandbox": "seatbelt"})).unwrap();
        assert_eq!(w.sandbox, Some(SandboxMode::Seatbelt));
        let old: Plan = serde_json::from_value(
            serde_json::json!({"uid": null, "gid": null, "bwrap": null, "network": true, "writable": [], "limits": null, "sandboxUnavailable": false}),
        )
        .unwrap();
        assert_eq!((old.seatbelt, old.codex_own_sandbox), (None, false));
    }

    #[test]
    fn a_proxied_session_needs_a_sandbox_unless_the_operator_says_otherwise() {
        let none = Caps::default();
        let with_policy = |sandbox, required| IsolationOptions {
            sandbox,
            required,
            network: Some(serde_json::from_value(serde_json::json!({"mode": "proxy"})).unwrap()),
            ..Default::default()
        };
        let run = |cfg: &Config, o: &IsolationOptions| plan(&none, cfg, Some(o), &[], true, |_| Ok(1));
        let cfg = Config::default();
        for mode in [None, Some(SandboxMode::Auto), Some(SandboxMode::Bwrap), Some(SandboxMode::Seatbelt)] {
            let e = run(&cfg, &with_policy(mode, None)).unwrap_err();
            assert_eq!(e.reason, ErrorReason::IsolationUnavailable);
            assert!(e.message.contains("set isolation.required to false"), "{}", e.message);
            let p = run(&cfg, &with_policy(mode, Some(false))).unwrap();
            assert_eq!((p.sandbox_name(), p.egress.is_some()), ("none", true));
        }
        assert!(run(&cfg, &with_policy(Some(SandboxMode::None), None)).is_ok(), "an explicit none is the operator's choice");
        let mut accepted = Config::default();
        accepted.isolation.required = Some(false);
        assert!(run(&accepted, &with_policy(Some(SandboxMode::Auto), None)).is_ok());
        let direct = IsolationOptions { sandbox: Some(SandboxMode::Auto), ..Default::default() };
        assert!(run(&cfg, &direct).is_ok(), "a session without the proxy keeps the old default");
    }

    #[test]
    fn a_proxied_session_gets_the_platform_sandbox_when_nobody_chose_one() {
        let all = Caps { bwrap: Some("/usr/bin/bwrap".into()), seatbelt: Some(crate::seatbelt::SANDBOX_EXEC.into()), ..Default::default() };
        let o: IsolationOptions = serde_json::from_value(serde_json::json!({"network": {"mode": "proxy"}})).unwrap();
        let got = plan(&all, &Config::default(), Some(&o), &[], true, |_| Ok(1)).map(|p| p.sandbox_name());
        if cfg!(windows) {
            assert!(got.is_err());
        } else {
            assert_eq!(got.unwrap(), if cfg!(target_os = "macos") { "seatbelt" } else { "bwrap" });
        }
    }

    #[test]
    fn codex_keeps_its_own_seatbelt() {
        let mac = Caps { seatbelt: Some(crate::seatbelt::SANDBOX_EXEC.into()), ..Default::default() };
        let cfg = Config::default();
        let o = IsolationOptions { sandbox: Some(SandboxMode::Seatbelt), ..Default::default() };
        let mut p = plan(&mac, &cfg, Some(&o), &[], true, |_| Ok(1)).unwrap();
        p.exempt_codex_from_seatbelt(&cfg, Some(&o)).unwrap();
        assert_eq!((p.seatbelt.clone(), p.codex_own_sandbox, p.sandbox_name()), (None, true, "none"));
        let required = IsolationOptions { required: Some(true), ..o.clone() };
        let mut p = plan(&mac, &cfg, Some(&required), &[], true, |_| Ok(1)).unwrap();
        assert_eq!(p.exempt_codex_from_seatbelt(&cfg, Some(&required)).unwrap_err().reason, ErrorReason::IsolationUnavailable);
        let mut b = Plan { bwrap: Some("/usr/bin/bwrap".into()), ..Default::default() };
        b.exempt_codex_from_seatbelt(&cfg, Some(&required)).unwrap();
        assert!(b.bwrap.is_some() && !b.codex_own_sandbox);
    }

    #[cfg(unix)]
    #[test]
    fn only_the_daemon_named_sockets_are_connectable() {
        let dir = tempfile::tempdir().unwrap();
        let root = crate::seatbelt::canonical(dir.path());
        let sock = root.join("permission.sock");
        let _listener = std::os::unix::net::UnixListener::bind(&sock).unwrap();
        let agent_socket = root.join("agent.sock");
        let _other = std::os::unix::net::UnixListener::bind(&agent_socket).unwrap();
        let config = root.join("config-claude");
        std::os::unix::fs::symlink(&agent_socket, &config).unwrap();
        let hooks = root.join("hooks");
        std::fs::create_dir_all(&hooks).unwrap();
        let plan = Plan { seatbelt: Some("/usr/bin/sandbox-exec".into()), ..Default::default() };
        let helpers = crate::sandbox::Helpers { permission_socket: Some(sock.clone()), ..Default::default() };
        let spec = seatbelt_spec(&plan, &root, &[], &[hooks.clone(), sock.clone(), config], &[], &helpers, &BTreeMap::new());
        assert_eq!(spec.sockets, vec![sock.clone()], "a socket reached through a bind the agent controls is never connectable");
        assert!(!spec.writable.contains(&sock) && spec.writable.contains(&hooks));
        assert!(spec.socket_dirs.is_empty(), "no socket folder without a private temp folder");
    }

    #[cfg(unix)]
    #[test]
    fn an_opened_file_must_be_the_one_that_was_checked() {
        let dir = tempfile::tempdir().unwrap();
        let me = nix::unistd::geteuid().as_raw();
        let a = dir.path().join("a");
        let b = dir.path().join("b");
        std::fs::write(&a, "a").unwrap();
        std::fs::write(&b, "b").unwrap();
        let st = |p: &Path| nix::sys::stat::lstat(p).unwrap();
        assert!(same_session_file(&st(&a), &st(&a), me));
        assert!(!same_session_file(&st(&a), &st(&b), me), "another inode was opened");
        assert!(!same_session_file(&st(&a), &st(&a), me.wrapping_add(1)), "another owner");
        std::fs::hard_link(&a, dir.path().join("a2")).unwrap();
        assert!(!same_session_file(&st(&a), &st(&a), me), "a hard link to the file");
        std::fs::create_dir(dir.path().join("d")).unwrap();
        assert!(!same_session_file(&st(&dir.path().join("d")), &st(&dir.path().join("d")), me), "not a regular file");
    }

    #[cfg(unix)]
    #[test]
    fn a_deep_tree_with_a_fifo_is_walked_without_leaking_descriptors() {
        let held = |root: &Path| {
            std::fs::read_dir("/proc/self/fd")
                .into_iter()
                .flatten()
                .flatten()
                .filter_map(|e| std::fs::read_link(e.path()).ok())
                .filter(|t| t.starts_with(root))
                .count()
        };
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("t");
        let mut deep = root.clone();
        for i in 0..(MAX_UNLOCK_DEPTH + 20) {
            deep.push(format!("d{i}"));
        }
        std::fs::create_dir_all(&deep).unwrap();
        nix::unistd::mkfifo(&root.join("d0/fifo"), nix::sys::stat::Mode::from_bits_truncate(0o600)).unwrap();
        remove_tree_forcefully(&root, nix::unistd::geteuid().as_raw()).unwrap();
        assert!(!root.exists());
        assert_eq!(held(&root), 0, "no descriptor into the tree is left open");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_immutable_session_file_is_unlocked_and_removed() {
        use std::os::unix::ffi::OsStrExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("t");
        std::fs::create_dir_all(&root).unwrap();
        let f = root.join("locked");
        std::fs::write(&f, "x").unwrap();
        let c = std::ffi::CString::new(f.as_os_str().as_bytes()).unwrap();
        // SAFETY: c is NUL-terminated and chflags does not keep the pointer.
        assert_eq!(unsafe { libc::chflags(c.as_ptr(), libc::UF_IMMUTABLE as _) }, 0);
        remove_tree_forcefully(&root, nix::unistd::geteuid().as_raw()).unwrap();
        assert!(!root.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_locked_down_session_folder_is_still_removed() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let me = nix::unistd::geteuid().as_raw();
        let dir = tempfile::tempdir().unwrap();
        let tmp = dir.path().join("t/abc");
        let locked = tmp.join("locked/deeper");
        std::fs::create_dir_all(&locked).unwrap();
        std::fs::write(locked.join("f"), "x").unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        std::fs::set_permissions(tmp.join("locked"), std::fs::Permissions::from_mode(0o500)).unwrap();
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::set_permissions(&outside, std::fs::Permissions::from_mode(0o555)).unwrap();
        std::os::unix::fs::symlink(&outside, tmp.join("swapped")).unwrap();
        let precious = dir.path().join("precious");
        std::fs::write(&precious, "keep").unwrap();
        std::fs::set_permissions(&precious, std::fs::Permissions::from_mode(0o444)).unwrap();
        std::fs::hard_link(&precious, tmp.join("hard")).unwrap();
        remove_tree_forcefully(&tmp, me).unwrap();
        assert!(!tmp.exists());
        assert_eq!(std::fs::metadata(&outside).unwrap().mode() & 0o777, 0o555, "a link in place of a folder is never followed");
        assert_eq!(std::fs::metadata(&precious).unwrap().mode() & 0o777, 0o444, "a hard-linked outside file keeps its mode");
        assert_eq!(std::fs::read_to_string(&precious).unwrap(), "keep");
        std::fs::set_permissions(&outside, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn config_binds_that_are_links_are_not_given_to_seatbelt() {
        let dir = tempfile::tempdir().unwrap();
        let home = crate::seatbelt::canonical(dir.path());
        let ssh = home.join(".ssh");
        let real = home.join(".claude");
        std::fs::create_dir_all(&ssh).unwrap();
        std::fs::create_dir_all(&real).unwrap();
        let linked = home.join(".config-claude");
        std::os::unix::fs::symlink(&ssh, &linked).unwrap();
        let missing = home.join(".claude.json");
        let checked = vec![(real.clone(), real.clone()), (linked.clone(), ssh), (missing.clone(), missing.clone())];
        let kept = seatbelt_config_binds(checked.clone(), &[]).unwrap();
        assert_eq!(kept, vec![(real.clone(), real), (missing.clone(), missing)], "a default entry that is a link is dropped");
        let e = seatbelt_config_binds(checked, std::slice::from_ref(&linked)).unwrap_err();
        assert!(e.message.contains("is a link"), "{}", e.message);
    }

    #[test]
    fn claude_code_and_other_tools_use_the_temp_folder_of_the_session() {
        let mut env: BTreeMap<String, String> = [("CLAUDE_CODE_TMPDIR", "/tmp"), ("TMPDIR", "/tmp")].map(|(k, v)| (k.into(), v.into())).into();
        point_temp_env_at(Path::new("/tmp/hive5-core-501/t/abc"), &mut env);
        for key in ["TMPDIR", "TMP", "TEMP", "CLAUDE_CODE_TMPDIR"] {
            assert_eq!(env[key], "/tmp/hive5-core-501/t/abc", "{key}");
        }
        assert!(env.values().all(|v| v.starts_with("/tmp/hive5-core-501/t/abc")), "{env:?}");
    }

    #[cfg(unix)]
    #[test]
    fn seatbelt_spec_mirrors_the_bwrap_binds() {
        use crate::seatbelt::{canonical, Network};
        let home = tempfile::tempdir().unwrap();
        let h = canonical(home.path());
        let repo = h.join("src/repo");
        std::fs::create_dir_all(&repo).unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let state = h.join("Library/Application Support/hive5-core");
        let env: BTreeMap<String, String> = [("HOME", h.to_string_lossy().into_owned()), ("TMPDIR", tmp.path().to_string_lossy().into_owned())]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect();
        let plan = Plan { seatbelt: Some("/usr/bin/sandbox-exec".into()), network: true, egress: Some(vec!["example.com".into()]), ..Default::default() };
        let private_tmp = state.join("srun/s_1/tmp");
        let helpers = crate::sandbox::Helpers {
            exe: Some("/Applications/Hive5.app/Contents/MacOS/hive5-core".into()),
            egress_port: Some(52011),
            state_dir: Some(state.clone()),
            keychain: true,
            private_tmp: Some(private_tmp.clone()),
            ..Default::default()
        };
        let session_dir = state.join("sessions/s_1");
        let binds = vec![session_dir.clone(), h.join(".claude"), h.join(".claude.json")];
        let prog = h.join(".local/bin/claude");
        let spec = seatbelt_spec(&plan, &repo, &[], &binds, &[prog.to_string_lossy().into_owned()], &helpers, &env);
        let shared_temp = ["/private/tmp", "/private/var/tmp", "/private/var/folders"].map(PathBuf::from);
        for d in [PathBuf::from("/Users"), PathBuf::from("/Volumes"), h.clone(), state].into_iter().chain(shared_temp) {
            assert!(spec.deny_read.contains(&d), "{d:?} must be unreadable: {spec:?}");
        }
        for w in [repo.clone(), session_dir, h.join(".claude"), h.join(".claude.json"), private_tmp.clone()] {
            assert!(spec.writable.contains(&w), "{w:?} must be writable: {spec:?}");
        }
        for not in [canonical(tmp.path()), canonical(Path::new("/tmp"))] {
            assert!(!spec.writable.contains(&not), "{not:?} is the user's shared temp folder: {spec:?}");
        }
        assert_eq!(spec.socket_dirs, vec![private_tmp]);
        assert!(spec.read_only.contains(&h.join(".local/bin")));
        assert!(spec.read_only.contains(&PathBuf::from("/Applications/Hive5.app/Contents/MacOS")));
        assert!(!spec.writable.contains(&h) && !spec.read_only.contains(&h), "never the whole home");
        assert_eq!(spec.network, Network::Proxy(Some(52011)));
        assert_eq!(spec.keychain_home.as_deref(), Some(h.as_path()));
        assert_eq!(spec.tty, None);
        let terminal = crate::sandbox::Helpers { tty: Some("/dev/ttys004".into()), ..helpers.clone() };
        assert_eq!(seatbelt_spec(&plan, &repo, &[], &[], &[], &terminal, &env).tty, Some(PathBuf::from("/dev/ttys004")));
        let closed = seatbelt_spec(&plan, &repo, &[], &[], &[], &crate::sandbox::Helpers::default(), &env);
        assert_eq!((closed.network, closed.keychain_home), (Network::Proxy(None), None));
        let direct = Plan { egress: None, ..plan.clone() };
        assert_eq!(seatbelt_spec(&direct, &repo, &[], &[], &[], &helpers, &env).network, Network::Direct);
        let off = Plan { egress: None, network: false, ..plan.clone() };
        assert_eq!(seatbelt_spec(&off, &repo, &[], &[], &[], &helpers, &env).network, Network::None);
        let origin = |h: &str, p: u16| crate::egress::McpOrigin { host: h.into(), port: p };
        let mcp = Plan { mcp_origins: vec![origin("127.0.0.1", 8787), origin("hive.example-c.ts.net", 443), origin("localhost", 3000)], ..plan.clone() };
        assert_eq!(seatbelt_spec(&mcp, &repo, &[], &[], &[], &helpers, &env).mcp_ports, vec![8787, 3000]);
        assert!(seatbelt_spec(&mcp, &repo, &[], &[], &[], &crate::sandbox::Helpers::default(), &env).mcp_ports.is_empty(), "no proxy: nothing");

        let a = sandbox_argv(&plan, &repo, &[], &binds, &["/usr/bin/env".into()], &helpers, &env).unwrap();
        assert_eq!(a[..2], ["/usr/bin/sandbox-exec".to_string(), "-p".to_string()]);
        assert!(a.contains(&format!("-DWRITE_0={}", h.join("Library/Application Support/hive5-core/sessions/s_1").display())));
        assert_eq!(a[a.len() - 2..], ["--".to_string(), "/usr/bin/env".to_string()]);
        let none = Plan::default();
        assert_eq!(sandbox_argv(&none, &repo, &[], &binds, &["/usr/bin/env".into()], &helpers, &env).unwrap(), vec!["/usr/bin/env".to_string()]);
    }

    #[cfg(unix)]
    #[test]
    fn etc_is_narrowed_to_the_listed_entries() {
        let etc = tempfile::tempdir().unwrap();
        let e = etc.path();
        std::fs::write(e.join("passwd"), "root:x:0:0::/root:/bin/sh\n").unwrap();
        std::fs::write(e.join("shadow"), "root:secret\n").unwrap();
        std::fs::create_dir_all(e.join("ssh")).unwrap();
        std::fs::write(e.join("ssh/ssh_config"), "").unwrap();
        std::fs::write(e.join("ssh/ssh_host_ed25519_key"), "private").unwrap();
        std::fs::create_dir_all(e.join("ssl/certs")).unwrap();
        std::os::unix::fs::symlink("../proc/self/mounts", e.join("mtab")).unwrap();
        let run = tempfile::tempdir().unwrap();
        std::fs::write(run.path().join("stub-resolv.conf"), "nameserver 127.0.0.53\n").unwrap();
        std::os::unix::fs::symlink(run.path().join("stub-resolv.conf"), e.join("resolv.conf")).unwrap();
        let mut a = Vec::new();
        etc_binds(e, &mut a);
        let ed = |p: &str| e.join(p).to_string_lossy().into_owned();
        let has = |w: [&str; 3]| a.windows(3).any(|x| x == w);
        assert!(has(["--ro-bind", &ed("passwd"), "/etc/passwd"]));
        assert!(has(["--ro-bind", &ed("ssl"), "/etc/ssl"]));
        assert!(has(["--ro-bind", &ed("ssh/ssh_config"), "/etc/ssh/ssh_config"]));
        assert!(has(["--symlink", "../proc/self/mounts", "/etc/mtab"]));
        let target = std::fs::canonicalize(run.path().join("stub-resolv.conf")).unwrap().to_string_lossy().into_owned();
        assert!(has(["--symlink", &run.path().join("stub-resolv.conf").to_string_lossy(), "/etc/resolv.conf"]));
        assert!(has(["--ro-bind", &target, &target]));
        for hidden in ["shadow", "ssh_host_ed25519_key"] {
            assert!(!a.iter().any(|x| x.contains(hidden)), "{hidden} must stay invisible: {a:?}");
        }
        let p = Plan { bwrap: Some("/usr/bin/bwrap".into()), network: true, ..Default::default() };
        let argv = bwrap_argv(&p, Path::new("/tmp"), &[], &[], &["/usr/bin/env".into()], &Default::default());
        assert!(!argv.windows(3).any(|w| w[0] == "--ro-bind" && w[1] == "/etc"), "{argv:?}");
    }

    #[cfg(unix)]
    #[test]
    fn hand_over_tree_without_following_symlinks() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join("secret");
        std::fs::write(&secret, "x").unwrap();
        std::fs::set_permissions(&secret, std::fs::Permissions::from_mode(0o600)).unwrap();
        let ws = root.path().join("ws");
        std::fs::create_dir_all(ws.join("a/b")).unwrap();
        std::fs::write(ws.join("a/b/.credentials.json"), "{}").unwrap();
        std::fs::set_permissions(ws.join("a/b/.credentials.json"), std::fs::Permissions::from_mode(0o600)).unwrap();
        std::fs::write(ws.join("run.sh"), "#!/bin/sh").unwrap();
        std::fs::set_permissions(ws.join("run.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::set_permissions(ws.join("a"), std::fs::Permissions::from_mode(0o755)).unwrap();
        std::os::unix::fs::symlink(&secret, ws.join("a/link")).unwrap();
        std::os::unix::fs::symlink(outside.path(), ws.join("dirlink")).unwrap();
        let uid = nix::unistd::getuid().as_raw();
        let gid = nix::unistd::getgid().as_raw();
        prepare_dirs_for_uid(&[&ws], uid, Some(gid), &[]).unwrap();
        let mode = |p: &Path| std::fs::symlink_metadata(p).unwrap().mode() & 0o7777;
        assert_eq!(mode(&ws), 0o2770);
        assert_eq!(mode(&ws.join("a")), 0o2770);
        assert_eq!(mode(&ws.join("a/b")), 0o2770);
        assert_eq!(mode(&ws.join("a/b/.credentials.json")), 0o660);
        assert_eq!(mode(&ws.join("run.sh")), 0o770);
        assert_eq!(mode(&secret), 0o600);
        assert_eq!(mode(outside.path()) & 0o777, std::fs::metadata(outside.path()).unwrap().mode() & 0o777);
        assert_ne!(mode(outside.path()) & 0o2000, 0o2000);
        assert!(prepare_dirs_for_uid(&[&ws.join("dirlink")], uid, Some(gid), &[]).is_err());
        std::fs::set_permissions(ws.join("run.sh"), std::fs::Permissions::from_mode(0o700)).unwrap();
        prepare_dirs_for_uid(&[&ws], uid.wrapping_add(1), Some(gid), &[]).ok();
        assert_eq!(mode(&ws.join("run.sh")), 0o700);
        let _ = std::fs::metadata(&ws).unwrap().uid();
    }

    #[test]
    fn root_daemon_requires_a_dropped_uid() {
        use crate::types::SessionKind;
        let root = Caps { root: true, ..Default::default() };
        let user = Caps { root: false, ..Default::default() };
        let none = Plan::default();
        let dropped = Plan { uid: Some(20000), gid: Some(20000), ..Default::default() };
        assert_eq!(require_dropped_uid(&root, &none, SessionKind::Terminal).unwrap_err().reason, ErrorReason::IsolationRequired);
        assert_eq!(require_dropped_uid(&root, &none, SessionKind::Agent).unwrap_err().reason, ErrorReason::IsolationRequired);
        assert!(require_dropped_uid(&root, &dropped, SessionKind::Agent).is_ok());
        assert!(require_dropped_uid(&user, &none, SessionKind::Terminal).is_ok());
    }

    #[test]
    fn config_dir_is_confined() {
        let base = tempfile::tempdir().unwrap();
        let users = base.path().join("users");
        let state = base.path().join("core");
        std::fs::create_dir_all(users.join("u1/claude")).unwrap();
        std::fs::create_dir_all(&state).unwrap();
        let mut cfg = Config::default();
        cfg.isolation.run_as.config_roots = vec![users.clone()];
        let ok = confine_config_dir(&cfg, &[], &state, users.join("u1/claude").to_str().unwrap()).unwrap();
        assert!(ok.ends_with("u1/claude"));
        let outside = tempfile::tempdir().unwrap();
        assert_eq!(confine_config_dir(&cfg, &[], &state, outside.path().to_str().unwrap()).unwrap_err().reason, ErrorReason::ConfigDirForbidden);
        #[cfg(unix)]
        assert_eq!(confine_config_dir(&cfg, &[], &state, "/etc").unwrap_err().reason, ErrorReason::ConfigDirForbidden);
        assert_eq!(confine_config_dir(&cfg, &[], &state, users.to_str().unwrap()).unwrap_err().reason, ErrorReason::ConfigDirForbidden);
        assert_eq!(confine_config_dir(&cfg, &[], &state, state.to_str().unwrap()).unwrap_err().reason, ErrorReason::ConfigDirForbidden);
        assert_eq!(confine_config_dir(&cfg, &[], &state, "rel/x").unwrap_err().reason, ErrorReason::InvalidConfigDir);
        assert_eq!(confine_config_dir(&cfg, &[], &state, users.join("nope").to_str().unwrap()).unwrap_err().reason, ErrorReason::InvalidConfigDir);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc", users.join("u1/evil")).unwrap();
            assert_eq!(confine_config_dir(&cfg, &[], &state, users.join("u1/evil").to_str().unwrap()).unwrap_err().reason, ErrorReason::ConfigDirForbidden);
        }
    }

    #[test]
    fn uid_allocation_is_stable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("uids.json");
        let a = UidAllocator::open(path.clone(), [100, 101]);
        assert_eq!(a.uid_for("user:a").unwrap(), 100);
        assert_eq!(a.uid_for("user:b").unwrap(), 101);
        assert_eq!(a.uid_for("user:a").unwrap(), 100);
        assert_eq!(a.uid_for("user:c").unwrap_err().reason, ErrorReason::UidRangeExhausted);
        let b = UidAllocator::open(path, [100, 101]);
        assert_eq!(b.uid_for("user:b").unwrap(), 101);
    }

    #[test]
    fn program_resolution() {
        let bin = tempfile::tempdir().unwrap();
        let file = if cfg!(windows) { "tool.exe" } else { "tool" };
        let tool = bin.path().join(file);
        std::fs::write(&tool, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let path_var = std::env::join_paths([bin.path()]).unwrap();
        let path_var = path_var.to_str().unwrap();
        assert_eq!(resolve_program("tool", Some(path_var)), Some(tool.clone()));
        assert!(resolve_program("tool", None).is_none());
        assert!(resolve_program("definitely-not-a-binary-xyz", Some(path_var)).is_none());
        assert_eq!(resolve_program(tool.to_str().unwrap(), None), Some(tool.clone()));
        assert!(resolve_program(bin.path().join("nope").to_str().unwrap(), None).is_none());
        #[cfg(unix)]
        {
            assert!(resolve_program("sh", Some("/usr/bin:/bin")).is_some());
            assert!(resolve_program("/bin/sh", None).is_some());
            let plain = bin.path().join("plain");
            std::fs::write(&plain, "").unwrap();
            assert!(resolve_program("plain", Some(path_var)).is_none());
        }
    }
}
