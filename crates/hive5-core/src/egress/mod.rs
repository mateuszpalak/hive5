mod proxy;

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

pub use proxy::{proxy_env, BlockReason, Blocked, BoxFuture, Dialer, DirectDialer, EgressProxy, OnBlock, ProxyPolicy, Resolver, SystemResolver};

pub const DEFAULT_ALLOWLIST: &[&str] = &[
    "anthropic.com",
    "*.anthropic.com",
    "claude.ai",
    "*.claude.ai",
    "claude.com",
    "*.claude.com",
    "openai.com",
    "*.openai.com",
    "chatgpt.com",
    "*.chatgpt.com",
    "github.com",
    "*.github.com",
    "*.githubusercontent.com",
    "gitlab.com",
    "*.gitlab.com",
    "bitbucket.org",
    "*.bitbucket.org",
    "codeberg.org",
    "registry.npmjs.org",
    "registry.yarnpkg.com",
    "repo.yarnpkg.com",
    "pypi.org",
    "files.pythonhosted.org",
    "crates.io",
    "*.crates.io",
    "proxy.golang.org",
    "sum.golang.org",
    "rubygems.org",
    "*.rubygems.org",
    "repo.maven.apache.org",
    "repo1.maven.org",
    "plugins.gradle.org",
    "services.gradle.org",
    "api.nuget.org",
    "repo.packagist.org",
];

pub const MAX_ALLOWLIST: usize = 512;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Allowlist {
    exact: Vec<String>,
    suffixes: Vec<String>,
}

impl Allowlist {
    pub fn parse<S: AsRef<str>>(entries: &[S]) -> Result<Self, String> {
        if entries.len() > MAX_ALLOWLIST {
            return Err(format!("The network allowlist has too many entries (max. {MAX_ALLOWLIST})"));
        }
        let mut out = Self::default();
        for e in entries {
            let raw = e.as_ref().trim();
            let (wild, name) = match raw.strip_prefix("*.") {
                Some(rest) => (true, rest),
                None => (false, raw),
            };
            let Some(host) = normalize_host(name) else {
                return Err(format!("Invalid network allowlist entry: {}", printable(raw)));
            };
            if host.parse::<IpAddr>().is_ok() {
                return Err(format!("The network allowlist takes domain names, not IP addresses: {}", printable(raw)));
            }
            if wild {
                if !host.contains('.') {
                    return Err(format!("A wildcard needs a domain with at least two labels: {}", printable(raw)));
                }
                let s = format!(".{host}");
                if !out.suffixes.contains(&s) {
                    out.suffixes.push(s);
                }
            } else if !out.exact.contains(&host) {
                out.exact.push(host);
            }
        }
        Ok(out)
    }

    pub fn entries(&self) -> Vec<String> {
        self.exact.iter().cloned().chain(self.suffixes.iter().map(|s| format!("*{s}"))).collect()
    }

    pub fn matches(&self, host: &str) -> bool {
        self.exact.iter().any(|e| e == host) || self.suffixes.iter().any(|s| host.len() > s.len() && host.ends_with(s.as_str()))
    }
}

pub fn session_allowlist(include_defaults: bool, allow: &[String]) -> Result<Vec<String>, String> {
    let mut entries: Vec<String> = if include_defaults { DEFAULT_ALLOWLIST.iter().map(std::string::ToString::to_string).collect() } else { Vec::new() };
    entries.extend(allow.iter().cloned());
    Ok(Allowlist::parse(&entries)?.entries())
}

pub const MAX_MCP_ORIGINS: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub struct McpOrigin {
    pub host: String,
    pub port: u16,
}

impl McpOrigin {
    pub fn is_no_proxy_loopback(&self) -> bool {
        matches!(self.host.as_str(), "localhost" | "127.0.0.1" | "::1")
    }

    pub fn authority(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }
}

