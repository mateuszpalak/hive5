#![cfg(target_os = "linux")] // bubblewrap, network namespaces and seccomp are Linux only
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)] // test helpers outside #[test] fns
//! PLQ-551: bwrap sessions without the host network, the egress bridge and the seccomp filter.
//!
//! These tests need `bwrap`, unprivileged user namespaces and `python3`; where one is missing
//! they print the reason on stderr and pass without checking anything. No external network: the
//! proxy's dialer sends every allowed connection to a local upstream.

mod common;

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use common::*;
use hive5_core::egress::{Allowlist, BoxFuture, Dialer, EgressProxy, ProxyPolicy, Resolver};
use hive5_core::isolation::{bwrap_argv, Plan};
use hive5_core::sandbox::{Helpers, SANDBOX_PROXY_PORT};
use hive5_core::seccomp::Profile;
use serde_json::json;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

/// bwrap with a fresh user and network namespace works here, and python3 exists. None: skip.
fn sandbox_or_skip() -> Option<PathBuf> {
    let path = std::env::var("PATH").unwrap_or_default();
    let bwrap = std::env::split_paths(&path).map(|d| d.join("bwrap")).find(|p| p.is_file());
    let Some(bwrap) = bwrap else {
        eprintln!("skipped: bwrap is not installed");
        return None;
    };
    let ok = std::process::Command::new(&bwrap)
        .args(["--die-with-parent", "--unshare-all", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "true"])
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    if !ok {
        eprintln!("skipped: bwrap cannot create user and network namespaces here (unprivileged user namespaces unavailable)");
        return None;
    }
    if !Path::new("/usr/bin/python3").is_file() {
        eprintln!("skipped: /usr/bin/python3 is missing");
        return None;
    }
    if !hive5_core::seccomp::supported() {
        eprintln!("skipped: no seccomp filter for this architecture");
        return None;
    }
    Some(bwrap)
}

fn helpers(socket: Option<PathBuf>, profile: Profile) -> Helpers {
    Helpers { exe: Some(PathBuf::from(BIN)), egress_socket: socket, seccomp: Some(profile), ..Default::default() }
}

/// Run `python3 -c <script>` in a bwrap sandbox built like a session's and return its stdout.
fn run_sandboxed(plan: &Plan, cwd: &Path, helpers: &Helpers, env: &[(&str, String)], script: &str) -> String {
    let argv: Vec<String> = vec!["/usr/bin/python3".into(), "-c".into(), script.into()];
    let full = bwrap_argv(plan, cwd, &[], &[], &argv, helpers);
    let out = std::process::Command::new(&full[0])
        .args(&full[1..])
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .envs(env.iter().map(|(k, v)| (*k, v.as_str())))
        .current_dir(cwd)
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    assert!(out.status.success(), "sandboxed script failed: {:?}\nstdout: {stdout}\nstderr: {}", out.status, String::from_utf8_lossy(&out.stderr));
    stdout
}

/// Resolves every name to one public address (so the proxy's address check passes).
struct PublicName;

impl Resolver for PublicName {
    fn resolve<'a>(&'a self, _host: &'a str, port: u16) -> BoxFuture<'a, std::io::Result<Vec<SocketAddr>>> {
        Box::pin(async move { Ok(vec![SocketAddr::from(([93, 184, 215, 14], port))]) })
    }
}

/// Sends every checked connection to the local upstream instead of the internet.
struct ToUpstream(SocketAddr);

impl Dialer for ToUpstream {
    fn dial(&self, _addr: SocketAddr) -> BoxFuture<'_, std::io::Result<tokio::net::TcpStream>> {
        Box::pin(tokio::net::TcpStream::connect(self.0))
    }
}

/// A local HTTP server answering every request with `upstream says hi`.
async fn upstream() -> SocketAddr {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let Ok((s, _)) = l.accept().await else { return };
            tokio::spawn(async move {
                let mut r = BufReader::new(s);
                loop {
                    let mut line = String::new();
                    if r.read_line(&mut line).await.unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                }
                let _ = r.get_mut().write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 16\r\nConnection: close\r\n\r\nupstream says hi").await;
            });
        }
    });
    addr
}

