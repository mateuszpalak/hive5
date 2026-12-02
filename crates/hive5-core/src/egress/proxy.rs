//! The proxy server of one session: HTTP `CONNECT`, plain-HTTP forwarding (absolute-form
//! requests) and SOCKS5 `CONNECT` on the same listener, told apart by the first byte (SOCKS5
//! starts with `0x05`, an HTTP request line with a letter).

use std::collections::HashSet;
use std::future::Future;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Semaphore;
use tokio::task::JoinHandle;

use super::{forbidden_address, mcp_origin_may_reach, normalize_host, Allowlist, McpOrigin};

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Name resolution of the proxy (tests inject a fixed table; no network).
pub trait Resolver: Send + Sync {
    fn resolve<'a>(&'a self, host: &'a str, port: u16) -> BoxFuture<'a, io::Result<Vec<SocketAddr>>>;
}

/// Outgoing connections of the proxy (tests redirect them to a local upstream).
pub trait Dialer: Send + Sync {
    fn dial(&self, addr: SocketAddr) -> BoxFuture<'_, io::Result<TcpStream>>;
}

/// The system resolver (`getaddrinfo` on a blocking thread).
pub struct SystemResolver;

impl Resolver for SystemResolver {
    fn resolve<'a>(&'a self, host: &'a str, port: u16) -> BoxFuture<'a, io::Result<Vec<SocketAddr>>> {
        Box::pin(async move { Ok(tokio::net::lookup_host((host, port)).await?.collect()) })
    }
}

/// Plain TCP connect to the checked address.
pub struct DirectDialer;

impl Dialer for DirectDialer {
    fn dial(&self, addr: SocketAddr) -> BoxFuture<'_, io::Result<TcpStream>> {
        Box::pin(TcpStream::connect(addr))
    }
}

/// Longest request head (HTTP request line + headers) the proxy reads.
const MAX_HEAD: usize = 64 * 1024;
/// Time a client has to send its request (HTTP head or SOCKS5 handshake).
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(30);
/// Name resolution and each connect attempt.
const RESOLVE_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// Lingering close after an error answer: how long and how much client input is drained.
const LINGER_TIMEOUT: Duration = Duration::from_secs(2);
const LINGER_MAX_BYTES: usize = 256 * 1024;
/// Concurrent connections per session proxy (more are closed at once).
const MAX_CONNECTIONS: usize = 256;
/// Distinct refusals reported per session (every one is still logged by the daemon).
const MAX_REPORTS: usize = 64;
/// `NO_PROXY` of a proxied session: only loopback, which inside a network-less sandbox (PLQ-551)
/// is the sandbox's own.
pub const NO_PROXY: &str = "localhost,127.0.0.1,::1";

/// Why a connection was refused.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum BlockReason {
    /// the host is not on the allowlist (IP literals never are)
    NotAllowed,
    /// the host resolved to a forbidden address (category from [`super::forbidden_address`])
    ForbiddenAddress(&'static str),
}

impl BlockReason {
    pub fn describe(&self) -> String {
        match self {
            Self::NotAllowed => "not on the network allowlist".into(),
            Self::ForbiddenAddress(kind) => format!("resolves to a {kind} address"),
        }
    }
}

/// A refused connection. Carries the host and port only: never the path, query, headers or
/// credentials of the request.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Blocked {
    pub host: String,
    pub port: u16,
    pub reason: BlockReason,
}

impl Blocked {
    /// The text of the `agent.event` the daemon emits.
    pub fn message(&self) -> String {
        format!("Network: blocked a connection to {} ({}).", host_port(&self.host, self.port), self.reason.describe())
    }
}

