//! Per-session CPU, memory and pids limits through cgroups v2 (docs/HIVE5-CORE.md §9.5, PLQ-552).
//!
//! Two backends, probed once at startup (Linux only):
//! - **delegated**: the daemon runs in a cgroup it may manage (a systemd unit with `Delegate=yes`).
//!   It moves itself into the leaf `<base>/daemon`, enables the `cpu`, `memory` and `pids`
//!   controllers for its subtree and gives every session the child cgroup `<base>/hive5-<id>`;
//!   processes join it before `exec` (written to `cgroup.procs` in the forked child).
//! - **systemd_scope**: a daemon in a desktop / user session wraps every session process in
//!   `systemd-run --user --scope` with `MemoryMax`, `CPUQuota` and `TasksMax`.
//!
//! Otherwise (not Linux, no cgroup v2, no delegation, no user manager, run-as sessions without
//! delegation, or `mode: off`) sessions keep the rlimits of `isolation.rs` and report
//! `isolation.cgroup: "none"`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::types::{CgroupKind, IsolationLimits};

pub const CGROUP_ROOT: &str = "/sys/fs/cgroup";
/// Environment override of `isolation.cgroup.mode` (the runner unit sets `delegated`).
pub const ENV_MODE: &str = "HIVE5_CORE_CGROUP";
/// The leaf the daemon moves itself into (cgroup v2: no processes in an inner cgroup).
pub const DAEMON_LEAF: &str = "daemon";
/// Prefix of a session cgroup / scope unit.
pub const SESSION_PREFIX: &str = "hive5-";
/// The controllers the limits use.
pub const CONTROLLERS: [&str; 3] = ["cpu", "memory", "pids"];
/// `cpu.max` period (µs): 100 % of one CPU = a quota of 100 000 µs.
pub const CPU_PERIOD_US: u64 = 100_000;
/// Defaults when neither the config nor the request sets a limit.
pub const DEFAULT_MEMORY_PERCENT: u64 = 75;
pub const DEFAULT_CPU_PERCENT_PER_CPU: u64 = 80;
pub const DEFAULT_MAX_PROCESSES: u64 = 4096;
/// What `systemd-run --user` needs to find the user manager; removed again before the session
/// program starts (unless the session env already had it).
pub const BUS_ENV: [&str; 2] = ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"];
const MIB: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum CgroupMode {
    /// delegated subtree when systemd marked it (`trusted.delegate` / `user.delegate`), else
    /// `systemd-run --user --scope`, else none
    #[default]
    Auto,
    /// treat the daemon's own cgroup as delegated (the unit has `Delegate=yes`); falls back like auto
    Delegated,
    /// only `systemd-run --user --scope`
    Systemd,
    Off,
}

impl CgroupMode {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "auto" => Some(Self::Auto),
            "delegated" => Some(Self::Delegated),
            "systemd" | "systemd_scope" | "scope" => Some(Self::Systemd),
            "off" | "none" => Some(Self::Off),
            _ => None,
        }
    }
}

/// `config.json` → `isolation.cgroup`. A limit left out gets its default; `0` = no limit.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CgroupConfig {
    pub mode: CgroupMode,
    /// `memory.max` per session (default 75 % of the machine's memory)
    pub memory_mb: Option<u64>,
    /// `cpu.max` per session in percent of one CPU (default 80 % of all CPUs)
    pub cpu_percent: Option<u64>,
    /// `pids.max` per session (default 4096)
    pub max_processes: Option<u64>,
}

/// The machine's size, for the defaults.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Host {
    pub memory_bytes: u64,
    pub cpus: u64,
}

impl Host {
    pub fn detect() -> Self {
        let cpus = std::thread::available_parallelism().map(|n| n.get() as u64).unwrap_or(1);
        Self { memory_bytes: physical_memory(), cpus }
    }
}

#[cfg(unix)]
fn physical_memory() -> u64 {
    // SAFETY: sysconf has no preconditions.
    let (pages, size) = unsafe { (libc::sysconf(libc::_SC_PHYS_PAGES), libc::sysconf(libc::_SC_PAGESIZE)) };
    if pages > 0 && size > 0 {
        (pages as u64).saturating_mul(size as u64)
    } else {
        0
    }
}

#[cfg(not(unix))]
fn physical_memory() -> u64 {
    0
}

/// Effective limits of one session (`None` = no limit for that resource).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CgroupLimits {
    pub memory_bytes: Option<u64>,
    pub cpu_percent: Option<u64>,
    pub max_processes: Option<u64>,
}

/// What a spawn gets: the backend and the limits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CgroupPlan {
    pub kind: CgroupKind,
    pub limits: CgroupLimits,
}

