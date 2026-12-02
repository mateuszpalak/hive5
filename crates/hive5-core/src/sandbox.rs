//! Helper modes of the hive5-core binary around a bubblewrap session (docs/HIVE5-CORE.md §9.4,
//! §9.8, PLQ-551). Both run as the session's user, never inside the daemon process:
//!
//! - `hive5-core sandbox-exec --seccomp <profile> -- bwrap …` (outside the sandbox) writes the
//!   seccomp program of the profile into a pipe and `exec`s bwrap with `--seccomp <fd>` added.
//!   A helper process instead of an fd inherited from the daemon: the daemon is multi-threaded
//!   (an inheritable fd would leak into other children) and terminals are spawned by portable-pty,
//!   which closes every fd above stderr before `exec`.
//! - `hive5-core egress-bridge --socket <path> --listen 127.0.0.1:<port> -- <program> …` (inside
//!   the sandbox, in its own network namespace that only has `lo`) listens on the loopback port
//!   the session's `HTTP(S)_PROXY` / `ALL_PROXY` point at and copies every connection to the
//!   daemon's egress proxy through its bind-mounted unix socket, then runs the program and exits
//!   with its status. The proxy itself (allowlist, address checks) stays in the daemon.
//!   `--forward <listen>=<host:port>` (PLQ-560) adds a listener for one of the session's own MCP
//!   servers on the host's loopback (`http://127.0.0.1:<port>/mcp/run`, which clients reach
//!   directly because loopback is on `NO_PROXY`): every connection to `<listen>` inside the sandbox
//!   becomes `CONNECT <host:port>` to the same proxy, which lets exactly that origin through.

use std::ffi::OsString;
use std::io;
use std::net::{SocketAddr, TcpListener};
use std::path::{Path, PathBuf};

use crate::seccomp::Profile;

/// Where a proxy session's egress socket is bind-mounted inside the sandbox.
pub const SANDBOX_EGRESS_SOCKET: &str = "/run/hive5-core/egress.sock";
/// The loopback port the bridge listens on inside the sandbox's network namespace (private to
/// the session, so a fixed port does not collide with other sessions).
pub const SANDBOX_PROXY_PORT: u16 = 3128;
/// Connections the bridge forwards at the same time (the proxy allows 256 per session).
#[cfg(unix)]
const MAX_BRIDGED: usize = 256;

/// Exit code of a helper that could not start the program (like `env` / `timeout`).
pub const EXIT_CANNOT_START: u8 = 125;

/// What the daemon passes to `bwrap_argv` to wrap a session in the helpers.
#[derive(Debug, Clone, Default)]
pub struct Helpers {
    /// the hive5-core binary (None: no helpers, e.g. in unit tests)
    pub exe: Option<PathBuf>,
    /// the session's egress socket on the host (`network.mode: proxy`); bind-mounted at
    /// [`SANDBOX_EGRESS_SOCKET`] and bridged to [`SANDBOX_PROXY_PORT`]
    pub egress_socket: Option<PathBuf>,
    /// seccomp profile (None: no filter)
    pub seccomp: Option<Profile>,
    /// Seatbelt (§9.10): the loopback port of the session's egress proxy (`network.mode: proxy`)
    pub egress_port: Option<u16>,
    /// Seatbelt: the daemon's state dir (other sessions' files), never readable
    pub state_dir: Option<PathBuf>,
    /// Seatbelt: the session may use the login keychain of its `HOME` (Claude Code on macOS)
    pub keychain: bool,
}

/// `sandbox-exec`: `exec` `argv` (bwrap and its arguments) with `--seccomp <fd>` inserted after
/// the program. Returns only on failure.
pub fn sandbox_exec(profile: Profile, argv: &[OsString]) -> u8 {
    match exec_with_seccomp(profile, argv) {
        Ok(never) => match never {},
        Err(e) => {
            eprintln!("hive5-core sandbox-exec: {e}");
            EXIT_CANNOT_START
        }
    }
}