fn host_port(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

/// Called once per distinct refusal (up to [`MAX_REPORTS`] per session).
pub type OnBlock = Arc<dyn Fn(&Blocked) + Send + Sync>;

#[derive(Debug)]
enum Denied {
    Invalid,
    Blocked(Blocked),
    Unreachable,
}

/// What the proxy lets through and how it reaches the network.
pub struct ProxyPolicy {
    allow: Allowlist,
    /// the session's own MCP servers (PLQ-560): exact `host:port`, allowed without an allowlist
    /// entry and also on loopback, private and CGNAT addresses ([`mcp_origin_may_reach`])
    mcp_origins: Vec<McpOrigin>,
    resolver: Arc<dyn Resolver>,
    dialer: Arc<dyn Dialer>,
}

impl ProxyPolicy {
    pub fn new(allow: Allowlist) -> Self {
        Self::with_network(allow, Arc::new(SystemResolver), Arc::new(DirectDialer))
    }

    pub fn with_network(allow: Allowlist, resolver: Arc<dyn Resolver>, dialer: Arc<dyn Dialer>) -> Self {
        Self { allow, mcp_origins: Vec::new(), resolver, dialer }
    }

    /// Pin the session's MCP origins (PLQ-560, `isolation.network.mcpOrigins`).
    pub fn with_mcp_origins(mut self, origins: Vec<McpOrigin>) -> Self {
        self.mcp_origins = origins;
        self
    }

    /// Check `host:port`, resolve it once, check every address and connect to a checked one.
    async fn open(&self, raw_host: &str, port: u16) -> Result<TcpStream, Denied> {
        let host = normalize_host(raw_host).ok_or(Denied::Invalid)?;
        if port == 0 {
            return Err(Denied::Invalid);
        }
        let blocked = |reason| Denied::Blocked(Blocked { host: host.clone(), port, reason });
        // exactly the host and port of one of the session's own MCP servers (PLQ-560)
        let pinned = self.mcp_origins.iter().any(|o| o.host == host && o.port == port);
        if !pinned && (host.parse::<IpAddr>().is_ok() || !self.allow.matches(&host)) {
            return Err(blocked(BlockReason::NotAllowed));
        }
        let addrs = match tokio::time::timeout(RESOLVE_TIMEOUT, self.resolver.resolve(&host, port)).await {
            Ok(Ok(a)) if !a.is_empty() => a,
            _ => return Err(Denied::Unreachable),
        };
        // one forbidden answer refuses the host: a name that points inside is never "mostly public"
        if let Some(kind) = addrs.iter().filter(|a| !(pinned && mcp_origin_may_reach(a.ip()))).find_map(|a| forbidden_address(a.ip())) {
            return Err(blocked(BlockReason::ForbiddenAddress(kind)));
        }
        for addr in addrs {
            if let Ok(Ok(s)) = tokio::time::timeout(CONNECT_TIMEOUT, self.dialer.dial(addr)).await {
                return Ok(s);
            }
        }
        Err(Denied::Unreachable)
    }
}

struct Shared {
    policy: ProxyPolicy,
    on_block: OnBlock,
    reported: Mutex<HashSet<Blocked>>,
    slots: Arc<Semaphore>,
    label: String,
}

impl Shared {
    fn report(&self, b: &Blocked) {
        tracing::info!(session = %self.label, host = %b.host, port = b.port, reason = %b.reason.describe(), "egress proxy refused a connection");
        let new = {
            let mut seen = self.reported.lock().unwrap_or_else(|e| e.into_inner());
            seen.len() < MAX_REPORTS && seen.insert(b.clone())
        };
        if new {
            (self.on_block)(b);
        }
    }
}

/// A running proxy. Dropping it stops the listeners and removes the unix socket; tunnels that
/// are already open run until either side closes.
pub struct EgressProxy {
    tcp: Option<SocketAddr>,
    socket: Option<PathBuf>,
    tasks: Vec<JoinHandle<()>>,
}

impl EgressProxy {
    /// Start the proxy: on a unix socket at `socket` (owner = the daemon; with `Some(uid)` the
    /// uid's group may connect) and, with `tcp`, on an ephemeral loopback port. Needs a tokio
    /// runtime. `label` names the session in logs.
    pub fn start(policy: ProxyPolicy, tcp: bool, socket: Option<(&Path, Option<u32>)>, label: &str, on_block: OnBlock) -> io::Result<Self> {
        let shared = Arc::new(Shared {
            policy,
            on_block,
            reported: Mutex::new(HashSet::new()),
            slots: Arc::new(Semaphore::new(MAX_CONNECTIONS)),
            label: label.to_string(),
        });
        let mut me = Self { tcp: None, socket: None, tasks: Vec::new() };
        if tcp {
            let std_listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
            std_listener.set_nonblocking(true)?;
            let listener = tokio::net::TcpListener::from_std(std_listener)?;
            me.tcp = Some(listener.local_addr()?);
            let sh = shared.clone();
            me.tasks.push(tokio::spawn(async move {
                loop {
                    match listener.accept().await {
                        Ok((stream, _)) => serve(stream, &sh),
                        Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
                    }
                }
            }));
        }
        #[cfg(unix)]
        if let Some((path, uid)) = socket {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::remove_file(path);
            let listener = tokio::net::UnixListener::bind(path)?;
            me.socket = Some(path.to_path_buf());
            if let Some(uid) = uid {
                nix::unistd::chown(path, None, Some(nix::unistd::Gid::from_raw(uid))).map_err(io::Error::from)?;
                std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o660))?;
            } else {
                std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
            }
            let sh = shared.clone();
            me.tasks.push(tokio::spawn(async move {
                loop {
                    match listener.accept().await {
                        Ok((stream, _)) => serve(stream, &sh),
                        Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
                    }
                }
            }));
        }
        #[cfg(not(unix))]
        let _ = socket;
        Ok(me)
    }

    pub fn tcp_addr(&self) -> Option<SocketAddr> {
        self.tcp
    }

    pub fn socket_path(&self) -> Option<&Path> {
        self.socket.as_deref()
    }

    /// The proxy variables of a session using this proxy (empty without a TCP listener).
    pub fn env(&self) -> Vec<(&'static str, String)> {
        self.tcp.map(proxy_env).unwrap_or_default()
    }
}

/// The proxy variables of a session whose proxy listens on `addr` (the daemon's loopback
/// listener, or the egress bridge inside a network-less sandbox).
pub fn proxy_env(addr: SocketAddr) -> Vec<(&'static str, String)> {
    let http = format!("http://{addr}");
    let socks = format!("socks5h://{addr}");
    vec![
        ("HTTP_PROXY", http.clone()),
        ("HTTPS_PROXY", http.clone()),
        ("http_proxy", http.clone()),
        ("https_proxy", http),
        ("ALL_PROXY", socks.clone()),
        ("all_proxy", socks),
        ("NO_PROXY", NO_PROXY.into()),
        ("no_proxy", NO_PROXY.into()),
    ]
}

impl Drop for EgressProxy {
    fn drop(&mut self) {
        for t in &self.tasks {
            t.abort();
        }
        if let Some(p) = &self.socket {
            let _ = std::fs::remove_file(p);
        }
    }
}

fn serve<S>(stream: S, sh: &Arc<Shared>)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let Ok(permit) = sh.slots.clone().try_acquire_owned() else { return };
    let sh = sh.clone();
    tokio::spawn(async move {
        let _permit = permit;
        let _ = handle(stream, &sh).await;
    });
}

async fn handle<S>(mut s: S, sh: &Shared) -> io::Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let mut first = [0u8; 1];
    match tokio::time::timeout(HANDSHAKE_TIMEOUT, s.read(&mut first)).await {
        Ok(Ok(1)) => {}
        _ => return Ok(()),
    }
    if first[0] == 0x05 {
        socks5(s, sh).await
    } else {
        http(s, first[0], sh).await
    }
}

// ---- HTTP -----------------------------------------------------------------------------------

fn find_head_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