/// Request limits win over the config, the config over the defaults; `0` = no limit. Limits of
/// controllers that are not available are dropped.
pub fn effective_limits(cfg: &CgroupConfig, req: Option<&IsolationLimits>, host: Host, controllers: &[String]) -> CgroupLimits {
    let has = |c: &str| controllers.iter().any(|x| x == c);
    let pick = |r: Option<u64>, c: Option<u64>, default: Option<u64>| match r.or(c) {
        Some(0) => None,
        Some(v) => Some(v),
        None => default,
    };
    let default_mem = (host.memory_bytes > 0).then(|| host.memory_bytes / 100 * DEFAULT_MEMORY_PERCENT);
    let memory_bytes = match req.and_then(|r| r.memory_mb).or(cfg.memory_mb) {
        Some(0) => None,
        Some(mb) => Some(mb.saturating_mul(MIB)),
        None => default_mem,
    };
    let cpu_percent = pick(req.and_then(|r| r.cpu_percent), cfg.cpu_percent, Some(host.cpus.max(1) * DEFAULT_CPU_PERCENT_PER_CPU));
    let max_processes = pick(req.and_then(|r| r.max_processes), cfg.max_processes, Some(DEFAULT_MAX_PROCESSES));
    CgroupLimits {
        memory_bytes: memory_bytes.filter(|_| has("memory")),
        cpu_percent: cpu_percent.filter(|_| has("cpu")),
        max_processes: max_processes.filter(|_| has("pids")),
    }
}

/// `memory.max` value.
pub fn memory_max(limits: &CgroupLimits) -> String {
    limits.memory_bytes.map(|b| b.to_string()).unwrap_or_else(|| "max".into())
}

/// `cpu.max` value (`<quota> <period>`).
pub fn cpu_max(limits: &CgroupLimits) -> String {
    match limits.cpu_percent {
        Some(p) => format!("{} {CPU_PERIOD_US}", (p.saturating_mul(CPU_PERIOD_US) / 100).max(1000)),
        None => format!("max {CPU_PERIOD_US}"),
    }
}

/// `pids.max` value.
pub fn pids_max(limits: &CgroupLimits) -> String {
    limits.max_processes.map(|n| n.to_string()).unwrap_or_else(|| "max".into())
}

/// `systemd-run` properties of the limits.
pub fn scope_properties(limits: &CgroupLimits) -> Vec<String> {
    let mut p = Vec::new();
    if let Some(b) = limits.memory_bytes {
        p.push(format!("MemoryMax={b}"));
    }
    if let Some(c) = limits.cpu_percent {
        p.push(format!("CPUQuota={c}%"));
    }
    if let Some(n) = limits.max_processes {
        p.push(format!("TasksMax={n}"));
    }
    p
}

/// A session id is used as a path component and in a unit name: only `[A-Za-z0-9_-]`.
pub fn valid_session_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// `<base>/hive5-<session id>`.
pub fn session_cgroup(base: &Path, session_id: &str) -> PathBuf {
    base.join(format!("{SESSION_PREFIX}{session_id}"))
}

/// The path of the unified (v2) hierarchy in `/proc/self/cgroup` (`0::/system.slice/x.service`).
pub fn parse_proc_cgroup(text: &str) -> Option<String> {
    text.lines().find_map(|l| l.strip_prefix("0::")).map(|p| p.trim().to_string()).filter(|p| p.starts_with('/'))
}

/// `systemd-run --user --scope … -- [env -u …] argv`.
pub fn scope_argv(systemd_run: &Path, env_bin: &Path, unit: &str, limits: &CgroupLimits, strip: &[&str], argv: &[String]) -> Vec<String> {
    let mut a: Vec<String> = vec![
        systemd_run.to_string_lossy().into_owned(),
        "--user".into(),
        "--scope".into(),
        "--quiet".into(),
        "--collect".into(),
        format!("--unit={unit}"),
        "--description=Hive5 session".into(),
    ];
    for p in scope_properties(limits) {
        a.extend(["-p".into(), p]);
    }
    a.push("--".into());
    if !strip.is_empty() {
        a.push(env_bin.to_string_lossy().into_owned());
        for s in strip {
            a.extend(["-u".into(), (*s).to_string()]);
        }
    }
    a.extend(argv.iter().cloned());
    a
}

#[derive(Debug, Clone, Default)]
pub enum Backend {
    #[default]
    Unavailable,
    Delegated {
        base: PathBuf,
    },
    SystemdScope {
        systemd_run: PathBuf,
        systemctl: Option<PathBuf>,
        env_bin: PathBuf,
        /// `XDG_RUNTIME_DIR` / `DBUS_SESSION_BUS_ADDRESS` of the daemon
        bus_env: Vec<(String, String)>,
    },
}

