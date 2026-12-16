use std::fs::File;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::json;

use crate::config::Config;
use crate::daemon::{Daemon, DaemonOptions};
use crate::paths::Paths;
use crate::store;
use crate::types::{PROTOCOL_VERSION, VERSION};

pub struct DaemonArgs {
    pub paths: Paths,
    pub config: Option<PathBuf>,
    pub foreground: bool,
    pub runner: bool,
    pub allow_uids: Vec<u32>,
    pub workspace_roots: Vec<PathBuf>,
}

pub mod exit {
    pub const OK: i32 = 0;
    pub const RUNTIME: i32 = 1;
    pub const USAGE: i32 = 2;
    pub const UNREACHABLE: i32 = 3;
    pub const UNAUTHORIZED: i32 = 4;
}

pub fn version_ge(a: &str, b: &str) -> bool {
    let parse = |s: &str| s.split(['.', '-']).take(3).map(|p| p.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    parse(a) >= parse(b)
}

fn load_config(args: &DaemonArgs) -> anyhow::Result<Config> {
    let path = args
        .config
        .clone()
        .or_else(|| std::env::var("HIVE5_CORE_CONFIG").ok().filter(|s| !s.is_empty()).map(PathBuf::from))
        .unwrap_or_else(|| args.paths.config_json());
    let mut cfg = Config::load(&path)?;
    cfg.allow_uids.extend(args.allow_uids.iter().copied());
    cfg.workspace_roots.extend(args.workspace_roots.iter().cloned());
    Ok(cfg)
}

#[cfg(unix)]
fn try_lock(file: &File) -> bool {
    use std::os::fd::AsRawFd;
    // SAFETY: plain flock on an owned fd.
    unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) == 0 }
}

#[cfg(not(unix))]
fn try_lock(file: &File) -> bool {
    file.try_lock().is_ok()
}

#[cfg(unix)]
type Ready = std::os::fd::OwnedFd;
#[cfg(not(unix))]
type Ready = std::convert::Infallible;

fn open_lock(paths: &Paths) -> anyhow::Result<File> {
    Ok(store::open_append(&paths.lock_file(), 0o600)?)
}

pub fn init_tracing(to_file: Option<PathBuf>) {
    use tracing_subscriber::EnvFilter;
    let filter = EnvFilter::try_from_env("HIVE5_CORE_LOG").unwrap_or_else(|_| EnvFilter::new("info"));
    let builder = tracing_subscriber::fmt().with_env_filter(filter).with_target(false);
    match to_file.and_then(|p| store::open_append(&p, 0o600).ok()) {
        Some(f) => {
            let _ = builder.with_ansi(false).with_writer(Mutex(std::sync::Mutex::new(f))).try_init();
        }
        None => {
            let _ = builder.with_writer(std::io::stderr).try_init();
        }
    }
}

struct Mutex(std::sync::Mutex<File>);

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Mutex {
    type Writer = LockedFile<'a>;
    fn make_writer(&'a self) -> Self::Writer {
        LockedFile(self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner))
    }
}

struct LockedFile<'a>(std::sync::MutexGuard<'a, File>);

impl std::io::Write for LockedFile<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.write(buf)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}