/// Read up to the end of the request head; returns (head without the blank line, bytes after it).
async fn read_head<S: AsyncRead + Unpin>(s: &mut S, mut buf: Vec<u8>) -> io::Result<(Vec<u8>, Vec<u8>)> {
    loop {
        if let Some(i) = find_head_end(&buf) {
            let rest = buf.split_off(i + 4);
            buf.truncate(i);
            return Ok((buf, rest));
        }
        if buf.len() > MAX_HEAD {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "request head too large"));
        }
        let mut chunk = [0u8; 4096];
        let n = s.read(&mut chunk).await?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        buf.extend_from_slice(&chunk[..n]);
    }
}

/// Write an error answer and close politely: shut down our write half, then read and discard
/// what the client still sends (bounded in time and bytes) before the socket is dropped. Closing
/// with unread input makes some stacks (Windows always, Linux too) send a RST, and the client
/// may then lose the answer.
async fn reject<S>(s: &mut S, answer: &[u8]) -> io::Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    s.write_all(answer).await?;
    let _ = s.flush().await;
    let _ = s.shutdown().await;
    let mut sink = [0u8; 4096];
    let mut drained = 0usize;
    let _ = tokio::time::timeout(LINGER_TIMEOUT, async {
        while drained < LINGER_MAX_BYTES {
            match s.read(&mut sink).await {
                Ok(0) | Err(_) => break,
                Ok(n) => drained += n,
            }
        }
    })
    .await;
    Ok(())
}

fn reply(status: &str, body: &str) -> Vec<u8> {
    format!("HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).into_bytes()
}

/// `host:port` / `[v6]:port` / `host` (port optional).
fn split_authority(auth: &str) -> Option<(&str, Option<u16>)> {
    if let Some(rest) = auth.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        return match after {
            "" => Some((host, None)),
            p => Some((host, Some(p.strip_prefix(':')?.parse().ok()?))),
        };
    }
    match auth.rsplit_once(':') {
        Some((host, _)) if host.contains(':') => None,
        Some((host, port)) => Some((host, Some(port.parse().ok()?))),
        None => Some((auth, None)),
    }
}

/// Split an absolute-form `http://` target into (authority without userinfo, origin-form path).
fn absolute_http(target: &str) -> Option<(&str, String)> {
    let scheme = target.get(..7)?;
    if !scheme.eq_ignore_ascii_case("http://") {
        return None;
    }
    let rest = &target[7..];
    let end = rest.find(['/', '?']).unwrap_or(rest.len());
    let authority = &rest[..end];
    let authority = authority.rsplit_once('@').map_or(authority, |(_, a)| a);
    let path = match &rest[end..] {
        "" => "/".to_string(),
        p if p.starts_with('?') => format!("/{p}"),
        p => p.to_string(),
    };
    Some((authority, path))
}

const HOP_BY_HOP: &[&str] = &["proxy-connection", "proxy-authorization", "connection", "keep-alive"];

async fn http<S>(mut s: S, first: u8, sh: &Shared) -> io::Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let (head, rest) = match tokio::time::timeout(HANDSHAKE_TIMEOUT, read_head(&mut s, vec![first])).await {
        Ok(Ok(h)) => h,
        Ok(Err(e)) if e.kind() == io::ErrorKind::InvalidData => {
            return reject(&mut s, &reply("431 Request Header Fields Too Large", "Request head too large\n")).await;
        }
        _ => return Ok(()),
    };
    let Ok(head) = String::from_utf8(head) else {
        return reject(&mut s, &reply("400 Bad Request", "Malformed request\n")).await;
    };
    let mut lines = head.split("\r\n");
    let mut parts = lines.next().unwrap_or("").split(' ');
    let (Some(method), Some(target), Some(version), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return reject(&mut s, &reply("400 Bad Request", "Malformed request line\n")).await;
    };
    if !version.starts_with("HTTP/1.") {
        return reject(&mut s, &reply("505 HTTP Version Not Supported", "Only HTTP/1.x\n")).await;
    }
    let connect = method.eq_ignore_ascii_case("CONNECT");
    let (authority, path) = if connect {
        (target, String::new())
    } else {
        match absolute_http(target) {
            Some(t) => t,
            None => {
                return reject(&mut s, &reply("400 Bad Request", "The egress proxy forwards http:// URLs and CONNECT tunnels only\n")).await;
            }
        }
    };
    let (host, port) = match split_authority(authority) {
        Some((h, Some(p))) => (h, p),
        Some((h, None)) if !connect => (h, 80),
        _ => return reject(&mut s, &reply("400 Bad Request", "Malformed target host\n")).await,
    };
    let mut up = match sh.policy.open(host, port).await {
        Ok(up) => up,
        Err(Denied::Invalid) => return reject(&mut s, &reply("400 Bad Request", "Malformed target host\n")).await,
        Err(Denied::Unreachable) => return reject(&mut s, &reply("502 Bad Gateway", "The egress proxy could not reach the host\n")).await,
        Err(Denied::Blocked(b)) => {
            sh.report(&b);
            let body = format!("Hive5 egress proxy: {} blocked ({})\n", host_port(&b.host, b.port), b.reason.describe());
            return reject(&mut s, &reply("403 Forbidden", &body)).await;
        }
    };
    if connect {
        s.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").await?;
    } else {
        let mut out = format!("{method} {path} {version}\r\n");
        for line in lines {
            let name = line.split(':').next().unwrap_or("").trim();
            if !HOP_BY_HOP.iter().any(|h| name.eq_ignore_ascii_case(h)) {
                out.push_str(line);
                out.push_str("\r\n");
            }
        }
        // one request per connection: the next request may go to another host
        out.push_str("Connection: close\r\n\r\n");
        up.write_all(out.as_bytes()).await?;
    }
    if !rest.is_empty() {
        up.write_all(&rest).await?;
    }
    if connect {
        return tokio::io::copy_bidirectional(&mut s, &mut up).await.map(|_| ());
    }
    forward_one_response(s, up).await
}