/// What a spawn needs: maybe a wrapped argv, extra env and the `cgroup.procs` file to join.
#[derive(Debug, Clone, Default)]
pub struct Prepared {
    pub argv: Vec<String>,
    pub env: Vec<(String, String)>,
    pub procs: Option<PathBuf>,
}

/// The probed cgroup support (part of `Caps`).
#[derive(Debug, Clone, Default)]
pub struct Cgroups {
    pub backend: Backend,
    /// controllers usable for session limits (subset of [`CONTROLLERS`])
    pub controllers: Vec<String>,
    /// why cgroup limits are unavailable (None when a backend works)
    pub reason: Option<String>,
    pub host: Host,
    pub config: CgroupConfig,
}

static SCOPE_SEQ: AtomicU64 = AtomicU64::new(0);

impl Cgroups {
    pub fn kind(&self) -> CgroupKind {
        match self.backend {
            Backend::Unavailable => CgroupKind::None,
            Backend::Delegated { .. } => CgroupKind::Delegated,
            Backend::SystemdScope { .. } => CgroupKind::SystemdScope,
        }
    }

    /// Whether a missing cgroup is worth a notice in the session (Linux, not switched off).
    pub fn expected(&self) -> bool {
        cfg!(target_os = "linux") && self.config.mode != CgroupMode::Off
    }

    /// The cgroup plan of a spawn (`uid` = run-as uid: only the delegated backend can place a
    /// process of another uid, `systemd-run --user` runs as the session's own user manager).
    pub fn plan(&self, req: Option<&IsolationLimits>, uid: Option<u32>) -> Option<CgroupPlan> {
        match &self.backend {
            Backend::Unavailable => None,
            Backend::SystemdScope { .. } if uid.is_some() => None,
            _ => Some(CgroupPlan { kind: self.kind(), limits: effective_limits(&self.config, req, self.host, &self.controllers) }),
        }
    }

    /// Prepare a spawn of `argv` for `session_id`: create / update the session cgroup (delegated)
    /// or wrap the argv in a scope (systemd). `child_env` is the session's environment.
    pub fn prepare(&self, plan: Option<&CgroupPlan>, session_id: &str, argv: Vec<String>, child_env: &BTreeMap<String, String>) -> RpcResult<Prepared> {
        let Some(plan) = plan else { return Ok(Prepared { argv, ..Default::default() }) };
        if !valid_session_id(session_id) {
            return Err(RpcError::internal("invalid session id for a cgroup"));
        }
        match &self.backend {
            Backend::Unavailable => Ok(Prepared { argv, ..Default::default() }),
            Backend::Delegated { base } => {
                let dir = session_cgroup(base, session_id);
                write_session_limits(&dir, &plan.limits, &self.controllers).map_err(|e| {
                    RpcError::spawn_failed(ErrorReason::IsolationUnavailable, format!("Cannot prepare the session cgroup {}: {e}", dir.display()))
                })?;
                Ok(Prepared { argv, env: vec![], procs: Some(dir.join("cgroup.procs")) })
            }
            Backend::SystemdScope { systemd_run, env_bin, bus_env, .. } => {
                let unit = format!("{SESSION_PREFIX}{session_id}-{}.scope", SCOPE_SEQ.fetch_add(1, Ordering::Relaxed));
                let strip: Vec<&str> = bus_env.iter().map(|(k, _)| k.as_str()).filter(|k| !child_env.contains_key(*k)).collect();
                let env: Vec<(String, String)> = bus_env.iter().filter(|(k, _)| !child_env.contains_key(k)).cloned().collect();
                Ok(Prepared { argv: scope_argv(systemd_run, env_bin, &unit, &plan.limits, &strip, &argv), env, procs: None })
            }
        }
    }

    /// The session ended: kill what is left in its cgroup / scopes and remove them (background).
    pub fn release(&self, session_id: &str) {
        if !valid_session_id(session_id) {
            return;
        }
        match &self.backend {
            Backend::Unavailable => {}
            Backend::Delegated { base } => {
                let dir = session_cgroup(base, session_id);
                if !dir.exists() {
                    return;
                }
                let _ = std::thread::Builder::new().name("hive-cgroup-rm".into()).spawn(move || remove_cgroup(&dir));
            }
            Backend::SystemdScope { systemctl: Some(systemctl), bus_env, .. } => {
                let mut cmd = std::process::Command::new(systemctl);
                cmd.args(["--user", "stop", "--no-block", "--quiet"])
                    .arg(format!("{SESSION_PREFIX}{session_id}-*.scope"))
                    .env_clear()
                    .envs(bus_env.iter().cloned())
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null());
                if let Ok(mut child) = cmd.spawn() {
                    let _ = std::thread::Builder::new().name("hive-scope-stop".into()).spawn(move || {
                        let _ = child.wait();
                    });
                }
            }
            Backend::SystemdScope { systemctl: None, .. } => {}
        }
    }

    /// Terminals (portable-pty has no pre-exec hook) join after the spawn.
    pub fn join_pid(procs: &Path, pid: u32) -> std::io::Result<()> {
        std::fs::write(procs, pid.to_string())
    }
}