fn parse_url_origin(url: &str) -> Option<(McpOrigin, bool)> {
    let scheme = |prefix: &str| url.get(..prefix.len()).filter(|s| s.eq_ignore_ascii_case(prefix)).map(|_| &url[prefix.len()..]);
    let (rest, default_port) = match (scheme("https://"), scheme("http://")) {
        (Some(r), _) => (r, 443),
        (None, Some(r)) => (r, 80),
        (None, None) => return None,
    };
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(end);
    if authority.contains('@') {
        return None;
    }
    let (host, port) = if let Some(v6) = authority.strip_prefix('[') {
        let (h, after) = v6.split_once(']')?;
        let port = match after {
            "" => None,
            p => Some(p.strip_prefix(':')?),
        };
        (h, port)
    } else {
        match authority.rsplit_once(':') {
            Some((h, p)) => (h, Some(p)),
            None => (authority, None),
        }
    };
    let port = match port {
        None => default_port,
        Some(p) if !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) => p.parse::<u16>().ok().filter(|p| *p != 0)?,
        Some(_) => return None,
    };
    let host = normalize_host(host)?;
    Some((McpOrigin { host, port }, tail.is_empty()))
}

pub fn parse_mcp_origin(raw: &str) -> Result<McpOrigin, String> {
    match parse_url_origin(raw.trim()) {
        Some((o, true)) => Ok(o),
        _ => Err(format!("Invalid MCP origin (expected http(s)://host[:port]): {}", printable(raw))),
    }
}

pub fn url_origin(url: &str) -> Option<McpOrigin> {
    parse_url_origin(url).map(|(o, _)| o)
}

pub fn mcp_origin_may_reach(ip: IpAddr) -> bool {
    matches!(forbidden_address(ip), None | Some("loopback" | "private" | "carrier-grade NAT"))
}

pub fn normalize_host(raw: &str) -> Option<String> {
    let h = raw.strip_prefix('[').and_then(|r| r.strip_suffix(']')).unwrap_or(raw);
    if let Ok(ip) = h.parse::<IpAddr>() {
        return Some(ip.to_string());
    }
    let h = h.strip_suffix('.').unwrap_or(h).to_ascii_lowercase();
    if h.is_empty() || h.len() > 253 {
        return None;
    }
    let ok = h.split('.').all(|l| {
        !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    });
    ok.then_some(h)
}

fn printable(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).take(80).collect()
}

pub fn forbidden_address(ip: IpAddr) -> Option<&'static str> {
    match ip {
        IpAddr::V4(v4) => forbidden_v4(v4),
        IpAddr::V6(v6) => forbidden_v6(v6),
    }
}

fn forbidden_v4(ip: Ipv4Addr) -> Option<&'static str> {
    let [a, b, c, d] = ip.octets();
    Some(match (a, b, c, d) {
        (169, 254, 169, 254) => "cloud metadata",
        (100, 100, 100, 200) => "cloud metadata",
        (0, ..) => "unspecified",
        (127, ..) => "loopback",
        (10, ..) | (172, 16..=31, ..) | (192, 168, ..) => "private",
        (169, 254, ..) => "link-local",
        (100, 64..=127, ..) => "carrier-grade NAT",
        (192, 0, 0, _) | (192, 88, 99, _) => "reserved",
        (192, 0, 2, _) | (198, 51, 100, _) | (203, 0, 113, _) => "documentation",
        (198, 18..=19, ..) => "benchmarking",
        (224..=239, ..) => "multicast",
        (240..=255, ..) => "reserved",
        _ => return None,
    })
}