/// Plain HTTP: one request per client connection. The request went upstream with `Connection:
/// close`, but a server may still answer `keep-alive` (Node's SSE responses do, PLQ-560), and the
/// client would then send its next request, in proxy form, on this connection straight to the
/// upstream, which rejects it. So the response head is rewritten to `Connection: close` as well.
/// Informational answers (`100 Continue`) pass unchanged; `101 Switching Protocols` and everything
/// after a final head is copied as it is.
async fn forward_one_response<S>(s: S, up: TcpStream) -> io::Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let (mut cr, mut cw) = tokio::io::split(s);
    let (mut ur, mut uw) = up.into_split();
    let upload = async {
        let _ = tokio::io::copy(&mut cr, &mut uw).await;
        let _ = uw.shutdown().await;
    };
    let download = async {
        let mut buf = Vec::new();
        loop {
            let Ok((head, rest)) = read_head(&mut ur, std::mem::take(&mut buf)).await else { break };
            let (head, more) = response_head(&head);
            if cw.write_all(&head).await.is_err() {
                break;
            }
            if more {
                buf = rest;
                continue;
            }
            if cw.write_all(&rest).await.is_ok() {
                let _ = tokio::io::copy(&mut ur, &mut cw).await;
            }
            break;
        }
        let _ = cw.shutdown().await;
    };
    tokio::pin!(download);
    tokio::select! {
        () = &mut download => {}
        () = upload => download.await,
    }
    Ok(())
}