#[cfg(target_os = "linux")]
fn exec_with_seccomp(profile: Profile, argv: &[OsString]) -> io::Result<std::convert::Infallible> {
    use std::io::Write;
    use std::os::fd::{AsRawFd, IntoRawFd};
    use std::os::unix::process::CommandExt;

    let (bin, rest) = argv.split_first().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no program"))?;
    let prog = crate::seccomp::program(profile).ok_or_else(|| io::Error::other("seccomp filters are not supported on this architecture"))?;
    // the read end must survive exec (no CLOEXEC), the write end is closed before it
    let (read, write) = nix::unistd::pipe().map_err(io::Error::from)?;
    {
        let mut w = std::fs::File::from(write);
        w.write_all(&prog)?;
    }
    let fd = read.as_raw_fd();
    nix::fcntl::fcntl(fd, nix::fcntl::FcntlArg::F_SETFD(nix::fcntl::FdFlag::empty())).map_err(io::Error::from)?;
    let _ = read.into_raw_fd();
    let err = std::process::Command::new(bin).arg("--seccomp").arg(fd.to_string()).args(rest).exec();
    Err(io::Error::new(err.kind(), format!("cannot run {}: {err}", Path::new(bin).display())))
}

#[cfg(not(target_os = "linux"))]
fn exec_with_seccomp(_profile: Profile, _argv: &[OsString]) -> io::Result<std::convert::Infallible> {
    Err(io::Error::other("seccomp filters exist only on Linux"))
}

/// `--forward <listen>=<host:port>`: a loopback address inside the sandbox tunnelled to one MCP
/// origin through the egress proxy (PLQ-560).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Forward {
    pub listen: SocketAddr,
    /// `host:port` / `[v6]:port` as the proxy's `CONNECT` takes it
    pub target: String,
}

impl std::str::FromStr for Forward {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, String> {
        let (listen, target) = s.split_once('=').ok_or_else(|| format!("expected <listen>=<host:port>: {s}"))?;
        let listen: SocketAddr = listen.parse().map_err(|e| format!("{listen}: {e}"))?;
        let ok = !target.is_empty() && target.rsplit_once(':').is_some_and(|(_, p)| p.parse::<u16>().is_ok()) && target.bytes().all(|b| b.is_ascii_graphic());
        if !ok {
            return Err(format!("expected host:port: {target}"));
        }
        Ok(Self { listen, target: target.to_string() })
    }
}

/// `egress-bridge`: listen on `listen` (and on every `forwards` address), forward every
/// connection to the unix socket `socket`, run `argv` and return its exit code (128 + signal when
/// it was killed). A forward that cannot listen is reported and skipped: the program still runs,
/// it only cannot reach that MCP server.
pub fn egress_bridge(socket: &Path, listen: SocketAddr, forwards: &[Forward], argv: &[OsString]) -> u8 {
    let Some((bin, rest)) = argv.split_first() else {
        eprintln!("hive5-core egress-bridge: no program");
        return EXIT_CANNOT_START;
    };
    let listener = match TcpListener::bind(listen) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("hive5-core egress-bridge: cannot listen on {listen}: {e}");
            return EXIT_CANNOT_START;
        }
    };
    let active = Active::default();
    {
        let (socket, active) = (socket.to_path_buf(), active.clone());
        std::thread::spawn(move || accept_loop(listener, socket, None, active));
    }
    for f in forwards {
        match TcpListener::bind(f.listen) {
            Ok(l) => {
                let (socket, target, active) = (socket.to_path_buf(), f.target.clone(), active.clone());
                std::thread::spawn(move || accept_loop(l, socket, Some(target), active));
            }
            Err(e) => eprintln!("hive5-core egress-bridge: cannot listen on {} for {}: {e}", f.listen, f.target),
        }
    }
    match std::process::Command::new(bin).args(rest).status() {
        Ok(status) => exit_code(status),
        Err(e) => {
            eprintln!("hive5-core egress-bridge: cannot run {}: {e}", Path::new(bin).display());
            if e.kind() == io::ErrorKind::NotFound {
                127
            } else {
                126
            }
        }
    }
}