/// Create (or update) a session cgroup with its limits.
pub fn write_session_limits(dir: &Path, limits: &CgroupLimits, controllers: &[String]) -> std::io::Result<()> {
    match std::fs::create_dir(dir) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    let has = |c: &str| controllers.iter().any(|x| x == c);
    if has("memory") {
        std::fs::write(dir.join("memory.max"), memory_max(limits))?;
    }
    if has("cpu") {
        std::fs::write(dir.join("cpu.max"), cpu_max(limits))?;
    }
    if has("pids") {
        std::fs::write(dir.join("pids.max"), pids_max(limits))?;
    }
    Ok(())
}

/// Kill every process in `dir` and remove it (retries while the kernel reaps them).
fn remove_cgroup(dir: &Path) {
    let kill_file = dir.join("cgroup.kill");
    for attempt in 0..80 {
        if std::fs::remove_dir(dir).is_ok() || !dir.exists() {
            return;
        }
        if attempt % 10 == 0 {
            if kill_file.exists() {
                let _ = std::fs::write(&kill_file, "1");
            } else {
                kill_listed(&dir.join("cgroup.procs"));
            }
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    tracing::warn!(cgroup = %dir.display(), "session cgroup could not be removed (processes left?)");
}

#[cfg(unix)]
fn kill_listed(procs: &Path) {
    for pid in std::fs::read_to_string(procs).unwrap_or_default().lines().filter_map(|l| l.trim().parse::<i32>().ok()) {
        let _ = nix::sys::signal::kill(nix::unistd::Pid::from_raw(pid), nix::sys::signal::Signal::SIGKILL);
    }
}

#[cfg(not(unix))]
fn kill_listed(_procs: &Path) {}

/// Join the cgroup in the forked child, before the uid switch and `exec` (only async-signal-safe
/// calls: open, write, close). Register it before `isolation::apply_pre_exec`.
#[cfg(unix)]
pub fn join_pre_exec(cmd: &mut tokio::process::Command, procs: Option<&Path>) {
    use std::os::unix::ffi::OsStrExt;
    let Some(procs) = procs else { return };
    let Ok(path) = std::ffi::CString::new(procs.as_os_str().as_bytes()) else { return };
    // SAFETY: only async-signal-safe libc calls between fork and exec; `path` is moved in.
    unsafe {
        cmd.pre_exec(move || {
            let fd = libc::open(path.as_ptr(), libc::O_WRONLY | libc::O_CLOEXEC);
            if fd < 0 {
                return Err(std::io::Error::last_os_error());
            }
            // "0" = the writing process itself
            let n = libc::write(fd, b"0".as_ptr().cast(), 1);
            let err = std::io::Error::last_os_error();
            libc::close(fd);
            if n != 1 {
                return Err(err);
            }
            Ok(())
        });
    }
}

// ---------------------------------------------------------------------------------------------
// Probing (startup)
// ---------------------------------------------------------------------------------------------

/// Probe the cgroup support once at startup. With a delegated subtree this moves the daemon into
/// `<base>/daemon` and enables the controllers for the subtree.
pub fn probe(cfg: &CgroupConfig, daemon_env: &std::collections::HashMap<String, String>) -> Cgroups {
    let mut config = cfg.clone();
    if let Some(m) = daemon_env.get(ENV_MODE).and_then(|v| CgroupMode::parse(v)) {
        config.mode = m;
    }
    let host = Host::detect();
    let mut out = Cgroups { host, config: config.clone(), ..Default::default() };
    match probe_backend(&config, daemon_env) {
        Ok((backend, controllers)) => {
            tracing::info!(backend = ?out_kind(&backend), controllers = ?controllers, "cgroup v2 limits per session");
            out.backend = backend;
            out.controllers = controllers;
        }
        Err(reason) => {
            if cfg!(target_os = "linux") && config.mode != CgroupMode::Off {
                tracing::warn!(%reason, "cgroup limits are not available; sessions only get rlimits");
            }
            out.reason = Some(reason);
        }
    }
    out
}

fn out_kind(b: &Backend) -> CgroupKind {
    Cgroups { backend: b.clone(), ..Default::default() }.kind()
}

#[cfg(not(target_os = "linux"))]
fn probe_backend(_cfg: &CgroupConfig, _env: &std::collections::HashMap<String, String>) -> Result<(Backend, Vec<String>), String> {
    Err("cgroup limits exist on Linux only".into())
}

#[cfg(target_os = "linux")]
fn probe_backend(cfg: &CgroupConfig, env: &std::collections::HashMap<String, String>) -> Result<(Backend, Vec<String>), String> {
    if cfg.mode == CgroupMode::Off {
        return Err("switched off (isolation.cgroup.mode = off)".into());
    }
    let root = Path::new(CGROUP_ROOT);
    if !root.join("cgroup.controllers").exists() {
        return Err(format!("cgroup v2 is not mounted at {CGROUP_ROOT}"));
    }
    let mut reasons: Vec<String> = Vec::new();
    if matches!(cfg.mode, CgroupMode::Auto | CgroupMode::Delegated) {
        match own_cgroup() {
            Some(rel) if rel != "/" => {
                let base = root.join(rel.trim_start_matches('/'));
                if cfg.mode == CgroupMode::Delegated || is_delegated(&base) {
                    match setup_delegated(&base) {
                        Ok(controllers) => return Ok((Backend::Delegated { base }, controllers)),
                        Err(e) => reasons.push(format!("the delegated cgroup {} is not usable: {e}", base.display())),
                    }
                } else {
                    reasons.push("the daemon's cgroup is not delegated (systemd Delegate=yes)".into());
                }
            }
            _ => reasons.push("the daemon runs in the root cgroup".into()),
        }
    }
    if matches!(cfg.mode, CgroupMode::Auto | CgroupMode::Delegated | CgroupMode::Systemd) {
        match probe_scope(env) {
            Ok(r) => return Ok(r),
            Err(e) => reasons.push(e),
        }
    }
    Err(reasons.join("; "))
}

#[cfg(target_os = "linux")]
fn own_cgroup() -> Option<String> {
    parse_proc_cgroup(&std::fs::read_to_string("/proc/self/cgroup").ok()?)
}

/// systemd marks a delegated cgroup with the `trusted.delegate` (and, newer, `user.delegate`)
/// extended attribute.
#[cfg(target_os = "linux")]
fn is_delegated(dir: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(path) = std::ffi::CString::new(dir.as_os_str().as_bytes()) else { return false };
    ["trusted.delegate", "user.delegate"].iter().any(|name| {
        let Ok(name) = std::ffi::CString::new(*name) else { return false };
        let mut buf = [0u8; 8];
        // SAFETY: valid NUL-terminated strings and a buffer of the given length.
        let n = unsafe { libc::getxattr(path.as_ptr(), name.as_ptr(), buf.as_mut_ptr().cast(), buf.len()) };
        n > 0 && buf.first() == Some(&b'1')
    })
}

#[cfg(target_os = "linux")]
fn usable(list: &str) -> Vec<String> {
    list.split_whitespace().filter(|c| CONTROLLERS.contains(c)).map(str::to_string).collect()
}

/// Move every process of `base` into `<base>/daemon`, enable the controllers for the subtree,
/// check them on a throwaway child and remove stale (empty) session cgroups.
#[cfg(target_os = "linux")]
fn setup_delegated(base: &Path) -> Result<Vec<String>, String> {
    let leaf = base.join(DAEMON_LEAF);
    match std::fs::create_dir(&leaf) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(format!("mkdir {}: {e}", leaf.display())),
    }
    let procs = std::fs::read_to_string(base.join("cgroup.procs")).map_err(|e| format!("read cgroup.procs: {e}"))?;
    for pid in procs.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if let Err(e) = std::fs::write(leaf.join("cgroup.procs"), pid) {
            // a process that exited meanwhile is fine
            if e.raw_os_error() != Some(libc::ESRCH) {
                return Err(format!("move pid {pid} into {}: {e}", leaf.display()));
            }
        }
    }
    let available = usable(&std::fs::read_to_string(base.join("cgroup.controllers")).unwrap_or_default());
    for c in &available {
        let _ = std::fs::write(base.join("cgroup.subtree_control"), format!("+{c}"));
    }
    // what a session cgroup really gets
    let probe = base.join(format!("{SESSION_PREFIX}probe-{}", std::process::id()));
    let _ = std::fs::remove_dir(&probe);
    std::fs::create_dir(&probe).map_err(|e| format!("mkdir {}: {e}", probe.display()))?;
    let controllers = usable(&std::fs::read_to_string(probe.join("cgroup.controllers")).unwrap_or_default());
    let _ = std::fs::remove_dir(&probe);
    if controllers.is_empty() {
        return Err("none of the cpu, memory and pids controllers is delegated".into());
    }
    // sessions of an earlier run (empty ones; a unit restart starts with a fresh cgroup anyway)
    if let Ok(entries) = std::fs::read_dir(base) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with(SESSION_PREFIX) && e.path().is_dir() {
                let _ = std::fs::remove_dir(e.path());
            }
        }
    }
    Ok(controllers)
}

