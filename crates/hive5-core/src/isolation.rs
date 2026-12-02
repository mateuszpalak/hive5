//! Spawn isolation (docs/HIVE5-CORE.md §9): allowlisted environment, cwd confinement, optional
//! per-key uid (root daemon), optional bubblewrap (Linux) or Seatbelt (macOS) sandbox, rlimits
//! and own process group.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::config::Config;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::store;
use crate::types::{IsolationLimits, IsolationOptions, NetworkMode, NetworkOption, SandboxMode};

/// Variables passed through from the daemon's own environment.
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

/// Never given to children (request env with these → `invalid_env`).
pub const ENV_DENY: &[&str] =
    &["DATABASE_URL", "SESSION_SECRET", "GOOGLE_CLIENT_SECRET", "GOOGLE_CLIENT_ID", "HIVE_SECRETS_FILE", "LD_PRELOAD", "LD_LIBRARY_PATH", "NODE_OPTIONS"];

pub fn is_denied_env(name: &str) -> bool {
    ENV_DENY.contains(&name) || name.starts_with("HIVE5_CORE_") || name.starts_with("DYLD_")
}

/// Request env names a client may not set: the denied ones plus PATH (the daemon resolves and
/// runs programs with its own PATH; a client must never choose the binary a session executes).
pub fn is_denied_request_env(name: &str) -> bool {
    is_denied_env(name) || name == "PATH"
}

fn valid_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_') && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Validate the request's `env` additions (names, sizes, deny list).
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

/// Build a child's environment from scratch (never inherits the daemon env wholesale).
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

/// Canonicalize `path` and require it to be inside one of `roots` (symlinks resolved).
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

/// `claudeConfigDir` of a run-as session (the root daemon hands it over to the session uid): it
/// must exist, resolve inside `isolation.runAs.configRoots` or a workspace root, and never be a
/// root itself or contain the daemon's state dir.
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

/// An extra read-only path (`isolation.readablePaths`, PLQ-554): absolute and existing (resolved),
/// never the root directory. Unlike `writablePaths` it may lie outside the workspace roots (a
/// dataset in `/mnt`, a shared library checkout); the daemon additionally refuses one that holds
/// its own state dir (`Daemon::check_extra_paths`).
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

/// `true` when `extra` (a canonical extra path) is the daemon's state dir or holds it: such a path
/// would show the session the runner token, the journal and other sessions' files.
pub fn exposes_state(extra: &Path, state: &Path) -> bool {
    let state = std::fs::canonicalize(state).unwrap_or_else(|_| state.to_path_buf());
    state.starts_with(extra)
}

/// A daemon running as root never starts a process as root: every session must run as its own
/// uid (agents need a `runAsKey`; terminals are unavailable because the PTY cannot switch uids).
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

// ---------------------------------------------------------------------------------------------
// Capabilities and plans
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct Caps {
    pub root: bool,
    /// usable bwrap binary (probed once at startup, as the daemon user)
    pub bwrap: Option<PathBuf>,
    /// whether bwrap also works for a run-as uid (probed on first use per uid: unprivileged user
    /// namespaces are often unavailable to other uids, e.g. inside docker, even when root can)
    pub bwrap_as: std::sync::Arc<Mutex<HashMap<u32, bool>>>,
    /// cgroup v2 limits per session (§9.5; probed by the daemon with its config)
    pub cgroup: crate::cgroup::Cgroups,
    /// the seccomp filter loads into a bwrap sandbox (§9.8; probed by the daemon)
    pub seccomp: bool,
    /// usable `sandbox-exec` (macOS Seatbelt, §9.10; probed once at startup)
    pub seatbelt: Option<PathBuf>,
    /// why this platform's sandbox (bwrap on Linux, Seatbelt on macOS) is unavailable; None when
    /// it works (PLQ-554: runner notices and the device's sandbox status)
    pub sandbox_reason: Option<String>,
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
        Self { root, bwrap: bwrap.ok(), bwrap_as: Default::default(), cgroup: Default::default(), seccomp: false, seatbelt: seatbelt.ok(), sandbox_reason }
    }

    /// The bwrap binary when it works for a session running as `uid` (None = daemon user).
    pub fn bwrap_for(&self, uid: Option<u32>) -> Option<PathBuf> {
        let bin = self.bwrap.clone()?;
        let Some(uid) = uid else { return Some(bin) };
        if !self.root {
            return Some(bin);
        }
        let mut cache = self.bwrap_as.lock().unwrap_or_else(|e| e.into_inner());
        let ok = *cache.entry(uid).or_insert_with(|| bwrap_works(&bin, Some(uid)));
        ok.then_some(bin)
    }
}