pub fn run_daemon(args: DaemonArgs) -> i32 {
    if let Err(e) = store::ensure_private_dir(&args.paths.state) {
        eprintln!("hive5-core: cannot create the state directory {}: {e}", args.paths.state.display());
        return exit::RUNTIME;
    }
    #[cfg(unix)]
    if let Err(e) = crate::paths::check_socket_path(&args.paths.socket) {
        eprintln!("hive5-core: {e}");
        return exit::USAGE;
    }
    let cfg = match load_config(&args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("hive5-core: {e:#}");
            return exit::USAGE;
        }
    };
    let lock = match open_lock(&args.paths) {
        Ok(f) => f,
        Err(e) => {
            eprintln!("hive5-core: {e}");
            return exit::RUNTIME;
        }
    };
    if !try_lock(&lock) {
        match take_over(&args.paths, &lock) {
            TakeOver::AlreadyRunning(socket) => {
                println!("{socket}");
                return exit::OK;
            }
            TakeOver::Acquired => {}
            TakeOver::Failed(e) => {
                eprintln!("hive5-core: {e}");
                return exit::UNREACHABLE;
            }
        }
    }
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut ready_fd: Option<Ready> = None;
    if !args.foreground {
        #[cfg(unix)]
        match daemonize(&args.paths) {
            Ok(Some(fd)) => ready_fd = Some(fd),
            Ok(None) => unreachable!(),
            Err(code) => return code,
        }
        #[cfg(not(unix))]
        {
            drop(lock);
            return spawn_detached(&args.paths);
        }
    }
    let log_file = (!args.foreground).then(|| args.paths.logs().join("daemon.log"));
    if let Some(p) = &log_file {
        let _ = store::ensure_private_dir(&args.paths.logs());
        let _ = store::rotate_if_larger(p, 10 * 1024 * 1024);
    }
    init_tracing(log_file);
    let rt = match tokio::runtime::Builder::new_multi_thread().enable_all().thread_name("hive5-core").build() {
        Ok(rt) => rt,
        Err(e) => {
            tracing::error!(error = %e, "tokio runtime");
            return exit::RUNTIME;
        }
    };
    let code = rt.block_on(serve_daemon(args, cfg, ready_fd));
    drop(lock);
    rt.shutdown_timeout(Duration::from_secs(3));
    code
}

enum TakeOver {
    AlreadyRunning(String),
    Acquired,
    Failed(String),
}