/// `systemd-run --user --scope` works and which controllers a scope gets.
#[cfg(target_os = "linux")]
fn probe_scope(env: &std::collections::HashMap<String, String>) -> Result<(Backend, Vec<String>), String> {
    if nix::unistd::geteuid().is_root() {
        return Err("systemd-run --user is not used by a root daemon".into());
    }
    let path = env.get("PATH").map(String::as_str).unwrap_or("/usr/bin:/bin");
    let find = |p: &str| crate::isolation::resolve_program(p, Some(path));
    let systemd_run = find("systemd-run").ok_or("systemd-run is not installed")?;
    let env_bin = find("env").ok_or("env is not installed")?;
    let cat = find("cat").ok_or("cat is not installed")?;
    let uid = nix::unistd::geteuid().as_raw();
    let bus_env = user_bus_env(env, uid, |p| p.exists())
        .ok_or_else(|| format!("no user session bus (XDG_RUNTIME_DIR / DBUS_SESSION_BUS_ADDRESS not set and no /run/user/{uid}/bus)"))?;
    let mut cmd = std::process::Command::new(&systemd_run);
    cmd.args(["--user", "--scope", "--quiet", "--collect", "-p", "TasksMax=64", "--"])
        .arg(&cat)
        .arg("/proc/self/cgroup")
        .env_clear()
        .env("PATH", path)
        .envs(bus_env.iter().cloned());
    let out = run_with_timeout(cmd, Duration::from_secs(5)).ok_or("systemd-run --user --scope does not work here")?;
    let rel = parse_proc_cgroup(&out).ok_or("systemd-run --user --scope does not report a cgroup")?;
    let parent = Path::new(CGROUP_ROOT).join(rel.trim_start_matches('/'));
    let parent = parent.parent().unwrap_or(Path::new(CGROUP_ROOT));
    // what the slice may hand to its children (systemd enables a controller there on demand)
    let controllers = usable(&std::fs::read_to_string(parent.join("cgroup.controllers")).unwrap_or_default());
    if controllers.is_empty() {
        return Err("the user manager does not delegate the cpu, memory or pids controller".into());
    }
    let systemctl = find("systemctl");
    Ok((Backend::SystemdScope { systemd_run, systemctl, env_bin, bus_env }, controllers))
}