/// Executable extensions tried on Windows for a bare name (`powershell` → `powershell.exe`,
/// `claude` → `claude.cmd`), in the order of the default `PATHEXT`.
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

/// A program given as a path (absolute or relative) rather than a name to look up in PATH.
fn is_path(prog: &str) -> bool {
    prog.contains('/') || (cfg!(windows) && (prog.contains('\\') || Path::new(prog).is_absolute()))
}

pub fn is_executable(p: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(p).map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
    }
    #[cfg(not(unix))]
    p.is_file()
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

fn probe_bwrap() -> Result<PathBuf, String> {
    if !cfg!(target_os = "linux") {
        return Err("bubblewrap is Linux only".into());
    }
    let missing = || "bubblewrap (bwrap) is not installed".to_string();
    let path = std::env::var("PATH").map_err(|_| missing())?;
    let bin = which_in(&path, "bwrap").ok_or_else(missing)?;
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
    let ok = cmd.status().map(|s| s.success()).unwrap_or(false);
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
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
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
    /// `network.mcpOrigins` (PLQ-560): the session's own MCP servers the proxy lets through
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mcp_origins: Vec<crate::egress::McpOrigin>,
    /// cgroup v2 limits of the session (§9.5); None = rlimits only
    #[serde(default)]
    pub cgroup: Option<crate::cgroup::CgroupPlan>,
    /// limits requested on Linux but no cgroup backend: a notice is emitted
    #[serde(default)]
    pub cgroup_unavailable: bool,
    /// `sandbox-exec` of a Seatbelt session (macOS, §9.10)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seatbelt: Option<PathBuf>,
    /// a Codex session that asked for Seatbelt keeps Codex's own Seatbelt sandbox instead
    /// (macOS does not nest Seatbelt sandboxes, §9.10): a notice is emitted
    #[serde(default)]
    pub codex_own_sandbox: bool,
}

impl Plan {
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