/// The script run inside the sandbox: an allowed host through the proxy (HTTP_PROXY from the
/// environment), a host off the allowlist through the proxy, and direct connections that must
/// fail (the host's loopback upstream and a public address).
const PROBE: &str = r#"
import os, socket, sys, urllib.request, urllib.error
up = int(sys.argv[1]) if len(sys.argv) > 1 else int(os.environ["UPSTREAM_PORT"])
print("proxy", os.environ.get("HTTP_PROXY"))
try:
    print("allowed", urllib.request.urlopen("http://upstream.test/", timeout=10).read().decode())
except Exception as e:
    print("allowed failed", repr(e))
try:
    urllib.request.urlopen("http://exfil.example/", timeout=10)
    print("blocked reachable")
except urllib.error.HTTPError as e:
    print("blocked", e.code)
except Exception as e:
    print("blocked error", repr(e))
for name, addr in [("loopback", ("127.0.0.1", up)), ("public", ("1.1.1.1", 443))]:
    s = socket.socket()
    s.settimeout(5)
    try:
        s.connect(addr)
        print("direct", name, "connected")
    except OSError as e:
        print("direct", name, "refused", e.errno)
"#;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn proxy_mode_reaches_the_allowed_upstream_only_through_the_proxy() {
    let Some(bwrap) = sandbox_or_skip() else { return };
    let dir = tempfile::Builder::new().prefix("hsb").tempdir_in("/tmp").unwrap();
    let ws = dir.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let sock = dir.path().join("egress.sock");
    let up = upstream().await;
    let policy = ProxyPolicy::with_network(Allowlist::parse(&["upstream.test"]).unwrap(), Arc::new(PublicName), Arc::new(ToUpstream(up)));
    let proxy = EgressProxy::start(policy, false, Some((&sock, None)), "test", Arc::new(|_| {})).unwrap();
    assert_eq!(proxy.tcp_addr(), None, "a sandboxed session's proxy has no host TCP listener");

    let plan = Plan { bwrap: Some(bwrap), network: true, egress: Some(vec!["upstream.test".into()]), ..Default::default() };
    let mut env = hive5_core::egress::proxy_env(SocketAddr::from(([127, 0, 0, 1], SANDBOX_PROXY_PORT)));
    env.push(("UPSTREAM_PORT", up.port().to_string()));
    let h = helpers(Some(sock.clone()), Profile::Strict);
    let out = tokio::task::spawn_blocking(move || run_sandboxed(&plan, &ws, &h, &env, PROBE)).await.unwrap();

    assert!(out.contains("proxy http://127.0.0.1:3128"), "{out}");
    assert!(out.contains("allowed upstream says hi"), "the allowed host answers through the proxy: {out}");
    assert!(out.contains("blocked 403"), "a host off the allowlist is refused by the proxy: {out}");
    // own network namespace: the host's loopback upstream and the internet are not there
    assert!(out.contains("direct loopback refused 111"), "no direct TCP to the host: {out}");
    assert!(out.contains("direct public refused 101"), "no route out: {out}");
    drop(proxy);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn direct_mode_keeps_the_host_network() {
    let Some(bwrap) = sandbox_or_skip() else { return };
    let dir = tempfile::Builder::new().prefix("hsb").tempdir_in("/tmp").unwrap();
    let up = upstream().await;
    let plan = Plan { bwrap: Some(bwrap), network: true, ..Default::default() };
    let env = vec![("UPSTREAM_PORT", up.port().to_string())];
    let ws = dir.path().to_path_buf();
    let h = helpers(None, Profile::Strict);
    let script = "import os, socket\ns = socket.create_connection(('127.0.0.1', int(os.environ['UPSTREAM_PORT'])), timeout=5)\ns.sendall(b'GET / HTTP/1.0\\r\\n\\r\\n')\nprint(s.recv(100).decode().splitlines()[0])";
    let out = tokio::task::spawn_blocking(move || run_sandboxed(&plan, &ws, &h, &env, script)).await.unwrap();
    assert_eq!(out.trim(), "HTTP/1.1 200 OK", "direct mode: unchanged host network");
}

/// Blocked system calls get EPERM, socket families other than unix / inet / inet6 EAFNOSUPPORT;
/// the nested profile (Codex) keeps mount and NETLINK_ROUTE.
const SYSCALLS: &str = r#"
import ctypes, errno, platform, socket
libc = ctypes.CDLL(None, use_errno=True)
arm = platform.machine() == "aarch64"
NR = {"ptrace": 117 if arm else 101, "keyctl": 219 if arm else 250, "bpf": 280 if arm else 321,
      "unshare": 97 if arm else 272, "mount": 40 if arm else 165}
