use std::collections::HashSet;
use std::io;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};

use tokio::net::TcpStream;

use crate::egress::{Allowlist, BoxFuture, Dialer, EgressProxy, McpOrigin, ProxyPolicy, Resolver, SystemResolver};
use crate::environment::RunningApp;

const APP_HOSTS: [&str; 2] = ["127.0.0.1", "localhost"];

struct AppResolver;

impl Resolver for AppResolver {
    fn resolve<'a>(&'a self, host: &'a str, port: u16) -> BoxFuture<'a, io::Result<Vec<SocketAddr>>> {
        if APP_HOSTS.contains(&host) {
            return Box::pin(async move { Ok(vec![SocketAddr::from((Ipv4Addr::LOCALHOST, port))]) });
        }
        SystemResolver.resolve(host, port)
    }
}

struct AppDialer {
    app: SocketAddr,
}

impl Dialer for AppDialer {
    fn dial(&self, addr: SocketAddr) -> BoxFuture<'_, io::Result<TcpStream>> {
        Box::pin(TcpStream::connect(if addr.ip().is_loopback() { self.app } else { addr }))
    }
}

fn host_and_port(url: &str) -> Option<(String, u16)> {
    let url = reqwest::Url::parse(url).ok()?;
    Some((crate::egress::normalize_host(url.host_str()?)?, url.port_or_known_default()?))
}

pub struct Reach {
    app_port: u16,
    allow: Allowlist,
    ports: Vec<u16>,
    refused: Mutex<HashSet<(String, u16)>>,
}

impl Reach {
    fn new(app: &RunningApp, ports: Vec<u16>) -> io::Result<Self> {
        let allow = Allowlist::parse(&app.allowed_hosts).map_err(io::Error::other)?;
        Ok(Self { app_port: app.app_port, allow, ports, refused: Mutex::default() })
    }

    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.app_port)
    }

    pub fn allows(&self, url: &str) -> bool {
        let Some((host, port)) = host_and_port(url) else { return false };
        if port == self.app_port && APP_HOSTS.contains(&host.as_str()) {
            return true;
        }
        let refused = self.refused.lock().unwrap_or_else(std::sync::PoisonError::into_inner).contains(&(host.clone(), port));
        !refused && self.ports.contains(&port) && self.allow.matches(&host)
    }

    fn refuse(&self, host: &str, port: u16) {
        self.refused.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert((host.to_string(), port));
    }
}

pub struct Gate {
    proxy: EgressProxy,
    pub reach: Arc<Reach>,
}

impl Gate {
    pub fn open(app: &RunningApp, ports: &[u16], label: &str) -> io::Result<Self> {
        let reach = Arc::new(Reach::new(app, ports.to_vec())?);
        let app_origins = APP_HOSTS.map(|host| McpOrigin { host: host.into(), port: app.app_port }).to_vec();
        let dialer = AppDialer { app: SocketAddr::from((Ipv4Addr::LOCALHOST, app.device_port)) };
        let policy =
            ProxyPolicy::with_network(reach.allow.clone(), Arc::new(AppResolver), Arc::new(dialer)).with_ports(ports.to_vec()).with_mcp_origins(app_origins);
        let seen = reach.clone();
        let on_block = Arc::new(move |b: &crate::egress::Blocked| seen.refuse(&b.host, b.port));
        Ok(Self { proxy: EgressProxy::start(policy, true, None, label, on_block)?, reach })
    }

    pub fn proxy_address(&self) -> io::Result<SocketAddr> {
        self.proxy.tcp_addr().ok_or_else(|| io::Error::other("the browser proxy has no address"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_application_and_the_allowed_hosts_are_reachable() {
        let app =
            RunningApp { app_port: 3000, device_port: 41000, allowed_hosts: vec!["example.com".into()], browser: true, cwd: std::path::PathBuf::from("/tmp") };
        let reach = Reach::new(&app, vec![443]).unwrap();
        for url in ["http://127.0.0.1:3000/a", "http://localhost:3000/", "ws://127.0.0.1:3000/hmr", "https://example.com/x"] {
            assert!(reach.allows(url), "{url}");
        }
        for url in [
            "http://127.0.0.1:41000/",
            "http://127.0.0.1:3001/",
            "http://[::1]:3000/",
            "http://127.0.0.2:3000/",
            "http://example.com/",
            "https://www.example.com/",
            "file:///etc/passwd",
            "chrome://version",
            "about:blank",
        ] {
            assert!(!reach.allows(url), "{url}");
        }
        reach.refuse("example.com", 443);
        assert!(!reach.allows("https://example.com/x"), "a name that led to a local address is reported as blocked");
    }
}