    /// Codex runs every command in its own Seatbelt sandbox on macOS, and a process that is
    /// already sandboxed cannot apply another Seatbelt profile (`sandbox_apply: Operation not
    /// permitted`), so wrapping Codex in ours would break every command it runs. A Codex session
    /// therefore keeps Codex's sandbox (writes confined to the workspace, network per permission
    /// mode, reads not confined) and reports `sandbox: none`; with `required` it is refused.
    pub fn exempt_codex_from_seatbelt(&mut self, cfg: &Config, opts: Option<&IsolationOptions>) -> RpcResult<()> {
        if self.seatbelt.is_none() {
            return Ok(());
        }
        if opts.and_then(|o| o.required).unwrap_or(cfg.isolation.required) {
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

/// Parse `isolation.network.mcpOrigins` (PLQ-560); duplicates are dropped.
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

/// Every MCP origin of a plan must be the origin of one of the session's `http` / `sse` MCP
/// servers (PLQ-560): the exception is for the session's own tools, never a general way to a
/// private address. Sessions without MCP servers (terminals) may pin nothing.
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

/// The loopback port the egress bridge listens on for the proxy inside a bwrap sandbox: 3128,
/// unless a bridged MCP origin (PLQ-560) needs that port, then the next free one.
pub fn sandbox_proxy_port(plan: &Plan) -> u16 {
    let taken = |p: u16| plan.mcp_origins.iter().any(|o| o.is_no_proxy_loopback() && o.port == p);
    (crate::sandbox::SANDBOX_PROXY_PORT..).find(|p| !taken(*p)).unwrap_or(crate::sandbox::SANDBOX_PROXY_PORT)
}

/// Decide the isolation for a spawn. `uid_for_key` allocates a uid for a run-as key.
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
    let required = o.required.unwrap_or(cfg.isolation.required);
    let mut plan = Plan { network: true, limits: o.limits.clone(), ..Default::default() };
    match o.network.as_ref() {
        None | Some(NetworkOption::Enabled(true)) => {}
        Some(NetworkOption::Enabled(false)) => plan.network = false,
        Some(NetworkOption::Policy(p)) => match p.mode {
            NetworkMode::Direct => {}
            NetworkMode::None => plan.network = false,
            // the proxy variables point at the egress proxy (§9.7); under bwrap the session also
            // loses the host network and reaches the proxy only through its unix socket (§9.8)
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
        } else if required {
            return Err(RpcError::spawn_failed(
                ErrorReason::IsolationUnavailable,
                "Running as a separate user is not available (needs a daemon with root privileges and isolation.runAs.enabled)",
            ));
        }
    }

    let mode = o.sandbox.or(cfg.isolation.sandbox).unwrap_or_default();
    match mode {
        SandboxMode::None => {}
        // `auto` stays bubblewrap only until Seatbelt has been checked on real Macs: `seatbelt`
        // is asked for explicitly (the desktop default follows in PLQ-554)
        SandboxMode::Seatbelt => match &caps.seatbelt {
            Some(b) => plan.seatbelt = Some(b.clone()),
            None if required => {
                return Err(RpcError::spawn_failed(ErrorReason::IsolationUnavailable, "The Seatbelt sandbox is not available on this computer (macOS only)"));
            }
            None => plan.sandbox_unavailable = true,
        },
        SandboxMode::Bwrap | SandboxMode::Auto => match caps.bwrap_for(plan.uid) {
            Some(b) => plan.bwrap = Some(b),
            None if required => {
                return Err(RpcError::spawn_failed(ErrorReason::IsolationUnavailable, "The bwrap sandbox is not available on this computer"));
            }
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

    // cgroup v2 limits (§9.5): memoryMb / maxProcesses become memory.max / pids.max instead of
    // RLIMIT_AS / RLIMIT_NPROC (per address space / per uid, not per session)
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

/// What a sandbox sees of the host's `/etc` (§9.4): only what programs need to resolve names,
/// look up users, verify TLS, link and start, plus system configs of common tools. Everything
/// else (`shadow`, `sudoers`, ssh host keys, `machine-id`, NetworkManager / WireGuard / docker
/// configs, cron, systemd units …) stays invisible. Missing entries are skipped; a symlink stays
/// a symlink and its target is bound too when it lies outside `/usr` (resolv.conf → /run/…).
pub const ETC_BINDS: &[&str] = &[
    // name resolution and the network stack
    "resolv.conf",
    "hosts",
    "host.conf",
    "nsswitch.conf",
    "gai.conf",
    "services",
    "protocols",
    "networks",
    // users and groups (getpwuid: the home directory and user name for git, ssh, shells)
    "passwd",
    "group",
    // TLS trust roots (Debian / Ubuntu, Fedora / RHEL, Arch) and crypto policies
    "ssl",
    "pki",
    "ca-certificates",
    "crypto-policies",
    // the dynamic linker
    "ld.so.cache",
    "ld.so.conf",
    "ld.so.conf.d",
    // time zone and locale
    "localtime",
    "timezone",
    "locale.alias",
    "locale.conf",
    // OS identification (runtimes and CLIs detect the platform)
    "os-release",
    "lsb-release",
    "debian_version",
    "alpine-release",
    "redhat-release",
    "fedora-release",
    "arch-release",
    // Debian / Ubuntu `update-alternatives` links (/usr/bin/editor, java, …)
    "alternatives",
    // shells and terminals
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
    // system configs of tools agents run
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
    // → /proc/self/mounts
    "mtab",
];

/// Wrap `argv` in the session's sandbox: bwrap (§9.4) or Seatbelt (§9.10); unchanged without one.
/// `ro` are extra read-only paths, `binds` read-write ones; `env` is the session's environment
/// (Seatbelt reads `HOME` and `TMPDIR` from it).
pub fn sandbox_argv(
    plan: &Plan,
    cwd: &Path,
    ro: &[PathBuf],
    binds: &[PathBuf],
    argv: &[String],
    helpers: &crate::sandbox::Helpers,
    env: &BTreeMap<String, String>,
) -> Vec<String> {
    // `isolation.readablePaths` (PLQ-554) join the caller's read-only paths
    let ro: Vec<PathBuf> = ro.iter().chain(plan.readable.iter()).cloned().collect();
    let ro = ro.as_slice();
    match &plan.seatbelt {
        Some(bin) if plan.bwrap.is_none() => crate::seatbelt::argv(bin, &seatbelt_spec(plan, cwd, ro, binds, argv, helpers, env), argv),
        _ => bwrap_argv(plan, cwd, ro, binds, argv, helpers),
    }
}

/// What a Seatbelt session may touch (§9.10), mirroring the bwrap binds: the system stays
/// readable; the home, other homes (`/Users`), external volumes (`/Volumes`) and the daemon's
/// state dir are not, except the program's dirs (read-only) and the session's own paths
/// (read-write: `cwd`, `binds`, `writablePaths`, the temp dirs).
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
    for d in [Some(PathBuf::from("/Users")), Some(PathBuf::from("/Volumes")), home.clone(), helpers.state_dir.as_deref().map(canonical)].into_iter().flatten() {
        push(&mut deny, d);
    }
    let mut read_only = Vec::new();
    for r in ro {
        push(&mut read_only, canonical(r));
    }
    // the program itself (e.g. ~/.local/bin/claude) and its resolved target, as under bwrap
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
    for w in binds.iter().chain(plan.writable.iter()).chain(std::iter::once(&cwd.to_path_buf())) {
        push(&mut writable, canonical(w));
    }
    // temp dirs: /tmp and the per-user dir behind TMPDIR (/private/var/folders/xx/yyy/T, whose
    // parent also holds the cache dir confstr(_CS_DARWIN_USER_CACHE_DIR) points at)
    push(&mut writable, canonical(Path::new("/tmp")));
    if let Some(t) = env.get("TMPDIR").filter(|t| !t.is_empty()).map(|t| canonical(Path::new(t))) {
        let per_user = t.starts_with("/private/var/folders") && t.file_name().is_some_and(|n| n == "T");
        push(&mut writable, if per_user { t.parent().map(Path::to_path_buf).unwrap_or(t) } else { t });
    }
    let network = if plan.egress.is_some() {
        Network::Proxy(helpers.egress_port)
    } else if plan.network {
        Network::Direct
    } else {
        Network::None
    };
    // PLQ-560: the session's own MCP servers on loopback (on NO_PROXY, so connected directly)
    let mcp_ports = if matches!(network, Network::Proxy(Some(_))) {
        plan.mcp_origins.iter().filter(|o| o.is_no_proxy_loopback()).map(|o| o.port).collect()
    } else {
        Vec::new()
    };
    Spec { deny_read: deny, read_only, writable, network, mcp_ports, keychain_home: if helpers.keychain { home } else { None } }
}

/// Wrap `argv` in bwrap (§9.4). `ro` are extra read-only binds, `binds` read-write ones.
/// `helpers` adds the seccomp filter (§9.8) and, for a `proxy` session, the egress bridge: the
/// session then has no host network (no `--share-net`, only `lo` in its own namespace) and
/// reaches the daemon's egress proxy through the bind-mounted unix socket.
pub fn bwrap_argv(plan: &Plan, cwd: &Path, ro: &[PathBuf], binds: &[PathBuf], argv: &[String], helpers: &crate::sandbox::Helpers) -> Vec<String> {
    use crate::sandbox::SANDBOX_EGRESS_SOCKET;
    let Some(bwrap) = &plan.bwrap else { return argv.to_vec() };
    let exe = helpers.exe.as_ref().map(|e| e.to_string_lossy().into_owned());
    let mut a: Vec<String> = Vec::new();
    // the seccomp program reaches bwrap on an fd that `sandbox-exec` opens right before exec
    if let (Some(exe), Some(profile)) = (&exe, helpers.seccomp.filter(|_| crate::seccomp::supported())) {
        a.extend([exe.clone(), "sandbox-exec".into(), "--seccomp".into(), profile.as_str().into(), "--".into()]);
    }
    a.extend([bwrap.to_string_lossy().into(), "--die-with-parent".into(), "--unshare-all".into()]);
    // `proxy`: the network only through the egress proxy (PLQ-551); `none` / `false`: none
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
    // the program itself (e.g. ~/.local/bin/claude) and its resolved target must be visible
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
    let bridge = match (&exe, &helpers.egress_socket) {
        (Some(exe), Some(sock)) if plan.egress.is_some() => {
            if let Some(parent) = Path::new(exe).parent() {
                ro_dirs.push(parent.to_path_buf());
            }
            Some((exe.clone(), sock.to_string_lossy().into_owned()))
        }
        _ => None,
    };
    let mut seen: Vec<PathBuf> = Vec::new();
    for r in ro_dirs {
        if !r.starts_with("/usr") && r.exists() && !seen.contains(&r) {
            let s = r.to_string_lossy().into_owned();
            a.extend(["--ro-bind".into(), s.clone(), s]);
            seen.push(r);
        }
    }
    let mut all_binds: Vec<&PathBuf> = vec![];
    all_binds.extend(binds.iter());
    all_binds.extend(plan.writable.iter());
    for b in all_binds {
        if b.exists() {
            let s = b.to_string_lossy().into_owned();
            a.extend(["--bind".into(), s.clone(), s]);
        }
    }
    if let Some((_, sock)) = &bridge {
        a.extend(["--bind".into(), sock.clone(), SANDBOX_EGRESS_SOCKET.into()]);
    }
    let c = cwd.to_string_lossy().into_owned();
    a.extend(["--bind".into(), c.clone(), c.clone(), "--chdir".into(), c, "--".into()]);
    if let Some((exe, _)) = bridge {
        a.extend([
            exe,
            "egress-bridge".into(),
            "--socket".into(),
            SANDBOX_EGRESS_SOCKET.into(),
            "--listen".into(),
            format!("127.0.0.1:{}", sandbox_proxy_port(plan)),
        ]);
        // PLQ-560: the session's own MCP servers on the host's loopback (`http://127.0.0.1:<port>`,
        // on NO_PROXY, so the client connects directly): the same address inside the sandbox's own
        // loopback, tunnelled through the proxy, which lets exactly this origin through
        for o in plan.mcp_origins.iter().filter(|o| o.is_no_proxy_loopback()) {
            for listen in bridge_listen_addrs(o) {
                a.extend(["--forward".into(), format!("{listen}={}", o.authority())]);
            }
        }
        a.push("--".into());
    }
    a.extend(argv.iter().cloned());
    a
}

/// Where the egress bridge listens inside the sandbox for a loopback MCP origin: the address the
/// client connects to (`localhost` may resolve to either loopback address).
fn bridge_listen_addrs(o: &crate::egress::McpOrigin) -> Vec<String> {
    match o.host.as_str() {
        "::1" => vec![format!("[::1]:{}", o.port)],
        "localhost" => vec![format!("127.0.0.1:{}", o.port), format!("[::1]:{}", o.port)],
        _ => vec![format!("127.0.0.1:{}", o.port)],
    }
}

/// `--ro-bind` / `--symlink` arguments for [`ETC_BINDS`] below `etc` (a parameter for tests).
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
        // the target must exist in the sandbox as well (/usr and /proc are there already)
        if let Ok(target) = std::fs::canonicalize(&p) {
            if !target.starts_with("/usr") && !target.starts_with("/proc") {
                let t = target.to_string_lossy().into_owned();
                a.extend(["--ro-bind".into(), t.clone(), t]);
            }
        }
    }
}

/// Apply uid switch, umask, no-new-privs and rlimits in the child before exec (unix).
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

#[cfg(unix)]
fn set_limits(l: &IsolationLimits) -> std::io::Result<()> {
    fn set(res: libc::c_int, v: u64) -> std::io::Result<()> {
        let lim = libc::rlimit { rlim_cur: v as libc::rlim_t, rlim_max: v as libc::rlim_t };
        // SAFETY: plain syscall with a valid pointer.
        if unsafe { libc::setrlimit(res as _, &lim) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }
    if let Some(mb) = l.memory_mb {
        set(libc::RLIMIT_AS as libc::c_int, mb.saturating_mul(1024 * 1024))?;
    }
    if let Some(n) = l.max_processes {
        set(libc::RLIMIT_NPROC as libc::c_int, n)?;
    }
    if let Some(n) = l.open_files {
        set(libc::RLIMIT_NOFILE as libc::c_int, n)?;
    }
    Ok(())
}

/// Give a run-as uid its directories (§9.3): each top dir gets owner `uid`, group `shared_gid`
/// and mode 2770; everything below it that belongs to the daemon's clients (`adopt_uids`, i.e.
/// files hive-server wrote: the user's Claude login, a fresh checkout) or already to `uid` is
/// handed over too: owner `uid`, group `shared_gid`, group bits = owner bits, no access for
/// others. Entries owned by anybody else (root, other sessions' uids) are left alone, symlinks
/// are never followed and the walk works on directory fds, so a session cannot redirect the
/// root daemon to files outside its tree.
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

/// Max directory depth handed over below a top dir (deeper trees keep their ownership).
#[cfg(unix)]
const HAND_OVER_MAX_DEPTH: usize = 64;

#[cfg(unix)]
#[allow(clippy::unnecessary_cast)] // st_mode is u16 on macOS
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
    let user_bits = (st.st_mode as u32 & 0o700) | 0o700; // dirs stay usable for their owner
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
        dir.iter().filter_map(|e| e.ok()).map(|e| e.file_name().to_owned()).filter(|n| n.as_bytes() != b"." && n.as_bytes() != b"..").collect();
    for name in names {
        let Ok(est) = fstatat(Some(fd), name.as_c_str(), AtFlags::AT_SYMLINK_NOFOLLOW) else { continue };
        if est.st_uid != uid && !adopt.contains(&est.st_uid) {
            continue;
        }
        let kind = SFlag::from_bits_truncate(est.st_mode & SFlag::S_IFMT.bits());
        if kind == SFlag::S_IFLNK {
            if est.st_uid != uid || est.st_gid != gid {
                let _ = fchownat(Some(fd), name.as_c_str(), Some(Uid::from_raw(uid)), Some(Gid::from_raw(gid)), AtFlags::AT_SYMLINK_NOFOLLOW);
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
            // re-check on the opened file (the entry may have been swapped since fstatat)
            if SFlag::from_bits_truncate(fst.st_mode & SFlag::S_IFMT.bits()) != SFlag::S_IFREG || (fst.st_uid != uid && !adopt.contains(&fst.st_uid)) {
                continue;
            }
            let user_bits = fst.st_mode as u32 & 0o700;
            let want = user_bits | (user_bits >> 3);
            if fst.st_uid != uid || fst.st_gid != gid {
                let _ = fchown(file.as_raw_fd(), Some(Uid::from_raw(uid)), Some(Gid::from_raw(gid)));
            }
            if (fst.st_mode as u32 & 0o7777) != want {
                let _ = fchmod(file.as_raw_fd(), Mode::from_bits_truncate(want as _));
            }
        }
        // fifos, sockets and devices are left alone
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// uid allocation (uids.json)
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Default, Serialize, Deserialize)]
struct UidFile {
    keys: BTreeMap<String, u32>,
}

/// Stable key → uid allocations from a range, persisted in `uids.json`.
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
        let mut s = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(uid) = s.keys.get(key) {
            return Ok(*uid);
        }
        let used: std::collections::HashSet<u32> = s.keys.values().copied().collect();
        let uid = (self.range[0]..=self.range[1])
            .find(|u| !used.contains(u))
            .ok_or_else(|| RpcError::limit(ErrorReason::UidRangeExhausted, "The user id pool is exhausted"))?;
        s.keys.insert(key.to_string(), uid);
        store::write_json_atomic(&self.path, &*s, 0o600).map_err(|e| RpcError::internal(e.to_string()))?;
        Ok(uid)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        // running as a separate uid exists only on unix; elsewhere the session keeps the daemon user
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
        // outside the workspace roots is fine for reading
        let p = plan(&caps, &cfg, Some(&o(vec![&d])), &[], true, |_| Ok(1)).unwrap();
        assert_eq!(p.readable, vec![data.clone()]);
        let argv = sandbox_argv(&p, Path::new("/tmp"), &[], &[], &["/usr/bin/env".into()], &Default::default(), &BTreeMap::new());
        assert!(argv.windows(3).any(|w| w == ["--ro-bind", d.as_str(), d.as_str()]), "{argv:?}");
        for bad in ["relative", "/", "/nonexistent/hive5"] {
            assert!(plan(&caps, &cfg, Some(&o(vec![bad])), &[], true, |_| Ok(1)).is_err(), "{bad}");
        }
        assert!(exposes_state(&data, &data.join("state")));
        assert!(exposes_state(&data, &data));
        assert!(!exposes_state(&data.join("other"), &data.join("state")));
    }

    #[test]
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
        // unchanged default: direct network, no proxy, bwrap keeps --share-net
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
        // proxy: defaults + extra entries; under bwrap no host network (PLQ-551)
        let p = run(with(policy(NetworkMode::Proxy, Some(vec!["Example.com", "*.internal.example"]), None))).unwrap();
        let allow = p.egress.clone().unwrap();
        assert!(allow.contains(&"api.anthropic.com".to_string()) || allow.contains(&"*.anthropic.com".to_string()));
        assert!(allow.contains(&"example.com".to_string()));
        assert!(allow.contains(&"*.internal.example".to_string()));
        assert!(p.network);
        assert!(!bwrap_argv(&p, Path::new("/tmp"), &[], &[], &["/usr/bin/env".into()], &Default::default()).contains(&"--share-net".to_string()));
        // with the helpers: seccomp in front of bwrap, the socket bound in and the bridge in front of the program
        let helpers = crate::sandbox::Helpers {
            exe: Some("/opt/hive5/hive5-core".into()),
            egress_socket: Some("/state/sessions/s_1/egress.sock".into()),
            seccomp: Some(crate::seccomp::Profile::Strict),
            ..Default::default()
        };
        let a = bwrap_argv(&p, Path::new("/tmp"), &[], &[], &["/usr/bin/env".into()], &helpers);
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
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
        // PLQ-560: loopback MCP origins are bridged at the same address inside the sandbox (the
        // proxy port moves when an origin needs 3128); other origins go through the proxy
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
        // duplicates collapse; bad origins, too many and a non-proxy mode are refused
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
        // the origins must belong to the session's own http MCP servers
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

        // direct sessions get the filter but neither the socket nor the bridge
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
        // wire forms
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
        // `auto` stays bubblewrap only (Seatbelt is asked for explicitly until checked on Macs)
        let p = plan(&mac, &cfg, Some(&o(SandboxMode::Auto, None)), &[], true, |_| Ok(1)).unwrap();
        assert_eq!((p.seatbelt.clone(), p.sandbox_name()), (None, "none"));
        // unavailable (Linux, Windows, a Mac without sandbox-exec)
        let none = Caps::default();
        let p = plan(&none, &cfg, Some(&o(SandboxMode::Seatbelt, None)), &[], true, |_| Ok(1)).unwrap();
        assert!(p.sandbox_unavailable && p.seatbelt.is_none());
        let e = plan(&none, &cfg, Some(&o(SandboxMode::Seatbelt, Some(true))), &[], true, |_| Ok(1)).unwrap_err();
        assert_eq!(e.reason, ErrorReason::IsolationUnavailable);
        // wire value
        let w: IsolationOptions = serde_json::from_value(serde_json::json!({"sandbox": "seatbelt"})).unwrap();
        assert_eq!(w.sandbox, Some(SandboxMode::Seatbelt));
        // session.json of an older daemon has no seatbelt fields
        let old: Plan = serde_json::from_value(
            serde_json::json!({"uid": null, "gid": null, "bwrap": null, "network": true, "writable": [], "limits": null, "sandboxUnavailable": false}),
        )
        .unwrap();
        assert_eq!((old.seatbelt, old.codex_own_sandbox), (None, false));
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
        // nothing to do for bwrap or no sandbox
        let mut b = Plan { bwrap: Some("/usr/bin/bwrap".into()), ..Default::default() };
        b.exempt_codex_from_seatbelt(&cfg, Some(&required)).unwrap();
        assert!(b.bwrap.is_some() && !b.codex_own_sandbox);
    }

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
        let helpers = crate::sandbox::Helpers {
            exe: Some("/Applications/Hive5.app/Contents/MacOS/hive5-core".into()),
            egress_port: Some(52011),
            state_dir: Some(state.clone()),
            keychain: true,
            ..Default::default()
        };
        let session_dir = state.join("sessions/s_1");
        let binds = vec![session_dir.clone(), h.join(".claude"), h.join(".claude.json")];
        let prog = h.join(".local/bin/claude");
        let spec = seatbelt_spec(&plan, &repo, &[], &binds, &[prog.to_string_lossy().into_owned()], &helpers, &env);
        for d in [PathBuf::from("/Users"), PathBuf::from("/Volumes"), h.clone(), state.clone()] {
            assert!(spec.deny_read.contains(&d), "{d:?} must be unreadable: {spec:?}");
        }
        for w in [repo.clone(), session_dir, h.join(".claude"), h.join(".claude.json"), canonical(tmp.path()), canonical(Path::new("/tmp"))] {
            assert!(spec.writable.contains(&w), "{w:?} must be writable: {spec:?}");
        }
        assert!(spec.read_only.contains(&h.join(".local/bin")));
        assert!(spec.read_only.contains(&PathBuf::from("/Applications/Hive5.app/Contents/MacOS")));
        assert!(!spec.writable.contains(&h) && !spec.read_only.contains(&h), "never the whole home");
        assert_eq!(spec.network, Network::Proxy(Some(52011)));
        assert_eq!(spec.keychain_home.as_deref(), Some(h.as_path()));
        // proxy without a running proxy: no network; direct and none as asked; no keychain for terminals
        let closed = seatbelt_spec(&plan, &repo, &[], &[], &[], &crate::sandbox::Helpers::default(), &env);
        assert_eq!((closed.network, closed.keychain_home), (Network::Proxy(None), None));
        let direct = Plan { egress: None, ..plan.clone() };
        assert_eq!(seatbelt_spec(&direct, &repo, &[], &[], &[], &helpers, &env).network, Network::Direct);
        let off = Plan { egress: None, network: false, ..plan.clone() };
        assert_eq!(seatbelt_spec(&off, &repo, &[], &[], &[], &helpers, &env).network, Network::None);
        // PLQ-560: loopback MCP origins on NO_PROXY become allowed ports; others go through the proxy
        let origin = |h: &str, p: u16| crate::egress::McpOrigin { host: h.into(), port: p };
        let mcp = Plan { mcp_origins: vec![origin("127.0.0.1", 8787), origin("hive.example-c.ts.net", 443), origin("localhost", 3000)], ..plan.clone() };
        assert_eq!(seatbelt_spec(&mcp, &repo, &[], &[], &[], &helpers, &env).mcp_ports, vec![8787, 3000]);
        assert!(seatbelt_spec(&mcp, &repo, &[], &[], &[], &crate::sandbox::Helpers::default(), &env).mcp_ports.is_empty(), "no proxy: nothing");