def call(name, *args):
    r = libc.syscall(NR[name], *args)
    return "ok" if r >= 0 else errno.errorcode.get(ctypes.get_errno(), "?")
print("ptrace", call("ptrace", 0, 0, 0, 0))
print("keyctl", call("keyctl", 0, 0, 0, 0))
print("bpf", call("bpf", 0, 0, 0))
# a new user + mount namespace gives the capabilities to mount: only the filter refuses it then
print("unshare", call("unshare", 0x10000000 | 0x00020000))
print("mount", call("mount", b"none", b"/tmp", b"tmpfs", 0, 0))
for fam, name, kind, proto in [(socket.AF_UNIX, "unix", socket.SOCK_STREAM, 0), (socket.AF_INET, "inet", socket.SOCK_STREAM, 0),
                               (socket.AF_INET6, "inet6", socket.SOCK_STREAM, 0), (socket.AF_NETLINK, "netlink_route", socket.SOCK_RAW, 0),
                               (socket.AF_NETLINK, "netlink_audit", socket.SOCK_RAW, 9), (socket.AF_PACKET, "packet", socket.SOCK_RAW, 0)]:
    try:
        socket.socket(fam, kind, proto).close()
        print("socket", name, "ok")
    except OSError as e:
        print("socket", name, errno.errorcode.get(e.errno, "?"))
"#;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn seccomp_blocks_syscalls_with_eperm() {
    let Some(bwrap) = sandbox_or_skip() else { return };
    let dir = tempfile::Builder::new().prefix("hsb").tempdir_in("/tmp").unwrap();
    for profile in [Profile::Strict, Profile::Nested] {
        let plan = Plan { bwrap: Some(bwrap.clone()), network: false, ..Default::default() };
        let ws = dir.path().to_path_buf();
        let h = helpers(None, profile);
        let out = tokio::task::spawn_blocking(move || run_sandboxed(&plan, &ws, &h, &[], SYSCALLS)).await.unwrap();
        let line = |l: &str| assert!(out.lines().any(|x| x == l), "{profile:?}: expected {l:?} in\n{out}");
        line("ptrace EPERM");
        line("keyctl EPERM");
        line("bpf EPERM");
        line("socket unix ok");
        line("socket inet ok");
        line("socket inet6 ok");
        // route netlink stays (getifaddrs / os.networkInterfaces()), other netlink protocols do not
        line("socket netlink_route ok");
        line("socket netlink_audit EAFNOSUPPORT");
        line("socket packet EAFNOSUPPORT");
        // namespaces stay possible (nested sandboxes); mounting in them only in `nested`
        line("unshare ok");
        line(match profile {
            Profile::Strict => "mount EPERM",
            Profile::Nested => "mount ok",
        });
    }
    // without the filter the same calls are not refused by seccomp
    let plan = Plan { bwrap: Some(bwrap), network: false, ..Default::default() };
    let ws = dir.path().to_path_buf();
    let out = tokio::task::spawn_blocking(move || run_sandboxed(&plan, &ws, &Helpers::default(), &[], SYSCALLS)).await.unwrap();
    for l in ["ptrace ok", "mount ok", "socket packet EPERM"] {
        assert!(out.lines().any(|x| x == l), "no filter: expected {l:?} in\n{out}");
    }
}