fn forbidden_v6(ip: Ipv6Addr) -> Option<&'static str> {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return forbidden_v4(v4);
    }
    let s = ip.segments();
    let embedded = |hi: u16, lo: u16| Ipv4Addr::new((hi >> 8) as u8, hi as u8, (lo >> 8) as u8, lo as u8);
    if ip.is_unspecified() {
        return Some("unspecified");
    }
    if ip.is_loopback() {
        return Some("loopback");
    }
    if s == [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254] {
        return Some("cloud metadata");
    }
    match s {
        [0, 0, 0, 0, 0, 0, hi, lo] => forbidden_v4(embedded(hi, lo)).or(Some("reserved")),
        [0x0064, 0xff9b, 0, 0, 0, 0, hi, lo] => forbidden_v4(embedded(hi, lo)),
        [0x0064, 0xff9b, 0x0001, ..] => Some("reserved"),
        [0x2002, hi, lo, ..] => forbidden_v4(embedded(hi, lo)),
        [0x2001, 0x0000, ..] => Some("reserved"),
        [0x2001, 0x0db8, ..] => Some("documentation"),
        [0x0100, 0, 0, 0, ..] => Some("reserved"),
        [x, ..] if x & 0xfe00 == 0xfc00 => Some("private"),
        [x, ..] if x & 0xffc0 == 0xfe80 => Some("link-local"),
        [x, ..] if x & 0xffc0 == 0xfec0 => Some("private"),
        [x, ..] if x & 0xff00 == 0xff00 => Some("multicast"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blocked(s: &str) -> Option<&'static str> {
        forbidden_address(s.parse().unwrap())
    }

    #[test]
    fn private_loopback_link_local_cgnat_and_metadata_are_blocked() {
        for (ip, why) in [
            ("127.0.0.1", "loopback"),
            ("127.255.0.9", "loopback"),
            ("0.0.0.0", "unspecified"),
            ("10.1.2.3", "private"),
            ("172.16.0.1", "private"),
            ("172.31.255.255", "private"),
            ("192.168.1.1", "private"),
            ("169.254.1.1", "link-local"),
            ("169.254.169.254", "cloud metadata"),
            ("100.64.0.1", "carrier-grade NAT"),
            ("100.100.100.200", "cloud metadata"),
            ("100.127.255.255", "carrier-grade NAT"),
            ("192.0.0.170", "reserved"),
            ("192.0.2.1", "documentation"),
            ("198.18.0.1", "benchmarking"),
            ("224.0.0.1", "multicast"),
            ("255.255.255.255", "reserved"),
            ("::", "unspecified"),
            ("::1", "loopback"),
            ("fe80::1", "link-local"),
            ("fc00::1", "private"),
            ("fd12:3456::1", "private"),
            ("fd00:ec2::254", "cloud metadata"),
            ("fec0::1", "private"),
            ("ff02::1", "multicast"),
            ("2001:db8::1", "documentation"),
            ("2001:0:4136:e378::1", "reserved"),
            ("100::1", "reserved"),
            ("64:ff9b:1::1", "reserved"),
        ] {
            assert_eq!(blocked(ip), Some(why), "{ip}");
        }
    }

    #[test]
    fn ipv4_inside_ipv6_is_unwrapped() {
        assert_eq!(blocked("::ffff:127.0.0.1"), Some("loopback"));
        assert_eq!(blocked("::ffff:169.254.169.254"), Some("cloud metadata"));
        assert_eq!(blocked("::ffff:10.0.0.1"), Some("private"));
        assert_eq!(blocked("::127.0.0.1"), Some("loopback"));
        assert_eq!(blocked("::8.8.8.8"), Some("reserved"));
        assert_eq!(blocked("64:ff9b::a9fe:a9fe"), Some("cloud metadata"));
        assert_eq!(blocked("64:ff9b::7f00:1"), Some("loopback"));
        assert_eq!(blocked("2002:c0a8:0101::1"), Some("private"));
        assert_eq!(blocked("2002:7f00:0001::1"), Some("loopback"));
        assert_eq!(blocked("::ffff:8.8.8.8"), None);
        assert_eq!(blocked("64:ff9b::808:808"), None);
        assert_eq!(blocked("2002:0808:0808::1"), None);
    }

    #[test]
    fn public_addresses_pass() {
        for ip in ["8.8.8.8", "1.1.1.1", "140.82.112.3", "100.63.255.255", "100.128.0.1", "172.32.0.1", "2606:4700::1111", "2a00:1450:4001::200e"] {
            assert_eq!(blocked(ip), None, "{ip}");
        }
    }

    #[test]
    fn allowlist_matches_exact_names_and_wildcard_subdomains() {
        let a = Allowlist::parse(&["Example.com.", "*.github.com", "registry.npmjs.org"]).unwrap();
        assert!(a.matches("example.com"));
        assert!(!a.matches("www.example.com"), "an exact entry does not cover subdomains");
        assert!(a.matches("api.github.com"));
        assert!(a.matches("a.b.github.com"));
        assert!(!a.matches("github.com"), "a wildcard covers subdomains, not the apex");
        assert!(!a.matches("evilgithub.com"));
        assert!(!a.matches("github.com.evil-io.example"));
        assert!(a.matches("registry.npmjs.org"));
        assert!(!a.matches("npmjs.org"));
        assert_eq!(a.entries(), vec!["example.com", "registry.npmjs.org", "*.github.com"]);
    }

    #[test]
    fn allowlist_refuses_ips_bare_wildcards_and_garbage() {
        for bad in ["*", "*.com", "1.2.3.4", "[::1]", "", "a b.com", "exa mple", "-x.com", "x..com", "http://x.com", "x.com/path", "user@x.example"] {
            assert!(Allowlist::parse(&[bad]).is_err(), "{bad:?}");
        }
        let many: Vec<String> = (0..=MAX_ALLOWLIST).map(|i| format!("h{i}.example.com")).collect();
        assert!(Allowlist::parse(&many).is_err());
    }

    #[test]
    fn default_allowlist_is_valid_and_covers_the_providers() {
        let entries = session_allowlist(true, &[]).unwrap();
        let a = Allowlist::parse(&entries).unwrap();
        for host in [
            "api.anthropic.com",
            "claude.ai",
            "api.openai.com",
            "chatgpt.com",
            "github.com",
            "api.github.com",
            "registry.npmjs.org",
            "pypi.org",
            "static.crates.io",
        ] {
            assert!(a.matches(host), "{host}");
        }
        assert!(!a.matches("example.com"));
        assert_eq!(session_allowlist(false, &["example.com".into()]).unwrap(), vec!["example.com"]);
    }

    #[test]
    fn mcp_origins_parse_strictly() {
        let o = |s: &str| parse_mcp_origin(s).map(|o| (o.host, o.port));
        assert_eq!(o("http://127.0.0.1:8787"), Ok(("127.0.0.1".into(), 8787)));
        assert_eq!(o("https://Hive.Example.com"), Ok(("hive.example.com".into(), 443)));
        assert_eq!(o("http://hive.tailnet.ts.net"), Ok(("hive.tailnet.ts.net".into(), 80)));
        assert_eq!(o("http://[::1]:3000"), Ok(("::1".into(), 3000)));
        assert_eq!(o("HTTP://localhost:3000"), Ok(("localhost".into(), 3000)));
        for bad in [
            "ftp://x.com",
            "http://x.com/mcp/run",
            "http://x.com/",
            "http://x.com?a",
            "http://user@x.com",
            "http://x.com:0",
            "http://x.com:99999",
            "http://x.com:",
            "http://:80",
            "http://bad host",
            "x.com:80",
            "http://[::1",
        ] {
            assert!(parse_mcp_origin(bad).is_err(), "{bad}");
        }
        assert_eq!(url_origin("http://127.0.0.1:8787/mcp/run"), Some(McpOrigin { host: "127.0.0.1".into(), port: 8787 }));
        assert_eq!(url_origin("https://hive.example.com/mcp/run?x=1"), Some(McpOrigin { host: "hive.example.com".into(), port: 443 }));
        assert_eq!(url_origin("https://u:p@hive.example.com/mcp/run"), None);
        assert!(McpOrigin { host: "localhost".into(), port: 1 }.is_no_proxy_loopback());
        assert!(McpOrigin { host: "::1".into(), port: 1 }.is_no_proxy_loopback());
        assert!(!McpOrigin { host: "127.0.0.2".into(), port: 1 }.is_no_proxy_loopback(), "not on NO_PROXY: goes through the proxy");
        assert_eq!(McpOrigin { host: "::1".into(), port: 3000 }.authority(), "[::1]:3000");
    }

    #[test]
    fn mcp_origins_may_reach_loopback_lan_and_tailnet_only() {
        for ip in ["127.0.0.1", "::1", "10.0.0.5", "192.168.1.10", "172.20.0.2", "100.101.102.103", "fd7a:115c:a1e0::1", "8.8.8.8"] {
            assert!(mcp_origin_may_reach(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["169.254.169.254", "100.100.100.200", "fd00:ec2::254", "169.254.1.1", "fe80::1", "0.0.0.0", "224.0.0.1", "192.0.2.1", "255.255.255.255"] {
            assert!(!mcp_origin_may_reach(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn host_normalization() {
        assert_eq!(normalize_host("API.GitHub.com.").as_deref(), Some("api.github.com"));
        assert_eq!(normalize_host("[::1]").as_deref(), Some("::1"));
        assert_eq!(normalize_host("127.0.0.1").as_deref(), Some("127.0.0.1"));
        assert_eq!(normalize_host("bad host"), None);
        assert_eq!(normalize_host(&"a".repeat(64)), None);
    }
}