/// The variables `systemd-run --user` needs to reach the user manager: the daemon's own
/// `XDG_RUNTIME_DIR` / `DBUS_SESSION_BUS_ADDRESS`, else the standard bus socket
/// `/run/user/<uid>/bus` when it exists (a daemon started without a login environment, e.g. from
/// a service manager or `su`, still has a user manager when the user is logged in or lingering).
pub fn user_bus_env(env: &std::collections::HashMap<String, String>, uid: u32, exists: impl Fn(&Path) -> bool) -> Option<Vec<(String, String)>> {
    let from_env: Vec<(String, String)> = BUS_ENV.iter().filter_map(|k| env.get(*k).filter(|v| !v.is_empty()).map(|v| (k.to_string(), v.clone()))).collect();
    if !from_env.is_empty() {
        return Some(from_env);
    }
    let runtime = PathBuf::from(format!("/run/user/{uid}"));
    exists(&runtime.join("bus")).then(|| {
        vec![
            ("XDG_RUNTIME_DIR".to_string(), runtime.to_string_lossy().into_owned()),
            ("DBUS_SESSION_BUS_ADDRESS".to_string(), format!("unix:path={}/bus", runtime.display())),
        ]
    })
}

/// stdout of a successful run, or None (failed, or still running after `timeout`: killed).
#[cfg(target_os = "linux")]
fn run_with_timeout(mut cmd: std::process::Command, timeout: Duration) -> Option<String> {
    use std::io::Read;
    let mut child = cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn().ok()?;
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut s = String::new();
                child.stdout.take()?.read_to_string(&mut s).ok()?;
                return status.success().then_some(s);
            }
            Ok(None) if started.elapsed() < timeout => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all() -> Vec<String> {
        CONTROLLERS.iter().map(|c| c.to_string()).collect()
    }

    const HOST: Host = Host { memory_bytes: 16 * 1024 * MIB, cpus: 8 };

    #[test]
    fn defaults_follow_the_machine() {
        let l = effective_limits(&CgroupConfig::default(), None, HOST, &all());
        assert_eq!(l.memory_bytes, Some(16 * 1024 * MIB / 100 * 75));
        assert_eq!(l.cpu_percent, Some(640));
        assert_eq!(l.max_processes, Some(4096));
    }

    #[test]
    fn request_beats_config_and_zero_means_no_limit() {
        let cfg = CgroupConfig { memory_mb: Some(2048), cpu_percent: Some(200), max_processes: Some(0), ..Default::default() };
        let l = effective_limits(&cfg, None, HOST, &all());
        assert_eq!(l, CgroupLimits { memory_bytes: Some(2048 * MIB), cpu_percent: Some(200), max_processes: None });
        let req = IsolationLimits { memory_mb: Some(0), max_processes: Some(100), cpu_percent: Some(50), open_files: None };
        let l = effective_limits(&cfg, Some(&req), HOST, &all());
        assert_eq!(l, CgroupLimits { memory_bytes: None, cpu_percent: Some(50), max_processes: Some(100) });
    }

    #[test]
    fn unavailable_controllers_are_dropped() {
        let l = effective_limits(&CgroupConfig::default(), None, HOST, &["memory".to_string()]);
        assert!(l.memory_bytes.is_some());
        assert_eq!((l.cpu_percent, l.max_processes), (None, None));
        let unknown = effective_limits(&CgroupConfig::default(), None, Host { memory_bytes: 0, cpus: 1 }, &all());
        assert_eq!(unknown.memory_bytes, None);
        assert_eq!(unknown.cpu_percent, Some(80));
    }

    #[test]
    fn interface_file_values() {
        let l = CgroupLimits { memory_bytes: Some(512 * MIB), cpu_percent: Some(150), max_processes: Some(64) };
        assert_eq!(memory_max(&l), "536870912");
        assert_eq!(cpu_max(&l), "150000 100000");
        assert_eq!(pids_max(&l), "64");
        let none = CgroupLimits::default();
        assert_eq!((memory_max(&none), cpu_max(&none), pids_max(&none)), ("max".into(), "max 100000".into(), "max".into()));
        // tiny quotas are raised to the kernel's 1 ms minimum
        assert_eq!(cpu_max(&CgroupLimits { cpu_percent: Some(0), ..none }), "1000 100000");
    }

    #[test]
    fn paths_and_proc_cgroup() {
        assert_eq!(
            session_cgroup(Path::new("/sys/fs/cgroup/system.slice/hive5-runner.service"), "s_1"),
            PathBuf::from("/sys/fs/cgroup/system.slice/hive5-runner.service/hive5-s_1")
        );
        assert_eq!(parse_proc_cgroup("0::/system.slice/hive5-runner.service\n").as_deref(), Some("/system.slice/hive5-runner.service"));
        assert_eq!(parse_proc_cgroup("12:pids:/x\n0::/\n").as_deref(), Some("/"));
        assert_eq!(parse_proc_cgroup("12:pids:/x\n"), None);
        assert!(valid_session_id("s_0b7c-AF"));
        assert!(!valid_session_id("../x") && !valid_session_id("") && !valid_session_id("a b"));
        assert_eq!(CgroupMode::parse(" Delegated "), Some(CgroupMode::Delegated));
        assert_eq!(CgroupMode::parse("nope"), None);
    }

    #[test]
    fn scope_wraps_the_argv() {
        let l = CgroupLimits { memory_bytes: Some(MIB), cpu_percent: Some(200), max_processes: None };
        let argv = vec!["/usr/bin/bwrap".to_string(), "--".into(), "claude".into()];
        let a = scope_argv(Path::new("/usr/bin/systemd-run"), Path::new("/usr/bin/env"), "hive5-s_1-0.scope", &l, &["XDG_RUNTIME_DIR"], &argv);
        assert_eq!(
            a,
            [
                "/usr/bin/systemd-run",
                "--user",
                "--scope",
                "--quiet",
                "--collect",
                "--unit=hive5-s_1-0.scope",
                "--description=Hive5 session",
                "-p",
                "MemoryMax=1048576",
                "-p",
                "CPUQuota=200%",
                "--",
                "/usr/bin/env",
                "-u",
                "XDG_RUNTIME_DIR",
                "/usr/bin/bwrap",
                "--",
                "claude"
            ]
        );
        let plain = scope_argv(Path::new("/usr/bin/systemd-run"), Path::new("/usr/bin/env"), "u.scope", &CgroupLimits::default(), &[], &argv);
        assert_eq!(&plain[plain.len() - 4..], ["--", "/usr/bin/bwrap", "--", "claude"]);
    }

    #[test]
    fn plan_and_prepare_per_backend() {
        let mut c = Cgroups { controllers: all(), host: HOST, ..Default::default() };
        assert_eq!(c.plan(None, None), None);
        c.backend = Backend::SystemdScope {
            systemd_run: "/usr/bin/systemd-run".into(),
            systemctl: None,
            env_bin: "/usr/bin/env".into(),
            bus_env: vec![("XDG_RUNTIME_DIR".into(), "/run/user/1000".into()), ("DBUS_SESSION_BUS_ADDRESS".into(), "unix:path=/x".into())],
        };
        // run-as sessions cannot use the user manager of the daemon
        assert_eq!(c.plan(None, Some(20000)), None);
        let plan = c.plan(None, None).unwrap();
        assert_eq!(plan.kind, CgroupKind::SystemdScope);
        let env = BTreeMap::from([("DBUS_SESSION_BUS_ADDRESS".to_string(), "unix:path=/x".to_string())]);
        let p = c.prepare(Some(&plan), "s_1", vec!["claude".into()], &env).unwrap();
        assert_eq!(p.env, vec![("XDG_RUNTIME_DIR".to_string(), "/run/user/1000".to_string())]);
        assert!(p.argv.windows(3).any(|w| w == ["/usr/bin/env", "-u", "XDG_RUNTIME_DIR"]));
        assert!(!p.argv.iter().any(|a| a == "DBUS_SESSION_BUS_ADDRESS"));
        assert!(p.argv.iter().any(|a| a.starts_with("--unit=hive5-s_1-") && a.ends_with(".scope")));
        assert!(c.prepare(Some(&plan), "../etc", vec!["claude".into()], &env).is_err());

        // delegated: a session cgroup with the limits, in a fake hierarchy
        let dir = tempfile::tempdir().unwrap();
        c.backend = Backend::Delegated { base: dir.path().to_path_buf() };
        let plan =
            c.plan(Some(&IsolationLimits { memory_mb: Some(256), max_processes: Some(32), cpu_percent: Some(50), open_files: None }), Some(20000)).unwrap();
        assert_eq!(plan.kind, CgroupKind::Delegated);
        let p = c.prepare(Some(&plan), "s_2", vec!["claude".into()], &BTreeMap::new()).unwrap();
        let cg = dir.path().join("hive5-s_2");
        assert_eq!(p.procs.as_deref(), Some(cg.join("cgroup.procs").as_path()));
        assert_eq!(p.argv, ["claude"]);
        assert_eq!(std::fs::read_to_string(cg.join("memory.max")).unwrap(), (256 * MIB).to_string());
        assert_eq!(std::fs::read_to_string(cg.join("cpu.max")).unwrap(), "50000 100000");
        assert_eq!(std::fs::read_to_string(cg.join("pids.max")).unwrap(), "32");
        // a respawn rewrites the limits of the existing cgroup
        c.prepare(Some(&CgroupPlan { kind: CgroupKind::Delegated, limits: CgroupLimits::default() }), "s_2", vec![], &BTreeMap::new()).unwrap();
        assert_eq!(std::fs::read_to_string(cg.join("memory.max")).unwrap(), "max");
    }

    #[test]
    fn user_bus_from_env_or_the_standard_socket() {
        let mut env = std::collections::HashMap::new();
        assert_eq!(user_bus_env(&env, 1000, |_| false), None);
        assert_eq!(
            user_bus_env(&env, 1000, |p| p == Path::new("/run/user/1000/bus")).unwrap(),
            vec![
                ("XDG_RUNTIME_DIR".to_string(), "/run/user/1000".to_string()),
                ("DBUS_SESSION_BUS_ADDRESS".to_string(), "unix:path=/run/user/1000/bus".to_string())
            ]
        );
        env.insert("XDG_RUNTIME_DIR".to_string(), "/run/user/42".to_string());
        env.insert("DBUS_SESSION_BUS_ADDRESS".to_string(), String::new());
        assert_eq!(user_bus_env(&env, 1000, |_| true).unwrap(), vec![("XDG_RUNTIME_DIR".to_string(), "/run/user/42".to_string())]);
    }

    #[test]
    fn config_parses() {
        let c: CgroupConfig = serde_json::from_str(r#"{"mode":"delegated","memoryMb":4096,"cpuPercent":200}"#).unwrap();
        assert_eq!(c.mode, CgroupMode::Delegated);
        assert_eq!(c.memory_mb, Some(4096));
        assert_eq!(c.max_processes, None);
        assert_eq!(CgroupConfig::default().mode, CgroupMode::Auto);
    }
}