/// The daemon end to end: a bwrap terminal session in `proxy` mode gets the bridge address in its
/// proxy variables, reaches the daemon's proxy through it (which refuses a host off the
/// allowlist) and cannot connect to a port on the host directly.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn daemon_proxy_session_has_no_host_network() {
    if sandbox_or_skip().is_none() {
        return;
    }
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    let host = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = host.local_addr().unwrap().port();
    let out_file = d.workspace.join("probe.out");
    let script = format!(
        "import os, socket, urllib.request, urllib.error\nout = []\nout.append('proxy ' + os.environ.get('HTTPS_PROXY', ''))\nout.append('seccomp ' + [l.split()[1] for l in open('/proc/self/status') if l.startswith('Seccomp:')][0])\ntry:\n    urllib.request.urlopen('http://exfil.example/', timeout=10)\n    out.append('blocked reachable')\nexcept urllib.error.HTTPError as e:\n    out.append('blocked %d' % e.code)\nexcept Exception as e:\n    out.append('blocked error ' + repr(e))\ns = socket.socket()\ns.settimeout(5)\ntry:\n    s.connect(('127.0.0.1', {port}))\n    out.append('direct connected')\nexcept OSError as e:\n    out.append('direct refused %d' % e.errno)\nopen({out:?}, 'w').write('\\n'.join(out) + '\\n')\n",
        out = out_file.to_string_lossy()
    );
    let r = c
        .call(
            "session.start",
            json!({"kind": "terminal", "cwd": d.workspace,
                "isolation": {"sandbox": "bwrap", "required": true, "network": {"mode": "proxy", "allow": ["allowed.test"], "includeDefaults": false}},
                "terminal": {"command": ["/usr/bin/python3", "-c", script]}}),
        )
        .await
        .unwrap();
    assert_eq!(r["session"]["isolation"]["sandbox"], "bwrap");
    assert!(c.hello["features"].as_array().unwrap().iter().any(|f| f == "seccomp"), "{}", c.hello);
    let mut text = String::new();
    for _ in 0..200 {
        text = std::fs::read_to_string(&out_file).unwrap_or_default();
        if text.lines().count() >= 4 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert!(text.contains("proxy http://127.0.0.1:3128"), "{text}");
    assert!(text.contains("seccomp 2"), "the session runs under a seccomp filter: {text}");
    assert!(text.contains("blocked 403"), "the daemon's proxy answered through the bridge: {text}");
    assert!(text.contains("direct refused 111"), "no direct TCP to the host: {text}");
    drop(host);
}

async fn ask(c: &mut hive5_core::client::Client, sid: &str, text: &str) -> String {
    c.call("session.send", json!({"sessionId": sid, "text": text})).await.unwrap();
    let fin = wait_event(c, T, |e| is(e, "agent.turn.finished", sid)).await;
    fin["data"]["result"].as_str().unwrap_or_default().to_string()
}

/// An agent session (fake claude) in `proxy` mode under bwrap: stdio and the permission relay
/// work through the egress bridge, the proxy variables point at the bridge, `/etc` is narrowed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn daemon_proxy_agent_session_under_bwrap() {
    if sandbox_or_skip().is_none() {
        return;
    }
    let d = TestDaemon::start().await;
    let mut c = d.client().await;
    subscribe(&mut c, json!({"types": ["agent.turn.finished"]})).await;
    let r = c
        .call(
            "session.start",
            json!({"kind": "agent", "cwd": d.workspace,
                "isolation": {"sandbox": "bwrap", "required": true, "network": {"mode": "proxy"}},
                "agent": {"permissionMode": "ask_first"}}),
        )
        .await
        .unwrap();
    assert_eq!(r["session"]["isolation"]["sandbox"], "bwrap");
    let sid = r["session"]["id"].as_str().unwrap().to_string();
    assert_eq!(ask(&mut c, &sid, "env:HTTPS_PROXY").await, "http://127.0.0.1:3128");
    assert_eq!(ask(&mut c, &sid, "env:ALL_PROXY").await, "socks5h://127.0.0.1:3128");
    assert_eq!(ask(&mut c, &sid, "exists:/etc/passwd").await, "yes");
    if Path::new("/etc/hostname").exists() {
        assert_eq!(ask(&mut c, &sid, "exists:/etc/hostname").await, "no", "/etc is narrowed to the listed entries");
    }
    // the permission relay (a unix socket) works from inside the network-less sandbox
    c.call("session.send", json!({"sessionId": sid, "text": "tool:Bash:make"})).await.unwrap();
    let mut c2 = d.client().await;
    subscribe(&mut c2, json!({"types": ["approval.requested"], "fromSeq": 0})).await;
    let req = wait_event(&mut c2, T, |e| e["sessionId"] == sid.as_str()).await;
    c2.call("session.approve", json!({"sessionId": sid, "requestId": req["data"]["approval"]["requestId"], "decision": "allow"})).await.unwrap();
    let fin = wait_event(&mut c, T, |e| is(e, "agent.turn.finished", &sid)).await;
    assert_eq!(fin["data"]["result"], "allowed");
}