/// A response head (without the blank line) as the client gets it, with the blank line, and
/// whether another head follows (`1xx` other than `101`). Final heads lose their `Connection`,
/// `Keep-Alive` and `Proxy-Connection` headers and get `Connection: close`.
fn response_head(head: &[u8]) -> (Vec<u8>, bool) {
    let status = head.split(|b| *b == b' ').nth(1).unwrap_or_default();
    let informational = status.len() == 3 && status[0] == b'1';
    let mut out = Vec::with_capacity(head.len() + 24);
    if informational || status == b"101" {
        out.extend_from_slice(head);
        out.extend_from_slice(b"\r\n\r\n");
        return (out, informational && status != b"101");
    }
    for (i, line) in head.split(|b| *b == b'\n').enumerate() {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        let name = line.split(|b| *b == b':').next().unwrap_or_default();
        let name = String::from_utf8_lossy(name);
        if i > 0 && ["connection", "keep-alive", "proxy-connection"].iter().any(|h| name.trim().eq_ignore_ascii_case(h)) {
            continue;
        }
        out.extend_from_slice(line);
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(b"Connection: close\r\n\r\n");
    (out, false)
}

// ---- SOCKS5 (RFC 1928, no authentication, CONNECT only) ---------------------------------------

const SOCKS_OK: u8 = 0x00;
const SOCKS_FAILURE: u8 = 0x01;
const SOCKS_NOT_ALLOWED: u8 = 0x02;
const SOCKS_HOST_UNREACHABLE: u8 = 0x04;
const SOCKS_COMMAND_NOT_SUPPORTED: u8 = 0x07;
const SOCKS_ADDRESS_NOT_SUPPORTED: u8 = 0x08;

fn socks_reply(code: u8) -> [u8; 10] {
    [0x05, code, 0x00, 0x01, 0, 0, 0, 0, 0, 0]
}

/// The SOCKS5 greeting and request after the version byte: (host, port) or a reply code.
async fn socks_request<S>(s: &mut S) -> io::Result<Result<(String, u16), u8>>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let n = s.read_u8().await? as usize;
    let mut methods = vec![0u8; n];
    s.read_exact(&mut methods).await?;
    if !methods.contains(&0x00) {
        reject(s, &[0x05, 0xff]).await?;
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    s.write_all(&[0x05, 0x00]).await?;
    let mut hdr = [0u8; 4];
    s.read_exact(&mut hdr).await?;
    if hdr[0] != 0x05 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let host = match hdr[3] {
        0x01 => {
            let mut a = [0u8; 4];
            s.read_exact(&mut a).await?;
            std::net::Ipv4Addr::from(a).to_string()
        }
        0x03 => {
            let len = s.read_u8().await? as usize;
            let mut name = vec![0u8; len];
            s.read_exact(&mut name).await?;
            match String::from_utf8(name) {
                Ok(n) => n,
                Err(_) => return Ok(Err(SOCKS_ADDRESS_NOT_SUPPORTED)),
            }
        }
        0x04 => {
            let mut a = [0u8; 16];
            s.read_exact(&mut a).await?;
            std::net::Ipv6Addr::from(a).to_string()
        }
        _ => return Ok(Err(SOCKS_ADDRESS_NOT_SUPPORTED)),
    };
    let port = s.read_u16().await?;
    if hdr[1] != 0x01 {
        return Ok(Err(SOCKS_COMMAND_NOT_SUPPORTED));
    }
    Ok(Ok((host, port)))
}

async fn socks5<S>(mut s: S, sh: &Shared) -> io::Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let (host, port) = match tokio::time::timeout(HANDSHAKE_TIMEOUT, socks_request(&mut s)).await {
        Ok(Ok(Ok(target))) => target,
        Ok(Ok(Err(code))) => return reject(&mut s, &socks_reply(code)).await,
        _ => return Ok(()),
    };
    let mut up = match sh.policy.open(&host, port).await {
        Ok(up) => up,
        Err(Denied::Invalid) => return reject(&mut s, &socks_reply(SOCKS_FAILURE)).await,
        Err(Denied::Unreachable) => return reject(&mut s, &socks_reply(SOCKS_HOST_UNREACHABLE)).await,
        Err(Denied::Blocked(b)) => {
            sh.report(&b);
            return reject(&mut s, &socks_reply(SOCKS_NOT_ALLOWED)).await;
        }
    };
    s.write_all(&socks_reply(SOCKS_OK)).await?;
    tokio::io::copy_bidirectional(&mut s, &mut up).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use tokio::io::{AsyncBufReadExt, BufReader};
    use tokio::net::TcpListener;

    use super::*;

    /// A fixed name table (no DNS).
    struct FakeResolver(HashMap<String, Vec<IpAddr>>);

    impl Resolver for FakeResolver {
        fn resolve<'a>(&'a self, host: &'a str, port: u16) -> BoxFuture<'a, io::Result<Vec<SocketAddr>>> {
            let r = self.0.get(host).map(|ips| ips.iter().map(|ip| SocketAddr::new(*ip, port)).collect()).ok_or_else(|| io::ErrorKind::NotFound.into());
            Box::pin(async move { r })
        }
    }

    /// Connects every (checked, public) address to the local upstream and records it.
    struct ToUpstream {
        upstream: SocketAddr,
        dialed: Mutex<Vec<SocketAddr>>,
    }

    impl Dialer for ToUpstream {
        fn dial(&self, addr: SocketAddr) -> BoxFuture<'_, io::Result<TcpStream>> {
            self.dialed.lock().unwrap().push(addr);
            Box::pin(TcpStream::connect(self.upstream))
        }
    }

    /// Local upstream: answers every request with the request head it received (as the body).
    async fn upstream() -> SocketAddr {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let (s, _) = l.accept().await.unwrap();
                tokio::spawn(async move {
                    let mut r = BufReader::new(s);
                    let mut head = String::new();
                    loop {
                        let mut line = String::new();
                        if r.read_line(&mut line).await.unwrap_or(0) == 0 || line == "\r\n" {
                            break;
                        }
                        head.push_str(&line);
                    }
                    let resp = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{head}", head.len());
                    let _ = r.get_mut().write_all(resp.as_bytes()).await;
                });
            }
        });
        addr
    }

    struct Fixture {
        proxy: EgressProxy,
        dialer: Arc<ToUpstream>,
        blocked: Arc<Mutex<Vec<Blocked>>>,
    }

    async fn fixture(allow: &[&str], names: &[(&str, &str)]) -> Fixture {
        fixture_with(allow, names, vec![]).await
    }

    async fn fixture_with(allow: &[&str], names: &[(&str, &str)], mcp: Vec<McpOrigin>) -> Fixture {
        let up = upstream().await;
        let mut table: HashMap<String, Vec<IpAddr>> = HashMap::new();
        for (n, ip) in names {
            table.entry(n.to_string()).or_default().push(ip.parse().unwrap());
        }
        let dialer = Arc::new(ToUpstream { upstream: up, dialed: Mutex::new(vec![]) });
        let policy = ProxyPolicy::with_network(Allowlist::parse(allow).unwrap(), Arc::new(FakeResolver(table)), dialer.clone()).with_mcp_origins(mcp);
        let blocked = Arc::new(Mutex::new(Vec::new()));
        let b2 = blocked.clone();
        let proxy = EgressProxy::start(policy, true, None, "test", Arc::new(move |b: &Blocked| b2.lock().unwrap().push(b.clone()))).unwrap();
        Fixture { proxy, dialer, blocked }
    }

    async fn roundtrip(addr: SocketAddr, req: &[u8]) -> String {
        let mut s = TcpStream::connect(addr).await.unwrap();
        s.write_all(req).await.unwrap();
        let mut out = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), s.read_to_end(&mut out)).await;
        String::from_utf8_lossy(&out).into_owned()
    }

    const PUBLIC: &str = "93.184.215.14";

    #[tokio::test]
    async fn connect_to_an_allowed_public_host_is_tunneled() {
        let f = fixture(&["example.com"], &[("example.com", PUBLIC)]).await;
        let addr = f.proxy.tcp_addr().unwrap();
        let mut s = TcpStream::connect(addr).await.unwrap();
        s.write_all(b"CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n").await.unwrap();
        let mut buf = vec![0u8; 39];
        s.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"HTTP/1.1 200 Connection Established\r\n\r\n");
        // the tunnel is transparent: speak HTTP to the upstream through it
        s.write_all(b"GET /through HTTP/1.1\r\nHost: example.com\r\n\r\n").await.unwrap();
        let mut out = Vec::new();
        s.read_to_end(&mut out).await.unwrap();
        assert!(String::from_utf8_lossy(&out).contains("GET /through HTTP/1.1"));
        assert_eq!(*f.dialer.dialed.lock().unwrap(), vec![SocketAddr::new(PUBLIC.parse().unwrap(), 443)]);
        assert!(f.blocked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn hosts_off_the_allowlist_are_refused_and_reported_once() {
        let f = fixture(&["*.github.com"], &[("evil.example", PUBLIC), ("api.github.com", PUBLIC)]).await;
        let addr = f.proxy.tcp_addr().unwrap();
        for _ in 0..3 {
            let r = roundtrip(addr, b"CONNECT evil.example:443 HTTP/1.1\r\n\r\n").await;
            assert!(r.starts_with("HTTP/1.1 403 Forbidden"), "{r}");
            assert!(r.contains("evil.example:443 blocked (not on the network allowlist)"));
        }
        // the apex of a wildcard is not covered
        let r = roundtrip(addr, b"CONNECT github.com:443 HTTP/1.1\r\n\r\n").await;
        assert!(r.starts_with("HTTP/1.1 403"));
        assert!(f.dialer.dialed.lock().unwrap().is_empty(), "nothing was dialed");
        let b = f.blocked.lock().unwrap().clone();
        assert_eq!(b.len(), 2, "one report per distinct refusal: {b:?}");
        assert_eq!(b[0], Blocked { host: "evil.example".into(), port: 443, reason: BlockReason::NotAllowed });
        assert_eq!(b[0].message(), "Network: blocked a connection to evil.example:443 (not on the network allowlist).");
    }

    #[tokio::test]
    async fn ip_literals_never_match_the_allowlist() {
        let f = fixture(&["example.com"], &[]).await;
        let addr = f.proxy.tcp_addr().unwrap();
        for req in [
            &b"CONNECT 93.184.215.14:443 HTTP/1.1\r\n\r\n"[..],
            b"CONNECT [2606:4700::1111]:443 HTTP/1.1\r\n\r\n",
            b"GET http://127.0.0.1:3560/ HTTP/1.1\r\n\r\n",
        ] {
            let r = roundtrip(addr, req).await;
            assert!(r.starts_with("HTTP/1.1 403"), "{r}");
        }
        assert!(f.dialer.dialed.lock().unwrap().is_empty());
        let hosts: Vec<String> = f.blocked.lock().unwrap().iter().map(|b| b.host.clone()).collect();
        assert_eq!(hosts, vec!["93.184.215.14", "2606:4700::1111", "127.0.0.1"]);
    }

    #[tokio::test]
    async fn allowed_names_that_resolve_inside_are_refused_after_resolution() {
        // DNS rebinding: an allowed name answering with a loopback / metadata / mapped address
        let f = fixture(
            &["*.example.com"],
            &[
                ("loop.example.com", "127.0.0.1"),
                ("meta.example.com", "169.254.169.254"),
                ("mapped.example.com", "::ffff:10.0.0.5"),
                ("mixed.example.com", PUBLIC),
                ("mixed.example.com", "192.168.0.10"),
                ("cgnat.example.com", "100.64.0.9"),
                ("alibaba.example.com", "100.100.100.200"),
                ("v6.example.com", "fd00:ec2::254"),
            ],
        )
        .await;
        let addr = f.proxy.tcp_addr().unwrap();
        for (host, why) in [
            ("loop", "loopback"),
            ("meta", "cloud metadata"),
            ("mapped", "private"),
            ("mixed", "private"),
            ("cgnat", "carrier-grade NAT"),
            ("alibaba", "cloud metadata"),
            ("v6", "cloud metadata"),
        ] {
            let r = roundtrip(addr, format!("CONNECT {host}.example.com:443 HTTP/1.1\r\n\r\n").as_bytes()).await;
            assert!(r.starts_with("HTTP/1.1 403"), "{host}: {r}");
            assert!(r.contains(&format!("resolves to a {why} address")), "{host}: {r}");
        }
        assert!(f.dialer.dialed.lock().unwrap().is_empty(), "a forbidden answer is never dialed");
    }

    #[tokio::test]
    async fn the_sessions_mcp_origins_pass_on_loopback_lan_and_tailnet_and_nothing_else_does() {
        // PLQ-560: exactly host:port of the session's own MCP servers, also on private addresses
        let origin = |h: &str, p: u16| McpOrigin { host: h.into(), port: p };
        let f = fixture_with(
            &["example.com"],
            &[
                // the system resolver answers IP literals with themselves
                ("127.0.0.1", "127.0.0.1"),
                ("100.101.102.103", "100.101.102.103"),
                ("192.168.1.20", "192.168.1.20"),
                ("localhost", "127.0.0.1"),
                ("hive.lan", "192.168.1.20"),
                ("hive.example-a.ts.net", "100.101.102.103"),
                ("meta.internal", "169.254.169.254"),
            ],
            vec![
                origin("127.0.0.1", 8787),
                origin("localhost", 8787),
                origin("hive.lan", 3000),
                origin("hive.example-a.ts.net", 443),
                origin("100.101.102.103", 8080),
                origin("meta.internal", 80),
            ],
        )
        .await;
        let addr = f.proxy.tcp_addr().unwrap();
        for (req, dialed) in [
            ("CONNECT 127.0.0.1:8787 HTTP/1.1\r\n\r\n", "127.0.0.1:8787"),
            ("CONNECT localhost:8787 HTTP/1.1\r\n\r\n", "127.0.0.1:8787"),
            ("CONNECT hive.lan:3000 HTTP/1.1\r\n\r\n", "192.168.1.20:3000"),
            ("CONNECT hive.example-a.ts.net:443 HTTP/1.1\r\n\r\n", "100.101.102.103:443"),
        ] {
            f.dialer.dialed.lock().unwrap().clear();
            let r = roundtrip(addr, req.as_bytes()).await;
            assert!(r.starts_with("HTTP/1.1 200 Connection Established"), "{req}: {r}");
            assert_eq!(*f.dialer.dialed.lock().unwrap(), vec![dialed.parse::<SocketAddr>().unwrap()], "{req}");
        }
        // plain HTTP to a pinned IP literal (a server on a tailnet address without TLS)
        let r = roundtrip(addr, b"POST http://100.101.102.103:8080/mcp/run HTTP/1.1\r\nHost: 100.101.102.103:8080\r\nContent-Length: 0\r\n\r\n").await;
        assert!(r.starts_with("HTTP/1.1 200 OK") && r.contains("POST /mcp/run HTTP/1.1"), "{r}");
        f.dialer.dialed.lock().unwrap().clear();
        // another port of the same host, another loopback port, a metadata origin: refused
        for (req, why) in [
            ("CONNECT 127.0.0.1:5432 HTTP/1.1\r\n\r\n", "not on the network allowlist"),
            ("CONNECT localhost:22 HTTP/1.1\r\n\r\n", "not on the network allowlist"),
            ("CONNECT hive.lan:22 HTTP/1.1\r\n\r\n", "not on the network allowlist"),
            ("CONNECT 192.168.1.20:3000 HTTP/1.1\r\n\r\n", "not on the network allowlist"),
            ("CONNECT meta.internal:80 HTTP/1.1\r\n\r\n", "resolves to a cloud metadata address"),
        ] {
            let r = roundtrip(addr, req.as_bytes()).await;
            assert!(r.starts_with("HTTP/1.1 403") && r.contains(why), "{req}: {r}");
        }
        assert!(f.dialer.dialed.lock().unwrap().is_empty(), "nothing else was dialed");
    }

    #[tokio::test]
    async fn plain_http_is_forwarded_in_origin_form_without_proxy_headers() {
        let f = fixture(&["example.com"], &[("example.com", PUBLIC)]).await;
        let addr = f.proxy.tcp_addr().unwrap();
        let r = roundtrip(
            addr,
            b"GET http://user:secret@Example.com/a/b?x=1 HTTP/1.1\r\nHost: example.com\r\nProxy-Authorization: Basic c2VjcmV0\r\nProxy-Connection: keep-alive\r\nAccept: */*\r\n\r\n",
        )
        .await;
        assert!(r.starts_with("HTTP/1.1 200 OK"), "{r}");
        assert!(r.contains("GET /a/b?x=1 HTTP/1.1\r\n"), "{r}");
        assert!(r.contains("Host: example.com\r\n"));
        assert!(r.contains("Accept: */*\r\n"));
        assert!(r.contains("Connection: close\r\n"));
        assert!(!r.to_ascii_lowercase().contains("proxy-"), "{r}");
        assert!(!r.contains("secret"));
        assert_eq!(*f.dialer.dialed.lock().unwrap(), vec![SocketAddr::new(PUBLIC.parse().unwrap(), 80)]);
        // https:// in absolute form is not forwarded (clients use CONNECT for TLS)
        let r = roundtrip(addr, b"GET https://example.com/ HTTP/1.1\r\n\r\n").await;
        assert!(r.starts_with("HTTP/1.1 400"), "{r}");
    }

    #[test]
    fn response_heads_close_the_connection() {
        let (h, more) =
            response_head(b"HTTP/1.1 200 OK\r\nconnection: keep-alive\r\nContent-Type: text/event-stream\r\nKeep-Alive: timeout=5\r\ncontent-length: 3");
        assert!(!more);
        assert_eq!(String::from_utf8(h).unwrap(), "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\ncontent-length: 3\r\nConnection: close\r\n\r\n");
        let (h, more) = response_head(b"HTTP/1.1 100 Continue");
        assert!(more);
        assert_eq!(h, b"HTTP/1.1 100 Continue\r\n\r\n");
        let (h, more) = response_head(b"HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket");
        assert!(!more, "after 101 the bytes are the new protocol");
        assert!(String::from_utf8(h).unwrap().contains("Connection: Upgrade"));
    }

    #[tokio::test]
    async fn a_keep_alive_answer_to_plain_http_is_turned_into_connection_close() {
        // an upstream that answers keep-alive (as Node's SSE responses do) and keeps the socket open
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up = l.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = s.read(&mut buf).await;
            s.write_all(b"HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nconnection: keep-alive\r\ncontent-length: 2\r\n\r\nok").await.unwrap();
            // keeps reading: a second request would land here
            while s.read(&mut buf).await.unwrap_or(0) > 0 {}
        });
        let dialer = Arc::new(ToUpstream { upstream: up, dialed: Mutex::new(vec![]) });
        let mut table = HashMap::new();
        table.insert("example.com".to_string(), vec![PUBLIC.parse().unwrap()]);
        let policy = ProxyPolicy::with_network(Allowlist::parse(&["example.com"]).unwrap(), Arc::new(FakeResolver(table)), dialer);
        let proxy = EgressProxy::start(policy, true, None, "test", Arc::new(|_: &Blocked| {})).unwrap();
        let mut c = TcpStream::connect(proxy.tcp_addr().unwrap()).await.unwrap();
        c.write_all(b"POST http://example.com/mcp HTTP/1.1\r\nHost: example.com\r\nProxy-Connection: Keep-Alive\r\nContent-Length: 2\r\n\r\n{}").await.unwrap();
        let mut got = vec![0u8; 512];
        let mut n = 0;
        while !String::from_utf8_lossy(&got[..n]).ends_with("ok") {
            let r = tokio::time::timeout(Duration::from_secs(5), c.read(&mut got[n..])).await.unwrap().unwrap();
            assert!(r > 0, "closed early: {}", String::from_utf8_lossy(&got[..n]));
            n += r;
        }
        assert_eq!(String::from_utf8_lossy(&got[..n]), "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\ncontent-length: 2\r\nConnection: close\r\n\r\nok");
        // the client closes as told; the proxy ends both sides
        c.shutdown().await.unwrap();
        let mut rest = Vec::new();
        tokio::time::timeout(Duration::from_secs(5), c.read_to_end(&mut rest)).await.unwrap().unwrap();
        assert!(rest.is_empty());
    }

    #[tokio::test]
    async fn malformed_requests_get_an_error() {
        let f = fixture(&["example.com"], &[]).await;
        let addr = f.proxy.tcp_addr().unwrap();
        assert!(roundtrip(addr, b"CONNECT example.com HTTP/1.1\r\n\r\n").await.starts_with("HTTP/1.1 400"));
        assert!(roundtrip(addr, b"CONNECT bad host:1 HTTP/1.1\r\n\r\n").await.starts_with("HTTP/1.1 400"));
        assert!(roundtrip(addr, b"CONNECT a..b:1 HTTP/1.1\r\n\r\n").await.starts_with("HTTP/1.1 400"));
        assert!(roundtrip(addr, b"GET / HTTP/2\r\n\r\n").await.starts_with("HTTP/1.1 505"));
        // unknown name on the allowlist: 502, nothing reported
        assert!(roundtrip(addr, b"CONNECT example.com:443 HTTP/1.1\r\n\r\n").await.starts_with("HTTP/1.1 502"));
        let mut huge = b"GET http://example.com/ HTTP/1.1\r\n".to_vec();
        // well past the limit: the proxy stops reading with input still pending and must not
        // reset the connection before the client got the answer (lingering close)
        huge.extend(std::iter::repeat_n(b'a', MAX_HEAD + 64 * 1024));
        assert!(roundtrip(addr, &huge).await.starts_with("HTTP/1.1 431"));
        assert!(f.blocked.lock().unwrap().is_empty());
    }

    async fn socks_connect(addr: SocketAddr, target: &[u8]) -> (TcpStream, u8) {
        let mut s = TcpStream::connect(addr).await.unwrap();
        s.write_all(&[0x05, 0x01, 0x00]).await.unwrap();
        let mut hello = [0u8; 2];
        s.read_exact(&mut hello).await.unwrap();
        assert_eq!(hello, [0x05, 0x00]);
        s.write_all(target).await.unwrap();
        let mut rep = [0u8; 10];
        s.read_exact(&mut rep).await.unwrap();
        assert_eq!(rep[0], 0x05);
        (s, rep[1])
    }

    fn socks_domain(name: &str, port: u16) -> Vec<u8> {
        let mut v = vec![0x05, 0x01, 0x00, 0x03, name.len() as u8];
        v.extend_from_slice(name.as_bytes());
        v.extend_from_slice(&port.to_be_bytes());
        v
    }

    #[tokio::test]
    async fn socks5_connect_follows_the_same_rules() {
        let f = fixture(&["example.com", "*.example.org"], &[("example.com", PUBLIC), ("in.example.org", "10.0.0.1")]).await;
        let addr = f.proxy.tcp_addr().unwrap();
        let (mut s, code) = socks_connect(addr, &socks_domain("example.com", 80)).await;
        assert_eq!(code, SOCKS_OK);
        s.write_all(b"GET /socks HTTP/1.1\r\nHost: example.com\r\n\r\n").await.unwrap();
        let mut out = Vec::new();
        s.read_to_end(&mut out).await.unwrap();
        assert!(String::from_utf8_lossy(&out).contains("GET /socks HTTP/1.1"));

        assert_eq!(socks_connect(addr, &socks_domain("other.example", 443)).await.1, SOCKS_NOT_ALLOWED);
        assert_eq!(socks_connect(addr, &socks_domain("in.example.org", 443)).await.1, SOCKS_NOT_ALLOWED);
        // socks5:// (client-side resolution) sends an IP: refused, use socks5h://
        assert_eq!(socks_connect(addr, &[0x05, 0x01, 0x00, 0x01, 93, 184, 215, 14, 0x01, 0xbb]).await.1, SOCKS_NOT_ALLOWED);
        // BIND / UDP ASSOCIATE are not supported
        let mut bind = socks_domain("example.com", 80);
        bind[1] = 0x02;
        assert_eq!(socks_connect(addr, &bind).await.1, SOCKS_COMMAND_NOT_SUPPORTED);
        let reasons: Vec<BlockReason> = f.blocked.lock().unwrap().iter().map(|b| b.reason.clone()).collect();
        assert_eq!(reasons, vec![BlockReason::NotAllowed, BlockReason::ForbiddenAddress("private"), BlockReason::NotAllowed]);
        assert_eq!(f.dialer.dialed.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn socks5_without_the_no_auth_method_is_refused() {
        let f = fixture(&["example.com"], &[]).await;
        let mut s = TcpStream::connect(f.proxy.tcp_addr().unwrap()).await.unwrap();
        s.write_all(&[0x05, 0x01, 0x02]).await.unwrap();
        let mut out = Vec::new();
        s.read_to_end(&mut out).await.unwrap();
        assert_eq!(out, vec![0x05, 0xff]);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_unix_socket_serves_the_same_proxy_and_is_removed_on_drop() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("egress.sock");
        let up = upstream().await;
        let dialer = Arc::new(ToUpstream { upstream: up, dialed: Mutex::new(vec![]) });
        let resolver = FakeResolver(HashMap::from([("example.com".to_string(), vec![PUBLIC.parse().unwrap()])]));
        let policy = ProxyPolicy::with_network(Allowlist::parse(&["example.com"]).unwrap(), Arc::new(resolver), dialer);
        let proxy = EgressProxy::start(policy, false, Some((&path, None)), "test", Arc::new(|_: &Blocked| {})).unwrap();
        assert!(proxy.tcp_addr().is_none());
        assert!(proxy.env().is_empty(), "no TCP listener, no proxy variables");
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        let mut s = tokio::net::UnixStream::connect(&path).await.unwrap();
        s.write_all(b"GET http://example.com/u HTTP/1.1\r\nHost: example.com\r\n\r\n").await.unwrap();
        let mut out = Vec::new();
        s.read_to_end(&mut out).await.unwrap();
        assert!(String::from_utf8_lossy(&out).contains("GET /u HTTP/1.1"));
        drop(proxy);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn env_points_every_proxy_variable_at_the_loopback_listener() {
        let f = fixture(&["example.com"], &[]).await;
        let addr = f.proxy.tcp_addr().unwrap();
        assert!(addr.ip().is_loopback());
        let env: HashMap<&str, String> = f.proxy.env().into_iter().collect();
        assert_eq!(env["HTTPS_PROXY"], format!("http://{addr}"));
        assert_eq!(env["http_proxy"], format!("http://{addr}"));
        assert_eq!(env["ALL_PROXY"], format!("socks5h://{addr}"));
        assert_eq!(env["NO_PROXY"], NO_PROXY);
        assert_eq!(env.len(), 8);
    }

    #[test]
    fn authority_and_target_parsing() {
        assert_eq!(split_authority("a.com:443"), Some(("a.com", Some(443))));
        assert_eq!(split_authority("a.com"), Some(("a.com", None)));
        assert_eq!(split_authority("[::1]:80"), Some(("::1", Some(80))));
        assert_eq!(split_authority("[::1]"), Some(("::1", None)));
        assert_eq!(split_authority("::1:80"), None);
        assert_eq!(split_authority("a.com:x"), None);
        assert_eq!(split_authority("a.com:70000"), None);
        assert_eq!(absolute_http("http://a.com"), Some(("a.com", "/".into())));
        assert_eq!(absolute_http("HTTP://u:p@a.com:8080?q"), Some(("a.com:8080", "/?q".into())));
        assert_eq!(absolute_http("/relative"), None);
        assert_eq!(absolute_http("ftp://a.com/"), None);
    }
}
