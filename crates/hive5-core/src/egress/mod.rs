//! Egress proxy of a session (docs/HIVE5-CORE.md §9.7, PLQ-550, D53).
//!
//! With `isolation.network: {mode: "proxy"}` the daemon starts one proxy per session and points
//! the session's `HTTP(S)_PROXY` / `ALL_PROXY` at it. The proxy speaks HTTP `CONNECT`, plain-HTTP
//! forwarding and SOCKS5 `CONNECT` on the same listener and lets a connection through only when
//!
//! 1. the requested host is a domain on the session's allowlist (IP literals never match), and
//! 2. every address the proxy itself resolves for it is public: loopback, private, link-local,
//!    CGNAT, cloud metadata, multicast, documentation and reserved ranges are refused, for IPv4
//!    and IPv6 (including IPv4-mapped, IPv4-compatible, NAT64 and 6to4 forms).
//!
//! The proxy connects to exactly the address it checked (it never resolves twice), so DNS
//! rebinding cannot swap a public answer for a private one between the check and the connect.

mod proxy;

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

pub use proxy::{proxy_env, BlockReason, Blocked, BoxFuture, Dialer, DirectDialer, EgressProxy, OnBlock, ProxyPolicy, Resolver, SystemResolver};

/// Default allowlist (documented in docs/HIVE5-CORE.md §9.7): the provider APIs the Claude and
/// Codex CLIs need (API, login, token refresh), the major git hosts and the common package
/// registries. `*.example.com` matches every subdomain of `example.com`, not the apex itself.
pub const DEFAULT_ALLOWLIST: &[&str] = &[
    // Claude (API, OAuth login and refresh, docs fetched by the CLI)
    "anthropic.com",
    "*.anthropic.com",
    "claude.ai",
    "*.claude.ai",
    "claude.com",
    "*.claude.com",
    // Codex (API, ChatGPT login and the Codex backend)
    "openai.com",
    "*.openai.com",
    "chatgpt.com",
    "*.chatgpt.com",
    // git hosts
    "github.com",
    "*.github.com",
    "*.githubusercontent.com",
    "gitlab.com",
    "*.gitlab.com",
    "bitbucket.org",
    "*.bitbucket.org",
    "codeberg.org",
    // package registries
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

/// Most entries a session's allowlist may have (defaults included).
pub const MAX_ALLOWLIST: usize = 512;

/// A domain allowlist: exact names and `*.` wildcards (subdomains only).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Allowlist {
    exact: Vec<String>,
    /// stored with the leading dot (`.example.com`)
    suffixes: Vec<String>,
}

impl Allowlist {
    /// Parse allowlist entries. Every entry must be a domain name (`example.com`) or a wildcard
    /// over a domain with at least two labels (`*.example.com`); IP literals, `*` and `*.com`
    /// are refused.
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

    /// The normalized entries (`example.com`, `*.example.com`).
    pub fn entries(&self) -> Vec<String> {
        self.exact.iter().cloned().chain(self.suffixes.iter().map(|s| format!("*{s}"))).collect()
    }

    /// Whether `host` (already normalized by [`normalize_host`]) is allowed.
    pub fn matches(&self, host: &str) -> bool {
        self.exact.iter().any(|e| e == host) || self.suffixes.iter().any(|s| host.len() > s.len() && host.ends_with(s.as_str()))
    }
}

/// The allowlist of a `proxy` session: the defaults (unless `include_defaults` is false) plus
/// the request's `allow` entries, normalized.
pub fn session_allowlist(include_defaults: bool, allow: &[String]) -> Result<Vec<String>, String> {
    let mut entries: Vec<String> = if include_defaults { DEFAULT_ALLOWLIST.iter().map(|s| s.to_string()).collect() } else { Vec::new() };
    entries.extend(allow.iter().cloned());
    Ok(Allowlist::parse(&entries)?.entries())
}

/// Lowercase a host name, drop one trailing dot and check it is a plausible DNS name (labels of
/// 1-63 letters, digits, `-` or `_`, at most 253 bytes). IPv6 literals in brackets are returned
/// without them. `None` when it is not a host name at all.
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

/// A short, printable form of untrusted input for an error message.
fn printable(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).take(80).collect()
}

/// Why `ip` must never be reached through the proxy (`None` = a public address).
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
        (0, ..) => "unspecified",
        (127, ..) => "loopback",
        (10, ..) | (172, 16..=31, ..) | (192, 168, ..) => "private",
        (169, 254, ..) => "link-local",
        // shared address space; also holds Alibaba Cloud's metadata service (100.100.100.200)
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
        // ::ffff:a.b.c.d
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
    // AWS's IPv6 metadata endpoint (inside fc00::/7, named for a clearer message)
    if s == [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254] {
        return Some("cloud metadata");
    }
    match s {
        // IPv4-compatible ::a.b.c.d (deprecated, still routed by some stacks)
        [0, 0, 0, 0, 0, 0, hi, lo] => forbidden_v4(embedded(hi, lo)).or(Some("reserved")),
        // NAT64 well-known prefix 64:ff9b::/96 carries an IPv4 address
        [0x0064, 0xff9b, 0, 0, 0, 0, hi, lo] => forbidden_v4(embedded(hi, lo)),
        // local-use NAT64 64:ff9b:1::/48
        [0x0064, 0xff9b, 0x0001, ..] => Some("reserved"),
        // 6to4 2002:a.b.c.d::/48
        [0x2002, hi, lo, ..] => forbidden_v4(embedded(hi, lo)),
        // Teredo 2001::/32 (embeds an obfuscated IPv4 address)
        [0x2001, 0x0000, ..] => Some("reserved"),
        [0x2001, 0x0db8, ..] => Some("documentation"),
        // discard-only 100::/64
        [0x0100, 0, 0, 0, ..] => Some("reserved"),
        [x, ..] if x & 0xfe00 == 0xfc00 => Some("private"),
        [x, ..] if x & 0xffc0 == 0xfe80 => Some("link-local"),
        // site-local fec0::/10 (deprecated)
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
            ("100.100.100.200", "carrier-grade NAT"),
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
        // public ones stay public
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
    fn host_normalization() {
        assert_eq!(normalize_host("API.GitHub.com.").as_deref(), Some("api.github.com"));
        assert_eq!(normalize_host("[::1]").as_deref(), Some("::1"));
        assert_eq!(normalize_host("127.0.0.1").as_deref(), Some("127.0.0.1"));
        assert_eq!(normalize_host("bad host"), None);
        assert_eq!(normalize_host(&"a".repeat(64)), None);
    }
}