fn take_over(paths: &Paths, lock: &File) -> TakeOver {
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(e) => return TakeOver::Failed(e.to_string()),
    };
    let socket = paths.socket.clone();
    let running = rt.block_on(async {
        let c = crate::client::Client::connect(&socket, "hive5-core-daemon").await.ok()?;
        let version = c.hello.get("version").and_then(|v| v.as_str()).unwrap_or("0").to_string();
        Some((c, version))
    });
    match running {
        Some((_, version)) if version_ge(&version, VERSION) => TakeOver::AlreadyRunning(socket.display().to_string()),
        Some((mut c, version)) => {
            eprintln!("hive5-core: replacing the running version {version} with version {VERSION}");
            let _ = rt.block_on(c.call("server.stop", json!({"drain": true, "timeoutSec": 60})));
            for _ in 0..(75 * 5) {
                if try_lock(lock) {
                    return TakeOver::Acquired;
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            TakeOver::Failed("the previous instance did not exit".into())
        }
        None => {
            for _ in 0..50 {
                if try_lock(lock) {
                    return TakeOver::Acquired;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            TakeOver::Failed(format!("another instance holds the lock {} but does not respond on {}", paths.lock_file().display(), socket.display()))
        }
    }
}

#[cfg(target_os = "linux")]
fn readiness_pipe() -> nix::Result<(std::os::fd::OwnedFd, std::os::fd::OwnedFd)> {
    nix::unistd::pipe2(nix::fcntl::OFlag::O_CLOEXEC)
}

#[cfg(all(unix, not(target_os = "linux")))]
fn readiness_pipe() -> nix::Result<(std::os::fd::OwnedFd, std::os::fd::OwnedFd)> {
    use nix::fcntl::{fcntl, FcntlArg, FdFlag};
    use std::os::fd::AsRawFd;
    let (r, w) = nix::unistd::pipe()?;
    for fd in [&r, &w] {
        fcntl(fd.as_raw_fd(), FcntlArg::F_SETFD(FdFlag::FD_CLOEXEC))?;
    }
    Ok((r, w))
}

#[cfg(unix)]
fn daemonize(paths: &Paths) -> Result<Option<std::os::fd::OwnedFd>, i32> {
    use nix::unistd::{fork, setsid, ForkResult};
    use std::io::Read;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    let (r, w) = readiness_pipe().map_err(|_| exit::RUNTIME)?;
    // SAFETY: no threads have been started yet (no runtime), so fork is safe.
    match unsafe { fork() } {
        Err(_) => Err(exit::RUNTIME),
        Ok(ForkResult::Parent { .. }) => {
            drop(w);
            let mut f = File::from(r);
            let mut buf = String::new();
            let _ = f.read_to_string(&mut buf);
            if buf.starts_with("ok") {
                println!("{}", paths.socket.display());
                std::process::exit(exit::OK);
            }
            eprintln!("hive5-core: the daemon did not start; see {}", paths.logs().join("daemon.log").display());
            std::process::exit(exit::RUNTIME);
        }
        Ok(ForkResult::Child) => {
            drop(r);
            let _ = setsid();
            // SAFETY: still single-threaded.
            match unsafe { fork() } {
                Err(_) => std::process::exit(exit::RUNTIME),
                Ok(ForkResult::Parent { .. }) => std::process::exit(exit::OK),
                Ok(ForkResult::Child) => {}
            }
            let _ = std::env::set_current_dir("/");
            let devnull = std::fs::OpenOptions::new().read(true).write(true).open("/dev/null").map_err(|_| exit::RUNTIME)?;
            let _ = store::ensure_private_dir(&paths.logs());
            let log = store::open_append(&paths.logs().join("daemon.log"), 0o600).ok();
            // SAFETY: dup2 onto the standard descriptors.
            unsafe {
                libc::dup2(devnull.as_raw_fd(), 0);
                let out = log.as_ref().map_or_else(|| devnull.as_raw_fd(), std::os::fd::AsRawFd::as_raw_fd);
                libc::dup2(out, 1);
                libc::dup2(out, 2);
            }
            let fd = w.as_raw_fd();
            std::mem::forget(w);
            // SAFETY: we own fd (forgotten above).
            Ok(Some(unsafe { OwnedFd::from_raw_fd(fd) }))
        }
    }
}

#[cfg(windows)]
fn spawn_detached(paths: &Paths) -> i32 {
    use std::os::windows::process::CommandExt;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("hive5-core"));
    let mut argv: Vec<String> = std::env::args().skip(1).collect();
    argv.push("--foreground".into());
    let _ = store::ensure_private_dir(&paths.logs());
    let log = store::open_append(&paths.logs().join("daemon.log"), 0o600).ok();
    let mut cmd = std::process::Command::new(exe);
    cmd.args(&argv).stdin(std::process::Stdio::null()).creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    match log.and_then(|l| l.try_clone().ok().map(|c| (l, c))) {
        Some((out, err)) => {
            cmd.stdout(out).stderr(err);
        }
        None => {
            cmd.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        }
    }
    if let Err(e) = cmd.spawn() {
        eprintln!("hive5-core: cannot start the daemon: {e}");
        return exit::RUNTIME;
    }
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(_) => return exit::RUNTIME,
    };
    let socket = paths.socket.clone();
    let up = rt.block_on(async {
        for _ in 0..100 {
            if crate::client::Client::connect(&socket, "hive5-core-daemon").await.is_ok() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        false
    });
    if up {
        println!("{}", paths.socket.display());
        exit::OK
    } else {
        eprintln!("hive5-core: the daemon did not start; see {}", paths.logs().join("daemon.log").display());
        exit::RUNTIME
    }
}

#[cfg(not(any(unix, windows)))]
fn spawn_detached(_paths: &Paths) -> i32 {
    eprintln!("hive5-core: run with --foreground on this platform");
    exit::USAGE
}

async fn serve_daemon(args: DaemonArgs, cfg: Config, ready: Option<Ready>) -> i32 {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let self_exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("hive5-core"));
    let d = match Daemon::new(DaemonOptions { paths: args.paths.clone(), config: cfg, self_exe, runner: args.runner }) {
        Ok(d) => d,
        Err(e) => {
            tracing::error!(error = %e, "daemon init failed");
            return exit::RUNTIME;
        }
    };
    crate::runner::load_project_roots(&d);
    d.load_sessions().await;
    let listener = match crate::rpc::server::bind(&args.paths.socket, &d.cfg.allow_uids, &args.paths.state) {
        Ok(l) => l,
        Err(e) => {
            tracing::error!(error = %e, socket = %args.paths.socket.display(), "cannot bind socket");
            eprintln!("hive5-core: cannot create the socket {}: {e}", args.paths.socket.display());
            return exit::RUNTIME;
        }
    };
    let info = json!({"pid": std::process::id(), "version": VERSION, "protocol": PROTOCOL_VERSION, "socket": args.paths.socket, "startedAt": d.started_at, "daemonId": d.daemon_id});
    let _ = store::write_json_atomic(&args.paths.daemon_json(), &info, 0o600);
    crate::runner::start_if_enabled(&d);
    tokio::spawn(crate::herdr::run(d.clone()));
    tokio::spawn(crate::workspace::orca::run(d.clone()));
    tokio::spawn(crate::workspace::rex::run(d.clone()));
    tracing::info!(version = VERSION, socket = %args.paths.socket.display(), state = %args.paths.state.display(), "hive5-core daemon ready");
    #[cfg(unix)]
    let notified = if let Some(fd) = ready {
        use std::io::Write;
        let mut f = File::from(fd);
        let _ = f.write_all(b"ok\n");
        true
    } else {
        false
    };
    #[cfg(not(unix))]
    let notified = ready.is_some();
    if !notified && args.foreground {
        eprintln!("hive5-core ready {}", args.paths.socket.display());
    }
    spawn_maintenance(d.clone());
    spawn_signals(d.clone());
    crate::rpc::server::serve(d.clone(), listener).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    let _ = std::fs::remove_file(&args.paths.socket);
    let _ = std::fs::remove_file(args.paths.daemon_json());
    tracing::info!("hive5-core daemon stopped");
    exit::OK
}

fn spawn_maintenance(d: Arc<Daemon>) {
    tokio::spawn(async move {
        let mut sync = tokio::time::interval(Duration::from_secs(1));
        let mut hourly = tokio::time::interval(Duration::from_secs(3600));
        hourly.tick().await;
        let mut stop = d.shutdown_signal();
        loop {
            tokio::select! {
                _ = sync.tick() => {
                    let d = d.clone();
                    if let Err(e) = tokio::task::spawn_blocking(move || d.bus.sync()).await {
                        tracing::warn!(error = %e, "journal sync task failed");
                    }
                }
                _ = hourly.tick() => {
                    let d = d.clone();
                    if let Err(e) = tokio::task::spawn_blocking(move || d.retention()).await {
                        tracing::warn!(error = %e, "retention task failed");
                    }
                }
                _ = stop.changed() => if *stop.borrow() { break },
            }
        }
    });
}

#[cfg(windows)]
fn spawn_signals(d: Arc<Daemon>) {
    use tokio::signal::windows::{ctrl_break, ctrl_close, ctrl_shutdown};
    tokio::spawn(async move {
        let (Ok(mut brk), Ok(mut close), Ok(mut shutdown)) = (ctrl_break(), ctrl_close(), ctrl_shutdown()) else { return };
        let reason = tokio::select! {
            _ = tokio::signal::ctrl_c() => "CTRL_C",
            _ = brk.recv() => "CTRL_BREAK",
            _ = close.recv() => "CTRL_CLOSE",
            _ = shutdown.recv() => "CTRL_SHUTDOWN",
        };
        tracing::info!(signal = reason, "stopping");
        d.shutdown(false, Duration::from_secs(0), reason).await;
    });
}

#[cfg(unix)]
fn spawn_signals(d: Arc<Daemon>) {
    use tokio::signal::unix::{signal, SignalKind};
    tokio::spawn(async move {
        let (Ok(mut term), Ok(mut int)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else { return };
        let reason = tokio::select! {
            _ = term.recv() => "SIGTERM",
            _ = int.recv() => "SIGINT",
        };
        tracing::info!(signal = reason, "stopping");
        d.shutdown(false, Duration::from_secs(0), reason).await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn the_readiness_pipe_is_not_inherited_by_children() {
        use nix::fcntl::{fcntl, FcntlArg, FdFlag};
        use std::os::fd::AsRawFd;
        let (r, w) = readiness_pipe().unwrap();
        for fd in [&r, &w] {
            let flags = FdFlag::from_bits_truncate(fcntl(fd.as_raw_fd(), FcntlArg::F_GETFD).unwrap());
            assert!(flags.contains(FdFlag::FD_CLOEXEC), "descriptor {} is closed on exec", fd.as_raw_fd());
        }
    }

    #[test]
    fn versions() {
        assert!(version_ge("0.2.0", "0.2.0"));
        assert!(version_ge("0.10.0", "0.9.9"));
        assert!(!version_ge("0.1.9", "0.2.0"));
        assert!(version_ge("1.0.0-beta", "0.9.0"));
    }
}