fn exit_code(status: std::process::ExitStatus) -> u8 {
    if let Some(c) = status.code() {
        return u8::try_from(c & 0xff).unwrap_or(1);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(sig) = status.signal() {
            return u8::try_from(128 + (sig & 0x7f)).unwrap_or(1);
        }
    }
    1
}

/// Connections bridged at the same time, over all listeners.
type Active = std::sync::Arc<std::sync::atomic::AtomicUsize>;

/// `target`: tunnel each connection to this `host:port` with `CONNECT` first (a forward);
/// `None`: copy it as it is (the proxy listener).
#[cfg(unix)]
fn accept_loop(listener: TcpListener, socket: PathBuf, target: Option<String>, active: Active) {
    use std::sync::atomic::Ordering;
    for conn in listener.incoming() {
        let Ok(tcp) = conn else { continue };
        if active.load(Ordering::Relaxed) >= MAX_BRIDGED {
            continue; // dropped: the client sees a closed connection
        }
        active.fetch_add(1, Ordering::Relaxed);
        let (socket, target, active) = (socket.clone(), target.clone(), active.clone());
        std::thread::spawn(move || {
            let _ = bridge(tcp, &socket, target.as_deref());
            active.fetch_sub(1, Ordering::Relaxed);
        });
    }
}

#[cfg(not(unix))]
fn accept_loop(_listener: TcpListener, _socket: PathBuf, _target: Option<String>, _active: Active) {}

/// Longest `CONNECT` answer head the bridge reads from the proxy.
#[cfg(unix)]
const MAX_CONNECT_ANSWER: usize = 8 * 1024;

/// Ask the proxy for a tunnel to `target`; Ok when it answered `200`.
#[cfg(unix)]
fn open_tunnel(unix: &mut std::os::unix::net::UnixStream, target: &str) -> io::Result<()> {
    use std::io::{Read, Write};
    unix.write_all(format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n").as_bytes())?;
    // byte by byte: nothing after the head may be consumed (it belongs to the tunnel)
    let mut head = Vec::new();
    let mut b = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() >= MAX_CONNECT_ANSWER || unix.read(&mut b)? == 0 {
            return Err(io::Error::new(io::ErrorKind::ConnectionRefused, "the egress proxy closed the tunnel"));
        }
        head.push(b[0]);
    }
    let status = head.split(|c| *c == b' ').nth(1).unwrap_or_default();
    if status == b"200" {
        Ok(())
    } else {
        Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("the egress proxy refused {target}")))
    }
}