        // sandbox_argv: sandbox-exec in front, the program last; bwrap plans are unchanged
        let a = sandbox_argv(&plan, &repo, &[], &binds, &["/usr/bin/env".into()], &helpers, &env);
        assert_eq!(a[..2], ["/usr/bin/sandbox-exec".to_string(), "-p".to_string()]);
        assert!(a.contains(&format!("-DWRITE_0={}", h.join("Library/Application Support/hive5-core/sessions/s_1").display())));
        assert_eq!(a[a.len() - 2..], ["--".to_string(), "/usr/bin/env".to_string()]);
        let none = Plan::default();
        assert_eq!(sandbox_argv(&none, &repo, &[], &binds, &["/usr/bin/env".into()], &helpers, &env), vec!["/usr/bin/env".to_string()]);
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
        // a symlink out of /etc (systemd-resolved) keeps its target visible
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
        // the real argv never binds all of /etc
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
        // symlink targets are untouched
        assert_eq!(mode(&secret), 0o600);
        assert_eq!(mode(outside.path()) & 0o777, std::fs::metadata(outside.path()).unwrap().mode() & 0o777);
        assert_ne!(mode(outside.path()) & 0o2000, 0o2000);
        // a top dir that is itself a symlink is refused
        assert!(prepare_dirs_for_uid(&[&ws.join("dirlink")], uid, Some(gid), &[]).is_err());
        // files owned by somebody else (not in adopt list) are skipped: simulated with an empty
        // adopt list and a foreign uid; nothing must change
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
        // a bare name is looked up in PATH (on Windows also with its executable extension)
        assert_eq!(resolve_program("tool", Some(path_var)), Some(tool.clone()));
        assert!(resolve_program("tool", None).is_none());
        assert!(resolve_program("definitely-not-a-binary-xyz", Some(path_var)).is_none());
        // a path is checked as it is, without PATH
        assert_eq!(resolve_program(tool.to_str().unwrap(), None), Some(tool.clone()));
        assert!(resolve_program(bin.path().join("nope").to_str().unwrap(), None).is_none());
        #[cfg(unix)]
        {
            assert!(resolve_program("sh", Some("/usr/bin:/bin")).is_some());
            assert!(resolve_program("/bin/sh", None).is_some());
            // not executable: not a program
            let plain = bin.path().join("plain");
            std::fs::write(&plain, "").unwrap();
            assert!(resolve_program("plain", Some(path_var)).is_none());
        }
    }
}