/// Copy both directions until each side has closed its half (after a `CONNECT` to `target`).
#[cfg(unix)]
fn bridge(tcp: std::net::TcpStream, socket: &Path, target: Option<&str>) -> io::Result<()> {
    use std::net::Shutdown;
    use std::os::unix::net::UnixStream;
    let mut unix = UnixStream::connect(socket)?;
    if let Some(t) = target {
        open_tunnel(&mut unix, t)?;
    }
    let (mut tcp_r, mut unix_w) = (tcp.try_clone()?, unix.try_clone()?);
    let up = std::thread::spawn(move || {
        let _ = io::copy(&mut tcp_r, &mut unix_w);
        let _ = unix_w.shutdown(Shutdown::Write);
    });
    let (mut unix_r, mut tcp_w) = (unix, tcp);
    let _ = io::copy(&mut unix_r, &mut tcp_w);
    let _ = tcp_w.shutdown(Shutdown::Write);
    let _ = up.join();
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn the_bridge_copies_both_directions() {
        use std::io::{Read, Write};
        use std::os::unix::net::UnixListener;
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("e.sock");
        let upstream = UnixListener::bind(&sock).unwrap();
        // an echo server that upper-cases what it reads, standing in for the proxy
        std::thread::spawn(move || {
            let (mut s, _) = upstream.accept().unwrap();
            let mut buf = Vec::new();
            s.read_to_end(&mut buf).unwrap();
            s.write_all(&buf.to_ascii_uppercase()).unwrap();
        });
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || accept_loop(listener, sock, None, Active::default()));
        let mut c = std::net::TcpStream::connect(addr).unwrap();
        c.write_all(b"connect example.com:443").unwrap();
        c.shutdown(std::net::Shutdown::Write).unwrap();
        let mut out = String::new();
        c.read_to_string(&mut out).unwrap();
        assert_eq!(out, "CONNECT EXAMPLE.COM:443");
    }

    #[test]
    fn a_forward_opens_a_tunnel_to_its_target_first() {
        use std::io::{Read, Write};
        use std::os::unix::net::UnixListener;
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("e.sock");
        let upstream = UnixListener::bind(&sock).unwrap();
        // a proxy that accepts the first CONNECT (and echoes the tunnel upper-cased), refuses the second
        std::thread::spawn(move || {
            for n in 0..2 {
                let (mut s, _) = upstream.accept().unwrap();
                let mut head = Vec::new();
                let mut b = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    s.read_exact(&mut b).unwrap();
                    head.push(b[0]);
                }
                assert_eq!(head, b"CONNECT 127.0.0.1:8787 HTTP/1.1\r\nHost: 127.0.0.1:8787\r\n\r\n");
                if n == 0 {
                    s.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").unwrap();
                    let mut buf = Vec::new();
                    s.read_to_end(&mut buf).unwrap();
                    s.write_all(&buf.to_ascii_uppercase()).unwrap();
                } else {
                    s.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\nsecret").unwrap();
                }
            }
        });
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || accept_loop(listener, sock, Some("127.0.0.1:8787".into()), Active::default()));
        let mut c = std::net::TcpStream::connect(addr).unwrap();
        c.write_all(b"post /mcp/run").unwrap();
        c.shutdown(std::net::Shutdown::Write).unwrap();
        let mut out = String::new();
        c.read_to_string(&mut out).unwrap();
        assert_eq!(out, "POST /MCP/RUN", "only the tunnel's bytes reach the client");
        // refused: the client gets a closed connection, never the proxy's answer
        let mut c = std::net::TcpStream::connect(addr).unwrap();
        let mut out = Vec::new();
        let _ = c.read_to_end(&mut out);
        assert!(out.is_empty(), "{out:?}");
    }

    #[test]
    fn forward_arguments_parse() {
        let f: Forward = "127.0.0.1:8787=localhost:8787".parse().unwrap();
        assert_eq!(f, Forward { listen: "127.0.0.1:8787".parse().unwrap(), target: "localhost:8787".into() });
        let f: Forward = "[::1]:9000=[::1]:9000".parse().unwrap();
        assert_eq!(f.target, "[::1]:9000");
        for bad in ["127.0.0.1:1", "x=localhost:1", "127.0.0.1:1=localhost", "127.0.0.1:1=", "127.0.0.1:1=a b:1"] {
            assert!(bad.parse::<Forward>().is_err(), "{bad}");
        }
    }

    #[test]
    fn the_bridge_returns_the_exit_code_of_the_program() {
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("none.sock");
        let argv: Vec<OsString> = ["/bin/sh", "-c", "exit 7"].map(OsString::from).to_vec();
        assert_eq!(egress_bridge(&sock, "127.0.0.1:0".parse().unwrap(), &[], &argv), 7);
        let argv: Vec<OsString> = ["/bin/sh", "-c", "kill -TERM $$"].map(OsString::from).to_vec();
        assert_eq!(egress_bridge(&sock, "127.0.0.1:0".parse().unwrap(), &[], &argv), 128 + 15);
        assert_eq!(egress_bridge(&sock, "127.0.0.1:0".parse().unwrap(), &[], &[OsString::from("/nonexistent/x")]), 127);
    }
}
